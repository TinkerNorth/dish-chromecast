import { describe, expect, test } from 'vitest';
import {
    buildAacLcAudioSpecificConfig,
    bytesEqual,
    chunkNlwcFrame,
    computePercentiles,
    createClockSync,
    createFrameReassembler,
    createKeyframeRequestGate,
    createSampleWindow,
    decodeClockPacket,
    decodeNlwaPacket,
    decodeNlwcChunk,
    deriveNlwcCodecCandidates,
    encodeClockPacket,
    encodeNlwaPacket,
    encodeNlwcChunk,
    isAdtsFrame,
    lookupNlwaCodec,
    lookupNlwcCodec,
    NLPP_KIND_PING,
    NLPP_KIND_PONG,
    NLPP_PACKET_BYTES,
    NLWA_CODEC_ID,
    NLWA_FLAG,
    NLWA_HEADER_BYTES,
    NLWA_MAGIC_0,
    NLWA_MAGIC_1,
    NLWA_MAGIC_2,
    NLWA_MAGIC_3,
    NLWA_MAX_PAYLOAD_BYTES,
    NLWC_CODEC_ID,
    NLWC_FLAG,
    NLWC_HEADER_BYTES,
    NLWC_MAX_CHUNK_PAYLOAD,
    NLWC_MAX_MESSAGE_BYTES,
    roundOrNull
} from '../nlwc';

describe('NLWC codec lookup and rounding helpers', () => {
    test('looks up all supported wire codec ids and returns null for unknown ids', () => {
        expect(lookupNlwcCodec(NLWC_CODEC_ID.H264_ANNEXB)).toEqual({
            codec: 'avc1.64002a',
            family: 'avc',
            format: 'annexb',
            id: 1,
            name: 'h264_annexb'
        });
        expect(lookupNlwcCodec(NLWC_CODEC_ID.H264_AVCC)?.name).toBe(
            'h264_avcc'
        );
        expect(lookupNlwcCodec(NLWC_CODEC_ID.VP9)?.name).toBe('vp9');
        expect(lookupNlwcCodec(NLWC_CODEC_ID.HEVC_ANNEXB)?.name).toBe(
            'hevc_annexb'
        );
        expect(lookupNlwcCodec(NLWC_CODEC_ID.HEVC_AVCC)?.name).toBe(
            'hevc_avcc'
        );
        expect(lookupNlwcCodec(99)).toBeNull();
        expect(Object.isFrozen(lookupNlwcCodec(1))).toBe(true);
        expect(NLWC_MAX_CHUNK_PAYLOAD).toBe(
            NLWC_MAX_MESSAGE_BYTES - NLWC_HEADER_BYTES
        );
    });

    test('roundOrNull rounds finite values and rejects null or non-finite numbers', () => {
        expect(roundOrNull(12.3456)).toBe(12.346);
        expect(roundOrNull(12.3456, 2)).toBe(12.35);
        expect(roundOrNull(null)).toBeNull();
        expect(roundOrNull(Number.NaN)).toBeNull();
        expect(roundOrNull(Number.POSITIVE_INFINITY)).toBeNull();
    });

    test('bytesEqual compares nullable Uint8Array buffers byte-for-byte', () => {
        const a = new Uint8Array([1, 2, 3]);
        const same = new Uint8Array([1, 2, 3]);
        const diff = new Uint8Array([1, 9, 3]);
        const shorter = new Uint8Array([1, 2]);

        expect(bytesEqual(null, null)).toBe(true);
        expect(bytesEqual(a, a)).toBe(true);
        expect(bytesEqual(a, same)).toBe(true);
        expect(bytesEqual(a, null)).toBe(false);
        expect(bytesEqual(null, a)).toBe(false);
        expect(bytesEqual(a, shorter)).toBe(false);
        expect(bytesEqual(a, diff)).toBe(false);
    });

    test('deriveNlwcCodecCandidates parses avcC/hvcC levels and falls back from 4K60 to 1080p60', () => {
        const avcSpec = lookupNlwcCodec(NLWC_CODEC_ID.H264_AVCC);
        const avcAnnexbSpec = lookupNlwcCodec(NLWC_CODEC_ID.H264_ANNEXB);
        const hevcSpec = lookupNlwcCodec(NLWC_CODEC_ID.HEVC_AVCC);
        const vp9Spec = lookupNlwcCodec(NLWC_CODEC_ID.VP9);

        expect(avcSpec).not.toBeNull();
        expect(avcAnnexbSpec).not.toBeNull();
        expect(hevcSpec).not.toBeNull();
        expect(vp9Spec).not.toBeNull();

        if (
            avcSpec !== null &&
            avcAnnexbSpec !== null &&
            hevcSpec !== null &&
            vp9Spec !== null
        ) {
            const avc51 = deriveNlwcCodecCandidates(
                avcSpec,
                new Uint8Array([0x01, 0x64, 0x00, 0x33])
            );

            expect(avc51).toEqual([
                'avc1.640033',
                'avc1.640034',
                'avc1.64002a'
            ]);
            expect(Object.isFrozen(avc51)).toBe(true);

            expect(
                deriveNlwcCodecCandidates(
                    avcSpec,
                    new Uint8Array([0x01, 0x64, 0x00, 0x34])
                )
            ).toEqual(['avc1.640034', 'avc1.64002a']);

            expect(
                deriveNlwcCodecCandidates(avcSpec, new Uint8Array([0x02, 0x64]))
            ).toEqual(['avc1.640034', 'avc1.64002a']);

            expect(deriveNlwcCodecCandidates(avcAnnexbSpec)).toEqual([
                'avc1.640034',
                'avc1.64002a'
            ]);

            const hvcc = new Uint8Array(13);

            hvcc[0] = 1;
            hvcc[12] = 150;
            expect(deriveNlwcCodecCandidates(hevcSpec, hvcc)).toEqual([
                'hvc1.1.6.L150.B0',
                'hvc1.1.6.L153.B0',
                'hvc1.1.6.L120.90'
            ]);

            const hvccZeroLevel = new Uint8Array(13);

            hvccZeroLevel[0] = 1;
            hvccZeroLevel[12] = 0;
            expect(deriveNlwcCodecCandidates(hevcSpec, hvccZeroLevel)).toEqual([
                'hvc1.1.6.L153.B0',
                'hvc1.1.6.L120.90'
            ]);

            expect(
                deriveNlwcCodecCandidates(hevcSpec, new Uint8Array([1, 2, 3]))
            ).toEqual(['hvc1.1.6.L153.B0', 'hvc1.1.6.L120.90']);

            expect(deriveNlwcCodecCandidates(vp9Spec, null)).toEqual([
                'vp09.00.51.08',
                'vp09.00.41.08'
            ]);
        }
    });
});

