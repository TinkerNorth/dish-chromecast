import { describe, expect, test } from 'vitest';
import {
    chunkDhwcFrame,
    decodeDhwcChunk,
    DHWC_CODEC_ID,
    DHWC_FLAG,
    encodeDhwcChunk,
    type DhwcChunkMessage
} from '../dhwc';
import {
    createFrameReassembler,
    createKeyframeRequestGate,
    type DhwcFrameReassembler
} from '../dhwcReassembly';

describe('createFrameReassembler', () => {
    test('reassembles single-chunk and out-of-order multi-chunk frames and ignores duplicates or mismatched counts', () => {
        const reassembler = createFrameReassembler(2);

        expect(Object.isFrozen(reassembler)).toBe(true);

        const singleBytes = encodeDhwcChunk(
            {
                chunkCount: 1,
                chunkIdx: 0,
                codec: DHWC_CODEC_ID.VP9,
                flags: DHWC_FLAG.KEY,
                frameId: 1,
                hostDrawMs: 100
            },
            new Uint8Array([10, 20])
        );
        const singleDecoded = decodeDhwcChunk(singleBytes);

        expect(singleDecoded).not.toBeNull();

        if (singleDecoded !== null) {
            const frame = reassembler.push(singleDecoded);

            expect(frame?.frameId).toBe(1);
            expect(frame?.payload).toBe(singleDecoded.payload);
            expect([...(frame?.payload ?? [])]).toEqual([10, 20]);
            expect(Object.isFrozen(frame)).toBe(false);
        }

        const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
        const encodedChunks = chunkDhwcFrame(
            {
                codec: DHWC_CODEC_ID.H264_ANNEXB,
                flags: DHWC_FLAG.KEY,
                frameId: 2,
                hostDrawMs: 200,
                payload
            },
            2
        );
        const c0 = decodeDhwcChunk(encodedChunks[0] ?? new Uint8Array(0));
        const c1 = decodeDhwcChunk(encodedChunks[1] ?? new Uint8Array(0));
        const c2 = decodeDhwcChunk(encodedChunks[2] ?? new Uint8Array(0));

        expect(c0).not.toBeNull();
        expect(c1).not.toBeNull();
        expect(c2).not.toBeNull();

        if (c0 !== null && c1 !== null && c2 !== null) {
            expect(reassembler.push(c2)).toBeNull();
            expect(reassembler.push(c2)).toBeNull();

            const mismatched = decodeDhwcChunk(
                encodeDhwcChunk(
                    {
                        chunkCount: 4,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.H264_ANNEXB,
                        flags: DHWC_FLAG.KEY,
                        frameId: 2,
                        hostDrawMs: 200
                    },
                    new Uint8Array([9])
                )
            );

            if (mismatched !== null) {
                expect(reassembler.push(mismatched)).toBeNull();
            }

            expect(reassembler.push(c0)).toBeNull();

            const merged = reassembler.push(c1);

            expect(merged?.frameId).toBe(2);
            expect([...(merged?.payload ?? [])]).toEqual([1, 2, 3, 4, 5, 6]);
        }
    });

    test('evicts oldest incomplete frames when maxPending is exceeded and resets cleanly', () => {
        const reassembler = createFrameReassembler(1);
        const partial = (frameId: number): ReturnType<typeof decodeDhwcChunk> =>
            decodeDhwcChunk(
                encodeDhwcChunk(
                    {
                        chunkCount: 2,
                        chunkIdx: 0,
                        codec: 1,
                        flags: 0,
                        frameId,
                        hostDrawMs: frameId * 16
                    },
                    new Uint8Array([frameId])
                )
            );
        const p1 = partial(1);
        const p2 = partial(2);

        expect(p1).not.toBeNull();
        expect(p2).not.toBeNull();

        if (p1 !== null && p2 !== null) {
            expect(reassembler.push(p1)).toBeNull();
            expect(reassembler.droppedIncomplete()).toBe(0);
            expect(reassembler.push(p2)).toBeNull();
            expect(reassembler.droppedIncomplete()).toBe(1);
            expect(reassembler.drainDrops()).toEqual([
                { frameId: 1, reason: 'incomplete-frame' }
            ]);
            expect(reassembler.drainDrops()).toEqual([]);
        }

        reassembler.reset();
        expect(reassembler.droppedIncomplete()).toBe(0);
    });

    test('prunes expired pending frames, reports reassembly-timeout and purges older frames on keyframe without drop notifications', () => {
        const reassembler = createFrameReassembler(8, 80);
        const mkPartial = (
            frameId: number,
            flags = 0,
            chunkIdx = 0
        ): NonNullable<ReturnType<typeof decodeDhwcChunk>> => {
            const decoded = decodeDhwcChunk(
                encodeDhwcChunk(
                    {
                        chunkCount: 2,
                        chunkIdx,
                        codec: DHWC_CODEC_ID.VP9,
                        flags,
                        frameId,
                        hostDrawMs: frameId * 16
                    },
                    new Uint8Array([frameId, chunkIdx])
                )
            );

            if (decoded === null) {
                throw new Error('expected valid chunk');
            }

            return decoded;
        };
        const mkSingle = (
            frameId: number,
            flags: number
        ): NonNullable<ReturnType<typeof decodeDhwcChunk>> => {
            const decoded = decodeDhwcChunk(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.VP9,
                        flags,
                        frameId,
                        hostDrawMs: frameId * 16
                    },
                    new Uint8Array([frameId])
                )
            );

            if (decoded === null) {
                throw new Error('expected valid single chunk');
            }

            return decoded;
        };

        expect(reassembler.pruneExpired(0)).toBe(0);
        expect(reassembler.pruneExpired(Number.NaN)).toBe(0);

        reassembler.push(mkPartial(10), 100);
        expect(reassembler.pruneExpired(179)).toBe(0);
        expect(reassembler.pruneExpired(180)).toBe(1);
        expect(reassembler.droppedIncomplete()).toBe(1);
        expect(reassembler.drainDrops()).toEqual([
            { frameId: 10, reason: 'reassembly-timeout' }
        ]);

        reassembler.push(mkPartial(11), 200);
        reassembler.push(mkPartial(12), 285);
        expect(reassembler.drainDrops()).toEqual([
            { frameId: 11, reason: 'reassembly-timeout' }
        ]);

        // Newer single-chunk keyframe purges older frame 12 without firing a drop event.
        expect(
            reassembler.push(mkSingle(15, DHWC_FLAG.KEY), 300)?.frameId
        ).toBe(15);
        expect(reassembler.drainDrops()).toEqual([]);

        // Newer multi-chunk keyframe purges older frame 16 while preserving newer frame 20.
        reassembler.push(mkPartial(16), 400);
        reassembler.push(mkPartial(20), 410);
        reassembler.push(mkPartial(18, DHWC_FLAG.KEY, 0), 420);
        expect(
            reassembler.push(mkPartial(18, DHWC_FLAG.KEY, 1), 430)?.frameId
        ).toBe(18);
        expect(reassembler.drainDrops()).toEqual([]);
        expect(reassembler.pruneExpired(500)).toBe(1);
        expect(reassembler.drainDrops()).toEqual([
            { frameId: 20, reason: 'reassembly-timeout' }
        ]);

        // Multi-chunk delta frame completes without purging older entries.
        reassembler.push(mkPartial(21, 0, 0), 500);
        expect(reassembler.push(mkPartial(21, 0, 1), 505)?.frameId).toBe(21);

        const disabledTimeout = createFrameReassembler(4, 0);

        disabledTimeout.push(mkPartial(1), 100);
        expect(disabledTimeout.pruneExpired(5000)).toBe(0);
    });

    /**
     * Build one chunk of a frame whose payload is its id.
     * @param frameId - Frame id.
     * @param part - Chunk index and chunk count.
     * @param flags - Frame flags.
     * @returns Decoded chunk.
     */
    function chunk(
        frameId: number,
        part: readonly [number, number] = [0, 1],
        flags = 0
    ): DhwcChunkMessage {
        const payload = Uint8Array.of(frameId % 256);

        return {
            chunkCount: part[1],
            chunkIdx: part[0],
            codec: DHWC_CODEC_ID.VP9,
            flags,
            frameId,
            hostDrawMs: 0,
            payload,
            payloadLen: 1
        };
    }

    /**
     * Take every frame that is due.
     * @param reassembler - Reassembler.
     * @returns Their ids, in order.
     */
    function takeAll(reassembler: DhwcFrameReassembler): readonly number[] {
        const ids: number[] = [];

        for (
            let frame = reassembler.takeNext();
            frame !== null;
            frame = reassembler.takeNext()
        ) {
            ids.push(frame.frameId);
        }

        return ids;
    }

    test.each([
        ['far from the wrap', 5],
        ['across the wrap', 0xffffffff]
    ])(
        'holds deltas back until the older frame is there, %s',
        (_name, first) => {
            const reassembler = createFrameReassembler(8, 80);
            const id = (offset: number): number => (first + offset) >>> 0;

            expect(reassembler.push(chunk(id(0), [0, 2]), 100)).toBeNull();
            expect(reassembler.push(chunk(id(2)), 110)).toBeNull();
            expect(reassembler.push(chunk(id(1), [0, 2]), 110)).toBeNull();
            expect(reassembler.push(chunk(id(1), [1, 2]), 110)).toBeNull();
            expect(reassembler.push(chunk(id(1), [1, 2]), 110)).toBeNull();
            expect(reassembler.takeNext()).toBeNull();
            expect(reassembler.push(chunk(id(0), [1, 2]), 120)?.frameId).toBe(
                id(0)
            );
            expect(takeAll(reassembler)).toEqual([id(1), id(2)]);
            expect(reassembler.droppedIncomplete()).toBe(0);
        }
    );

    test('hands them on once that frame is given up, however long they waited', () => {
        const reassembler = createFrameReassembler(8, 80);

        reassembler.push(chunk(5, [0, 2]), 100);
        reassembler.push(chunk(6), 100);
        expect(reassembler.pruneExpired(190)).toBe(1);
        expect(reassembler.drainDrops()).toEqual([
            { frameId: 5, reason: 'reassembly-timeout' }
        ]);
        expect(takeAll(reassembler)).toEqual([6]);
    });

    test.each([
        ['', 5],
        [', across the wrap', 0xfffffffe]
    ])(
        'a description waits for nothing, and a keyframe outdates what waits%s',
        (_name, first) => {
            const reassembler = createFrameReassembler(8, 80);
            const id = (offset: number): number => (first + offset) >>> 0;

            reassembler.push(chunk(id(0), [0, 2]), 100);
            reassembler.push(chunk(id(1)), 100);
            expect(
                reassembler.push(chunk(id(2), [0, 1], DHWC_FLAG.DESC), 100)
                    ?.frameId
            ).toBe(id(2));
            expect(
                reassembler.push(chunk(id(2), [0, 1], DHWC_FLAG.KEY), 190)
                    ?.frameId
            ).toBe(id(2));
            expect(takeAll(reassembler)).toEqual([]);
            expect(reassembler.drainDrops()).toEqual([]);
            expect(reassembler.droppedIncomplete()).toBe(2);
        }
    );

    test('evicts the oldest id, not the first that arrived, also across the wrap', () => {
        const reassembler = createFrameReassembler(2, 80);

        reassembler.push(chunk(0, [0, 2]), 1);
        reassembler.push(chunk(0xffffffff, [0, 2]), 1);
        reassembler.push(chunk(1, [0, 2]), 1);
        expect(reassembler.drainDrops()).toEqual([
            { frameId: 0xffffffff, reason: 'incomplete-frame' }
        ]);
    });

    test('a late chunk of a frame that was passed holds nothing back and is not reported', () => {
        const reassembler = createFrameReassembler(8, 80);

        reassembler.push(chunk(9, [0, 1], DHWC_FLAG.KEY), 100);
        reassembler.push(chunk(8, [0, 2]), 100);
        expect(reassembler.push(chunk(10), 100)?.frameId).toBe(10);
        expect(reassembler.push(chunk(7), 100)?.frameId).toBe(7);
        expect(reassembler.push(chunk(11), 100)?.frameId).toBe(11);
        expect(reassembler.pruneExpired(190)).toBe(1);
        expect(reassembler.drainDrops()).toEqual([]);

        // The same for one that had waited.
        reassembler.push(chunk(12, [0, 2]), 200);
        reassembler.push(chunk(13), 200);
        expect(reassembler.push(chunk(12, [1, 2]), 200)?.frameId).toBe(12);
        expect(takeAll(reassembler)).toEqual([13]);
        reassembler.push(chunk(13, [0, 2]), 200);
        expect(reassembler.push(chunk(14), 200)?.frameId).toBe(14);
    });

    test('reuses double-buffered scratch slots, caps growth above 256 KiB, pools entries and skips merge on broken-chain takeNext', () => {
        const reassembler = createFrameReassembler(2, 30);
        const makeMulti = (
            frameId: number,
            flags: number,
            first: Uint8Array,
            second: Uint8Array
        ): readonly [DhwcChunkMessage, DhwcChunkMessage] => [
            {
                chunkCount: 2,
                chunkIdx: 0,
                codec: DHWC_CODEC_ID.VP9,
                flags,
                frameId,
                hostDrawMs: frameId,
                payload: first,
                payloadLen: first.byteLength
            },
            {
                chunkCount: 2,
                chunkIdx: 1,
                codec: DHWC_CODEC_ID.VP9,
                flags,
                frameId,
                hostDrawMs: frameId,
                payload: second,
                payloadLen: second.byteLength
            }
        ];

        // Emit 3 multi-chunk frames so the 2-slot scratch ring wraps and reuses slot 0's ArrayBuffer.
        const buffers: ArrayBufferLike[] = [];

        for (let idx = 0; idx < 3; idx += 1) {
            const [c0, c1] = makeMulti(
                idx + 1,
                DHWC_FLAG.KEY,
                Uint8Array.of(idx, 1),
                Uint8Array.of(idx, 2)
            );

            // Deliver chunks out of order (chunk 1 before chunk 0).
            expect(reassembler.push(c1, 100 + idx)).toBeNull();

            const frame = reassembler.push(c0, 100 + idx);

            expect(frame).not.toBeNull();

            if (frame !== null) {
                expect([...frame.payload]).toEqual([idx, 1, idx, 2]);
                buffers.push(frame.payload.buffer);
            }
        }

        expect(buffers[2]).toBe(buffers[0]);

        // Larger frame <= 256 KiB grows geometrically; > 256 KiB allocates exact size without doubling.
        const bigA = new Uint8Array(153_600).fill(7);
        const bigB = new Uint8Array(153_600).fill(9);
        const [b0, b1] = makeMulti(20, DHWC_FLAG.KEY, bigA, bigB);

        expect(reassembler.push(b1, 200)).toBeNull();

        const bigFrame = reassembler.push(b0, 200);

        expect(bigFrame?.payload.byteLength).toBe(307_200);
        expect(bigFrame?.payload.buffer.byteLength).toBe(307_200);
        expect(bigFrame?.payload[0]).toBe(7);
        expect(bigFrame?.payload[307_199]).toBe(9);

        // Out-of-order frames on unordered channel: frame 22 completes while frame 21 is missing a chunk;
        // once frame 21 times out at 30 ms, frame 22 releases cleanly with exact payload.
        const [d21a] = makeMulti(21, 0, Uint8Array.of(21), Uint8Array.of(22));
        const [d22a, d22b] = makeMulti(
            22,
            0,
            Uint8Array.of(0xaa, 0xbb),
            Uint8Array.of(0xcc, 0xdd)
        );

        expect(reassembler.push(d21a, 300)).toBeNull();
        expect(reassembler.push(d22b, 305)).toBeNull();
        expect(reassembler.push(d22a, 306)).toBeNull();
        expect(reassembler.pruneExpired(329)).toBe(0);
        expect(reassembler.pruneExpired(330)).toBe(1);
        expect(reassembler.drainDrops()).toEqual([
            { frameId: 21, reason: 'reassembly-timeout' }
        ]);

        const released = reassembler.takeNext();

        expect(released?.frameId).toBe(22);
        expect([...(released?.payload ?? [])]).toEqual([
            0xaa, 0xbb, 0xcc, 0xdd
        ]);

        // Exercising entryPool cap (limit=2) and skipPayload=true on takeNext after a drop.
        const [p30a] = makeMulti(30, 0, Uint8Array.of(1), Uint8Array.of(2));
        const [p31a, p31b] = makeMulti(
            31,
            0,
            Uint8Array.of(3),
            Uint8Array.of(4)
        );
        const [p32a] = makeMulti(32, 0, Uint8Array.of(5), Uint8Array.of(6));

        reassembler.push(p30a, 400);
        reassembler.push(p31a, 401);
        reassembler.push(p31b, 402);
        reassembler.push(p32a, 403);
        expect(reassembler.pruneExpired(440)).toBe(1);

        const skipped = reassembler.takeNext(true);

        expect(skipped?.frameId).toBe(31);
        expect(skipped?.payload.byteLength).toBe(0);
    });

    test('distinguishes concurrent frames by frameId+flags, clears stale pending on single-chunk release, and enforces exact arriving-keyframe window', () => {
        const reassembler = createFrameReassembler(8, 80);

        // Two incomplete frames with same frameId and different flags do not collide in pending map.
        expect(reassembler.push(chunk(10, [0, 2], 0), 100)).toBeNull();
        expect(
            reassembler.push(chunk(10, [0, 2], DHWC_FLAG.KEY), 100)
        ).toBeNull();

        // Exact 250 ms arriving-keyframe boundary: 350 is arriving, 351 is not.
        expect(reassembler.isKeyframeArriving(null, 350)).toBe(true);
        expect(reassembler.isKeyframeArriving(null, 351)).toBe(false);

        // Single-chunk frame parked behind incomplete frame 10 releases zero-copy payload on takeNext.
        const parkedSingle = chunk(11, [0, 1], 0);

        expect(reassembler.push(parkedSingle, 110)).toBeNull();
        expect(reassembler.push(chunk(10, [1, 2], 0), 120)?.frameId).toBe(10);

        const nextSingle = reassembler.takeNext();

        expect(nextSingle?.frameId).toBe(11);
        expect(nextSingle?.payload).toBe(parkedSingle.payload);

        // Single-chunk keyframe for the same (frameId, flags) clears any stale pending entry.
        expect(
            reassembler.push(chunk(10, [0, 1], DHWC_FLAG.KEY), 130)?.frameId
        ).toBe(10);
        expect(reassembler.isKeyframeArriving(null, 130)).toBe(false);
    });
});

describe('createKeyframeRequestGate', () => {
    test('rate-limits emissions to minIntervalMs, rejects non-finite timestamps and resets', () => {
        const gate = createKeyframeRequestGate(250);

        expect(Object.isFrozen(gate)).toBe(true);
        expect(gate.count()).toBe(0);
        expect(gate.tryAcquire(Number.NaN)).toBe(false);
        expect(gate.tryAcquire(Number.POSITIVE_INFINITY)).toBe(false);
        expect(gate.count()).toBe(0);

        expect(gate.tryAcquire(1000)).toBe(true);
        expect(gate.count()).toBe(1);
        expect(gate.tryAcquire(1100)).toBe(false);
        expect(gate.tryAcquire(1249)).toBe(false);
        expect(gate.count()).toBe(1);

        expect(gate.tryAcquire(1250)).toBe(true);
        expect(gate.count()).toBe(2);

        gate.reset();
        expect(gate.count()).toBe(0);
        expect(gate.tryAcquire(0)).toBe(true);
        expect(gate.count()).toBe(1);
    });
});
