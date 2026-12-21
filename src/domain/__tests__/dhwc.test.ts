import { describe, expect, test } from 'vitest';
import {
    chunkDhwcFrame,
    decodeDhwcChunk,
    deriveDhwcCodecCandidates,
    DHWC_CODEC_ID,
    DHWC_FLAG,
    DHWC_HEADER_BYTES,
    DHWC_MAX_CHUNK_PAYLOAD,
    DHWC_MAX_MESSAGE_BYTES,
    encodeDhwcChunk,
    lookupDhwcCodec
} from '../dhwc';

describe('DHWC codec lookup', () => {
    test('looks up all supported wire codec ids and returns null for unknown ids', () => {
        expect(lookupDhwcCodec(DHWC_CODEC_ID.H264_ANNEXB)).toEqual({
            codec: 'avc1.64002a',
            family: 'avc',
            format: 'annexb',
            id: 1,
            name: 'h264_annexb'
        });
        expect(lookupDhwcCodec(DHWC_CODEC_ID.H264_AVCC)?.name).toBe(
            'h264_avcc'
        );
        expect(lookupDhwcCodec(DHWC_CODEC_ID.VP9)?.name).toBe('vp9');
        expect(lookupDhwcCodec(DHWC_CODEC_ID.HEVC_ANNEXB)?.name).toBe(
            'hevc_annexb'
        );
        expect(lookupDhwcCodec(DHWC_CODEC_ID.HEVC_AVCC)?.name).toBe(
            'hevc_avcc'
        );
        expect(lookupDhwcCodec(99)).toBeNull();
        expect(Object.isFrozen(lookupDhwcCodec(1))).toBe(true);
        expect(DHWC_MAX_CHUNK_PAYLOAD).toBe(
            DHWC_MAX_MESSAGE_BYTES - DHWC_HEADER_BYTES
        );
    });

    test('deriveDhwcCodecCandidates parses avcC/hvcC levels and falls back from 4K60 to 1080p60', () => {
        const avcSpec = lookupDhwcCodec(DHWC_CODEC_ID.H264_AVCC);
        const avcAnnexbSpec = lookupDhwcCodec(DHWC_CODEC_ID.H264_ANNEXB);
        const hevcSpec = lookupDhwcCodec(DHWC_CODEC_ID.HEVC_AVCC);
        const vp9Spec = lookupDhwcCodec(DHWC_CODEC_ID.VP9);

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
            const avc51 = deriveDhwcCodecCandidates(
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
                deriveDhwcCodecCandidates(
                    avcSpec,
                    new Uint8Array([0x01, 0x64, 0x00, 0x34])
                )
            ).toEqual(['avc1.640034', 'avc1.64002a']);

            expect(
                deriveDhwcCodecCandidates(avcSpec, new Uint8Array([0x02, 0x64]))
            ).toEqual(['avc1.640034', 'avc1.64002a']);

            expect(deriveDhwcCodecCandidates(avcAnnexbSpec)).toEqual([
                'avc1.640034',
                'avc1.64002a'
            ]);

            const hvcc = new Uint8Array(13);

            hvcc[0] = 1;
            hvcc[12] = 150;
            expect(deriveDhwcCodecCandidates(hevcSpec, hvcc)).toEqual([
                'hvc1.1.6.L150.B0',
                'hvc1.1.6.L153.B0',
                'hvc1.1.6.L120.90'
            ]);

            const hvccZeroLevel = new Uint8Array(13);

            hvccZeroLevel[0] = 1;
            hvccZeroLevel[12] = 0;
            expect(deriveDhwcCodecCandidates(hevcSpec, hvccZeroLevel)).toEqual([
                'hvc1.1.6.L153.B0',
                'hvc1.1.6.L120.90'
            ]);

            expect(
                deriveDhwcCodecCandidates(hevcSpec, new Uint8Array([1, 2, 3]))
            ).toEqual(['hvc1.1.6.L153.B0', 'hvc1.1.6.L120.90']);

            expect(deriveDhwcCodecCandidates(vp9Spec, null)).toEqual([
                'vp09.00.51.08',
                'vp09.00.41.08'
            ]);
        }
    });
});

describe('encodeDhwcChunk, decodeDhwcChunk and chunkDhwcFrame', () => {
    test('round-trips 24-byte DHWC header and payload from Uint8Array and ArrayBuffer', () => {
        const payload = new Uint8Array([1, 2, 3, 4, 5]);
        const encoded = encodeDhwcChunk(
            {
                chunkCount: 2,
                chunkIdx: 1,
                codec: DHWC_CODEC_ID.H264_ANNEXB,
                flags: DHWC_FLAG.KEY,
                frameId: 42,
                hostDrawMs: 1234.5
            },
            payload
        );

        expect(encoded.byteLength).toBe(DHWC_HEADER_BYTES + 5);
        expect([...encoded.subarray(0, 4)]).toEqual([0x44, 0x48, 0x57, 0x43]);

        const decodedFromView = decodeDhwcChunk(encoded);
        const decodedFromBuffer = decodeDhwcChunk(encoded.buffer);

        expect(decodedFromView).not.toBeNull();
        expect(Object.isFrozen(decodedFromView)).toBe(true);
        expect(decodedFromView?.codec).toBe(DHWC_CODEC_ID.H264_ANNEXB);
        expect(decodedFromView?.flags).toBe(DHWC_FLAG.KEY);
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
            decodeDhwcChunk(new Uint8Array(DHWC_HEADER_BYTES - 1))
        ).toBeNull();

        const valid = encodeDhwcChunk(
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
            expect(decodeDhwcChunk(badMagic)).toBeNull();
        }

        const zeroCount = new Uint8Array(valid);

        zeroCount[7] = 0;
        expect(decodeDhwcChunk(zeroCount)).toBeNull();

        const idxOverflow = new Uint8Array(valid);

        idxOverflow[6] = 1;
        idxOverflow[7] = 1;
        expect(decodeDhwcChunk(idxOverflow)).toBeNull();

        const lenOverflow = new Uint8Array(valid);

        new DataView(lenOverflow.buffer).setUint32(12, 999, true);
        expect(decodeDhwcChunk(lenOverflow)).toBeNull();

        const nanDraw = encodeDhwcChunk(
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

        expect(decodeDhwcChunk(nanDraw)).toBeNull();
    });

    test('chunks frames into bounded messages and rejects invalid maxPayload or >255 chunks', () => {
        const emptyChunks = chunkDhwcFrame({
            codec: DHWC_CODEC_ID.VP9,
            flags: DHWC_FLAG.DESC,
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

        const chunks = chunkDhwcFrame(
            {
                codec: DHWC_CODEC_ID.H264_AVCC,
                flags: DHWC_FLAG.KEY,
                frameId: 7,
                hostDrawMs: 55.25,
                payload: bigPayload
            },
            30
        );

        expect(chunks).toHaveLength(4);

        expect(() =>
            chunkDhwcFrame(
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
            chunkDhwcFrame(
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
