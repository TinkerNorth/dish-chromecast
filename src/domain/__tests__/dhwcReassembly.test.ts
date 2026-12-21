import { describe, expect, test } from 'vitest';
import {
    chunkDhwcFrame,
    decodeDhwcChunk,
    DHWC_CODEC_ID,
    DHWC_FLAG,
    encodeDhwcChunk
} from '../dhwc';
import {
    createFrameReassembler,
    createKeyframeRequestGate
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
            expect([...(frame?.payload ?? [])]).toEqual([10, 20]);
            expect(Object.isFrozen(frame)).toBe(true);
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

    test('passes single-chunk delta frames through without purging older pending frames', () => {
        const reassembler = createFrameReassembler(8, 80);
        const encode = (
            frameId: number,
            chunkCount: number,
            chunkIdx: number
        ): Uint8Array =>
            encodeDhwcChunk(
                {
                    chunkCount,
                    chunkIdx,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId,
                    hostDrawMs: frameId
                },
                new Uint8Array([frameId, chunkIdx])
            );
        const first = decodeDhwcChunk(encode(5, 2, 0));
        const delta = decodeDhwcChunk(encode(9, 1, 0));
        const second = decodeDhwcChunk(encode(5, 2, 1));

        if (first === null || delta === null || second === null) {
            throw new Error('expected valid chunks');
        }

        expect(reassembler.push(first, 100)).toBeNull();
        expect([...(reassembler.push(delta, 110)?.payload ?? [])]).toEqual([
            9, 0
        ]);
        expect([...(reassembler.push(second, 120)?.payload ?? [])]).toEqual([
            5, 0, 5, 1
        ]);
        expect(reassembler.droppedIncomplete()).toBe(0);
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