describe('encodeNlwcChunk, decodeNlwcChunk and chunkNlwcFrame', () => {
    test('round-trips 24-byte NLWC header and payload from Uint8Array and ArrayBuffer', () => {
        const payload = new Uint8Array([1, 2, 3, 4, 5]);
        const encoded = encodeNlwcChunk(
            {
                chunkCount: 2,
                chunkIdx: 1,
                codec: NLWC_CODEC_ID.H264_ANNEXB,
                flags: NLWC_FLAG.KEY,
                frameId: 42,
                hostDrawMs: 1234.5
            },
            payload
        );

        expect(encoded.byteLength).toBe(NLWC_HEADER_BYTES + 5);

        const decodedFromView = decodeNlwcChunk(encoded);
        const decodedFromBuffer = decodeNlwcChunk(encoded.buffer);

        expect(decodedFromView).not.toBeNull();
        expect(Object.isFrozen(decodedFromView)).toBe(true);
        expect(decodedFromView?.codec).toBe(NLWC_CODEC_ID.H264_ANNEXB);
        expect(decodedFromView?.flags).toBe(NLWC_FLAG.KEY);
        expect(decodedFromView?.chunkIdx).toBe(1);
        expect(decodedFromView?.chunkCount).toBe(2);
        expect(decodedFromView?.frameId).toBe(42);
        expect(decodedFromView?.payloadLen).toBe(5);
        expect(decodedFromView?.hostDrawMs).toBe(1234.5);
        expect([...(decodedFromView?.payload ?? [])]).toEqual([1, 2, 3, 4, 5]);
        expect(decodedFromBuffer?.frameId).toBe(42);
    });

    test('rejects truncated, bad-magic, invalid-chunk-index, length-overflow and non-finite packets', () => {
        expect(
            decodeNlwcChunk(new Uint8Array(NLWC_HEADER_BYTES - 1))
        ).toBeNull();

        const valid = encodeNlwcChunk(
            {
                chunkCount: 1,
                chunkIdx: 0,
                codec: 1,
                flags: 0,
                frameId: 1,
                hostDrawMs: 10
            },
            new Uint8Array([9, 8])
        );

        for (let magicIdx = 0; magicIdx < 4; magicIdx += 1) {
            const badMagic = new Uint8Array(valid);

            badMagic[magicIdx] = 0x00;
            expect(decodeNlwcChunk(badMagic)).toBeNull();
        }

        const zeroCount = new Uint8Array(valid);

        zeroCount[7] = 0;
        expect(decodeNlwcChunk(zeroCount)).toBeNull();

        const idxOverflow = new Uint8Array(valid);

        idxOverflow[6] = 1;
        idxOverflow[7] = 1;
        expect(decodeNlwcChunk(idxOverflow)).toBeNull();

        const lenOverflow = new Uint8Array(valid);

        new DataView(lenOverflow.buffer).setUint32(12, 999, true);
        expect(decodeNlwcChunk(lenOverflow)).toBeNull();

        const nanDraw = encodeNlwcChunk(
            {
                chunkCount: 1,
                chunkIdx: 0,
                codec: 1,
                flags: 0,
                frameId: 1,
                hostDrawMs: Number.NaN
            },
            new Uint8Array([1])
        );

        expect(decodeNlwcChunk(nanDraw)).toBeNull();
    });

    test('chunks frames into bounded messages and rejects invalid maxPayload or >255 chunks', () => {
        const emptyChunks = chunkNlwcFrame({
            codec: NLWC_CODEC_ID.VP9,
            flags: NLWC_FLAG.DESC,
            frameId: 0,
            hostDrawMs: 1,
            payload: new Uint8Array(0)
        });

        expect(emptyChunks).toHaveLength(1);
        expect(Object.isFrozen(emptyChunks)).toBe(true);

        const bigPayload = new Uint8Array(100);

        for (let index = 0; index < bigPayload.length; index += 1) {
            bigPayload[index] = index;
        }

        const chunks = chunkNlwcFrame(
            {
                codec: NLWC_CODEC_ID.H264_AVCC,
                flags: NLWC_FLAG.KEY,
                frameId: 7,
                hostDrawMs: 55.25,
                payload: bigPayload
            },
            30
        );

        expect(chunks).toHaveLength(4);

        expect(() =>
            chunkNlwcFrame(
                {
                    codec: 1,
                    flags: 0,
                    frameId: 1,
                    hostDrawMs: 0,
                    payload: new Uint8Array(10)
                },
                0
            )
        ).toThrow('maxPayload must be a positive integer');

        expect(() =>
            chunkNlwcFrame(
                {
                    codec: 1,
                    flags: 0,
                    frameId: 9,
                    hostDrawMs: 0,
                    payload: new Uint8Array(256)
                },
                1
            )
        ).toThrow('Frame 9 requires 256 chunks (max 255)');
    });
});

describe('createFrameReassembler', () => {
    test('reassembles single-chunk and out-of-order multi-chunk frames and ignores duplicates or mismatched counts', () => {
        const reassembler = createFrameReassembler(2);

        expect(Object.isFrozen(reassembler)).toBe(true);

        const singleBytes = encodeNlwcChunk(
            {
                chunkCount: 1,
                chunkIdx: 0,
                codec: NLWC_CODEC_ID.VP9,
                flags: NLWC_FLAG.KEY,
                frameId: 1,
                hostDrawMs: 100
            },
            new Uint8Array([10, 20])
        );
        const singleDecoded = decodeNlwcChunk(singleBytes);

        expect(singleDecoded).not.toBeNull();

        if (singleDecoded !== null) {
            const frame = reassembler.push(singleDecoded);

            expect(frame?.frameId).toBe(1);
            expect([...(frame?.payload ?? [])]).toEqual([10, 20]);
            expect(Object.isFrozen(frame)).toBe(true);
        }

        const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
        const encodedChunks = chunkNlwcFrame(
            {
                codec: NLWC_CODEC_ID.H264_ANNEXB,
                flags: NLWC_FLAG.KEY,
                frameId: 2,
                hostDrawMs: 200,
                payload
            },
            2
        );
        const c0 = decodeNlwcChunk(encodedChunks[0] ?? new Uint8Array(0));
        const c1 = decodeNlwcChunk(encodedChunks[1] ?? new Uint8Array(0));
        const c2 = decodeNlwcChunk(encodedChunks[2] ?? new Uint8Array(0));

        expect(c0).not.toBeNull();
        expect(c1).not.toBeNull();
        expect(c2).not.toBeNull();

        if (c0 !== null && c1 !== null && c2 !== null) {
            expect(reassembler.push(c2)).toBeNull();
            expect(reassembler.push(c2)).toBeNull();

            const mismatched = decodeNlwcChunk(
                encodeNlwcChunk(
                    {
                        chunkCount: 4,
                        chunkIdx: 0,
                        codec: NLWC_CODEC_ID.H264_ANNEXB,
                        flags: NLWC_FLAG.KEY,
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
        const partial = (frameId: number): ReturnType<typeof decodeNlwcChunk> =>
            decodeNlwcChunk(
                encodeNlwcChunk(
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
        ): NonNullable<ReturnType<typeof decodeNlwcChunk>> => {
            const decoded = decodeNlwcChunk(
                encodeNlwcChunk(
                    {
                        chunkCount: 2,
                        chunkIdx,
                        codec: NLWC_CODEC_ID.VP9,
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
        ): NonNullable<ReturnType<typeof decodeNlwcChunk>> => {
            const decoded = decodeNlwcChunk(
                encodeNlwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: NLWC_CODEC_ID.VP9,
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
            reassembler.push(mkSingle(15, NLWC_FLAG.KEY), 300)?.frameId
        ).toBe(15);
        expect(reassembler.drainDrops()).toEqual([]);

        // Newer multi-chunk keyframe purges older frame 16 while preserving newer frame 20.
        reassembler.push(mkPartial(16), 400);
        reassembler.push(mkPartial(20), 410);
        reassembler.push(mkPartial(18, NLWC_FLAG.KEY, 0), 420);
        expect(
            reassembler.push(mkPartial(18, NLWC_FLAG.KEY, 1), 430)?.frameId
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

describe('NLPP clock packets and createClockSync', () => {
    test('round-trips 32-byte PING and PONG packets and rejects malformed inputs', () => {
        const ping = encodeClockPacket({
            clientT0Ms: 120.5,
            hostNowMs: 0,
            kind: NLPP_KIND_PING,
            seq: 7
        });

        expect(ping.byteLength).toBe(NLPP_PACKET_BYTES);
        expect(decodeClockPacket(ping)).toEqual({
            clientT0Ms: 120.5,
            hostNowMs: 0,
            kind: NLPP_KIND_PING,
            seq: 7
        });

        const pong = encodeClockPacket({
            clientT0Ms: 120.5,
            hostNowMs: 5000.25,
            kind: NLPP_KIND_PONG,
            seq: 7
        });
        const decodedPong = decodeClockPacket(pong.buffer);

        expect(decodedPong).toEqual({
            clientT0Ms: 120.5,
            hostNowMs: 5000.25,
            kind: NLPP_KIND_PONG,
            seq: 7
        });
        expect(Object.isFrozen(decodedPong)).toBe(true);

        expect(
            decodeClockPacket(new Uint8Array(NLPP_PACKET_BYTES - 1))
        ).toBeNull();

        for (let magicIdx = 0; magicIdx < 4; magicIdx += 1) {
            const badMagic = new Uint8Array(pong);

            badMagic[magicIdx] = 0;
            expect(decodeClockPacket(badMagic)).toBeNull();
        }

        const badKind = new Uint8Array(pong);

        badKind[4] = 9;
        expect(decodeClockPacket(badKind)).toBeNull();

        const badT0 = encodeClockPacket({
            clientT0Ms: Number.NaN,
            hostNowMs: 10,
            kind: NLPP_KIND_PONG,
            seq: 1
        });

        expect(decodeClockPacket(badT0)).toBeNull();

        const badHost = encodeClockPacket({
            clientT0Ms: 10,
            hostNowMs: Number.POSITIVE_INFINITY,
            kind: NLPP_KIND_PONG,
            seq: 1
        });

        expect(decodeClockPacket(badHost)).toBeNull();
    });

    test('tracks best min-RTT offset, converts host time, evicts old samples and resets', () => {
        const sync = createClockSync(2);

        expect(Object.isFrozen(sync)).toBe(true);
        expect(sync.bestSample()).toBeNull();
        expect(sync.hostToClientMs(100)).toBeNull();
        expect(sync.summary()).toEqual({
            offsetMs: null,
            rttMinMs: null,
            rttP50Ms: null,
            rttP95Ms: null,
            samples: 0
        });

        expect(sync.recordSample(100, 50, 90)).toBeNull();
        expect(sync.recordSample(Number.NaN, 50, 110)).toBeNull();
        expect(sync.recordSample(100, Number.NaN, 110)).toBeNull();
        expect(sync.recordSample(100, 50, Number.POSITIVE_INFINITY)).toBeNull();

        const first = sync.recordSample(100, 1000, 110);

        expect(first?.rttMs).toBe(10);
        expect(first?.offsetMs).toBe(-895);

        const second = sync.recordSample(200, 1100, 204);

        expect(second?.rttMs).toBe(4);
        expect(sync.bestSample()).toEqual(second);
        expect(sync.hostToClientMs(1100)).toBe(202);
        expect(sync.hostToClientMs(Number.NaN)).toBeNull();
        expect(sync.summary()).toEqual({
            offsetMs: -898,
            rttMinMs: 4,
            rttP50Ms: 4,
            rttP95Ms: 4,
            samples: 2
        });

        sync.recordSample(300, 1200, 320);
        expect(sync.summary().samples).toBe(2);
        expect(sync.bestSample()?.rttMs).toBe(4);

        sync.reset();
        expect(sync.bestSample()).toBeNull();
    });
});

describe('computePercentiles and createSampleWindow', () => {
    test('computes percentiles ignoring non-finite values and handles empty input', () => {
        expect(computePercentiles([])).toEqual({
            count: 0,
            max: null,
            mean: null,
            min: null,
            p50: null,
            p95: null
        });
        expect(
            computePercentiles([Number.NaN, Number.POSITIVE_INFINITY])
        ).toEqual({
            count: 0,
            max: null,
            mean: null,
            min: null,
            p50: null,
            p95: null
        });

        const summary = computePercentiles([30, 10, Number.NaN, 20, 40]);

        expect(summary).toEqual({
            count: 4,
            max: 40,
            mean: 25,
            min: 10,
            p50: 20,
            p95: 30
        });
        expect(Object.isFrozen(summary)).toBe(true);
    });

    test('createSampleWindow bounds memory, ignores non-finite values and resets', () => {
        const win = createSampleWindow(3);

        expect(Object.isFrozen(win)).toBe(true);
        win.push(Number.NaN);
        expect(win.percentiles().count).toBe(0);

        win.push(10);
        win.push(20);
        win.push(30);
        win.push(40);

        expect(win.percentiles()).toEqual({
            count: 3,
            max: 40,
            mean: 30,
            min: 20,
            p50: 30,
            p95: 30
        });

        win.reset();
        expect(win.percentiles().count).toBe(0);
    });
});

describe('NLWA audio framing, ADTS detection and AAC-LC AudioSpecificConfig', () => {
    test('looks up supported NLWA audio codecs and returns null for unknown ids', () => {
        expect(lookupNlwaCodec(NLWA_CODEC_ID.OPUS)).toEqual({
            codec: 'opus',
            id: 1,
            name: 'opus'
        });
        expect(lookupNlwaCodec(NLWA_CODEC_ID.AAC)).toEqual({
            codec: 'mp4a.40.2',
            id: 2,
            name: 'aac'
        });
        expect(lookupNlwaCodec(0)).toBeNull();
        expect(lookupNlwaCodec(99)).toBeNull();
        expect(Object.isFrozen(lookupNlwaCodec(NLWA_CODEC_ID.OPUS))).toBe(true);
        expect([
            NLWA_MAGIC_0,
            NLWA_MAGIC_1,
            NLWA_MAGIC_2,
            NLWA_MAGIC_3
        ]).toEqual([0x4e, 0x4c, 0x57, 0x41]);
    });

    test('round-trips 24-byte NLWA packets for Opus and AAC across stereo and 5.1', () => {
        const cases = [
            {
                channels: 2 as const,
                codec: NLWA_CODEC_ID.OPUS,
                flags: NLWA_FLAG.KEY,
                frameId: 0,
                hostCaptureMs: 1234.5,
                payload: new Uint8Array([0xfc, 0x01, 0x02]),
                sampleRate: 48_000
            },
            {
                channels: 6 as const,
                codec: NLWA_CODEC_ID.OPUS,
                flags: NLWA_FLAG.DESC,
                frameId: 1,
                hostCaptureMs: 2345.25,
                payload: new Uint8Array([0x4f, 0x70, 0x75, 0x73]),
                sampleRate: 48_000
            },
            {
                channels: 2 as const,
                codec: NLWA_CODEC_ID.AAC,
                flags: NLWA_FLAG.KEY,
                frameId: 42,
                hostCaptureMs: 3456.75,
                payload: new Uint8Array([0x21, 0x00, 0x49]),
                sampleRate: 44_100
            },
            {
                channels: 6 as const,
                codec: NLWA_CODEC_ID.AAC,
                flags: NLWA_FLAG.DESC,
                frameId: 99,
                hostCaptureMs: 4567.125,
                payload: new Uint8Array([0x11, 0xb0]),
                sampleRate: 48_000
            }
        ];

        for (const item of cases) {
            const encoded = encodeNlwaPacket(
                {
                    channels: item.channels,
                    codec: item.codec,
                    flags: item.flags,
                    frameId: item.frameId,
                    hostCaptureMs: item.hostCaptureMs,
                    sampleRate: item.sampleRate
                },
                item.payload
            );

            expect(encoded.byteLength).toBe(
                NLWA_HEADER_BYTES + item.payload.byteLength
            );
            expect(encoded[7]).toBe(0);

            const fromView = decodeNlwaPacket(encoded);
            const fromBuffer = decodeNlwaPacket(encoded.buffer);

            expect(fromView).not.toBeNull();
            expect(Object.isFrozen(fromView)).toBe(true);
            expect(fromView?.codec).toBe(item.codec);
            expect(fromView?.flags).toBe(item.flags);
            expect(fromView?.channels).toBe(item.channels);
            expect(fromView?.sampleRate).toBe(item.sampleRate);
            expect(fromView?.payloadLen).toBe(item.payload.byteLength);
            expect(fromView?.frameId).toBe(item.frameId);
            expect(fromView?.hostCaptureMs).toBe(item.hostCaptureMs);
            expect([...(fromView?.payload ?? [])]).toEqual([...item.payload]);
            expect(fromBuffer?.frameId).toBe(item.frameId);
        }
    });

    test('throws RangeError when encoding NLWA payload above 65535 bytes', () => {
        expect(() =>
            encodeNlwaPacket(
                {
                    channels: 2,
                    codec: NLWA_CODEC_ID.OPUS,
                    flags: NLWA_FLAG.KEY,
                    frameId: 1,
                    hostCaptureMs: 10,
                    sampleRate: 48_000
                },
                new Uint8Array(NLWA_MAX_PAYLOAD_BYTES + 1)
            )
        ).toThrow(RangeError);
    });

    test('rejects malformed, bad-magic, invalid-channel, out-of-range-rate, truncated and non-finite NLWA packets', () => {
        expect(
            decodeNlwaPacket(new Uint8Array(NLWA_HEADER_BYTES - 1))
        ).toBeNull();

        const valid = encodeNlwaPacket(
            {
                channels: 2,
                codec: NLWA_CODEC_ID.OPUS,
                flags: NLWA_FLAG.KEY,
                frameId: 5,
                hostCaptureMs: 100.5,
                sampleRate: 48_000
            },
            new Uint8Array([1, 2, 3])
        );

        for (let magicIdx = 0; magicIdx < 4; magicIdx += 1) {
            const badMagic = new Uint8Array(valid);

            badMagic[magicIdx] = 0x00;
            expect(decodeNlwaPacket(badMagic)).toBeNull();
        }

        for (const badChannels of [0, 1, 4, 8]) {
            const mutated = new Uint8Array(valid);

            mutated[6] = badChannels;
            expect(decodeNlwaPacket(mutated)).toBeNull();
        }

        for (const badRate of [0, 7999, 48_001]) {
            const mutated = new Uint8Array(valid);

            new DataView(mutated.buffer).setUint16(8, badRate, true);
            expect(decodeNlwaPacket(mutated)).toBeNull();
        }

        const truncated = new Uint8Array(valid);

        new DataView(truncated.buffer).setUint16(10, 50, true);
        expect(decodeNlwaPacket(truncated)).toBeNull();

        const nanCapture = encodeNlwaPacket(
            {
                channels: 2,
                codec: NLWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 6,
                hostCaptureMs: Number.NaN,
                sampleRate: 48_000
            },
            new Uint8Array([1])
        );

        expect(decodeNlwaPacket(nanCapture)).toBeNull();
    });

    test('detects ADTS syncwords and builds 2-byte AAC-LC AudioSpecificConfig for standard rates', () => {
        expect(isAdtsFrame(new Uint8Array([]))).toBe(false);
        expect(isAdtsFrame(new Uint8Array([0xff]))).toBe(false);
        expect(isAdtsFrame(new Uint8Array([0x00, 0xf1]))).toBe(false);
        expect(isAdtsFrame(new Uint8Array([0xff, 0xe0]))).toBe(false);
        expect(isAdtsFrame(new Uint8Array([0xff, 0xf1, 0x50]))).toBe(true);
        expect(isAdtsFrame(new Uint8Array([0xff, 0xf9, 0x4c]))).toBe(true);

        expect([...(buildAacLcAudioSpecificConfig(48_000, 2) ?? [])]).toEqual([
            0x11, 0x90
        ]);
        expect([...(buildAacLcAudioSpecificConfig(44_100, 2) ?? [])]).toEqual([
            0x12, 0x10
        ]);
        expect([...(buildAacLcAudioSpecificConfig(48_000, 6) ?? [])]).toEqual([
            0x11, 0xb0
        ]);
        expect([...(buildAacLcAudioSpecificConfig(32_000, 2) ?? [])]).toEqual([
            0x12, 0x90
        ]);
        expect([...(buildAacLcAudioSpecificConfig(24_000, 2) ?? [])]).toEqual([
            0x13, 0x10
        ]);
        expect([...(buildAacLcAudioSpecificConfig(22_050, 2) ?? [])]).toEqual([
            0x13, 0x90
        ]);
        expect([...(buildAacLcAudioSpecificConfig(16_000, 2) ?? [])]).toEqual([
            0x14, 0x10
        ]);
        expect([...(buildAacLcAudioSpecificConfig(12_000, 2) ?? [])]).toEqual([
            0x14, 0x90
        ]);
        expect([...(buildAacLcAudioSpecificConfig(11_025, 2) ?? [])]).toEqual([
            0x15, 0x10
        ]);
        expect([...(buildAacLcAudioSpecificConfig(8000, 2) ?? [])]).toEqual([
            0x15, 0x90
        ]);
        expect(buildAacLcAudioSpecificConfig(25_000, 2)).toBeNull();
    });
});
