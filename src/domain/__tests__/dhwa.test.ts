import { describe, expect, test } from 'vitest';
import {
    buildAacLcAudioSpecificConfig,
    decodeDhwaPacket,
    DHWA_CODEC_ID,
    DHWA_FLAG,
    DHWA_HEADER_BYTES,
    DHWA_MAGIC_0,
    DHWA_MAGIC_1,
    DHWA_MAGIC_2,
    DHWA_MAGIC_3,
    DHWA_MAX_PAYLOAD_BYTES,
    encodeDhwaPacket,
    isAdtsFrame,
    lookupDhwaCodec,
    parseOpusTocFrameDurationUs
} from '../dhwa';

describe('DHWA audio framing, ADTS detection and AAC-LC AudioSpecificConfig', () => {
    test('looks up supported DHWA audio codecs and returns null for unknown ids', () => {
        expect(lookupDhwaCodec(DHWA_CODEC_ID.OPUS)).toEqual({
            codec: 'opus',
            id: 1,
            name: 'opus'
        });
        expect(lookupDhwaCodec(DHWA_CODEC_ID.AAC)).toEqual({
            codec: 'mp4a.40.2',
            id: 2,
            name: 'aac'
        });
        expect(lookupDhwaCodec(0)).toBeNull();
        expect(lookupDhwaCodec(99)).toBeNull();
        expect(Object.isFrozen(lookupDhwaCodec(DHWA_CODEC_ID.OPUS))).toBe(true);
        expect([
            DHWA_MAGIC_0,
            DHWA_MAGIC_1,
            DHWA_MAGIC_2,
            DHWA_MAGIC_3
        ]).toEqual([0x44, 0x48, 0x57, 0x41]);
    });

    test('round-trips 24-byte DHWA packets for Opus and AAC across stereo and 5.1', () => {
        const cases = [
            {
                channels: 2 as const,
                codec: DHWA_CODEC_ID.OPUS,
                flags: DHWA_FLAG.KEY,
                frameId: 0,
                hostCaptureMs: 1234.5,
                payload: new Uint8Array([0xfc, 0x01, 0x02]),
                sampleRate: 48_000
            },
            {
                channels: 6 as const,
                codec: DHWA_CODEC_ID.OPUS,
                flags: DHWA_FLAG.DESC,
                frameId: 1,
                hostCaptureMs: 2345.25,
                payload: new Uint8Array([0x4f, 0x70, 0x75, 0x73]),
                sampleRate: 48_000
            },
            {
                channels: 2 as const,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 42,
                hostCaptureMs: 3456.75,
                payload: new Uint8Array([0x21, 0x00, 0x49]),
                sampleRate: 44_100
            },
            {
                channels: 6 as const,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.DESC,
                frameId: 99,
                hostCaptureMs: 4567.125,
                payload: new Uint8Array([0x11, 0xb0]),
                sampleRate: 48_000
            }
        ];

        for (const item of cases) {
            const encoded = encodeDhwaPacket(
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
                DHWA_HEADER_BYTES + item.payload.byteLength
            );
            expect(encoded[7]).toBe(0);

            const fromView = decodeDhwaPacket(encoded);
            const fromBuffer = decodeDhwaPacket(encoded.buffer);

            expect(fromView).not.toBeNull();
            expect(Object.isFrozen(fromView)).toBe(false);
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

    test('throws RangeError when encoding DHWA payload above 65535 bytes and accepts exact max and high-bit frameId', () => {
        const maxPayload = encodeDhwaPacket(
            {
                channels: 2,
                codec: DHWA_CODEC_ID.OPUS,
                flags: DHWA_FLAG.KEY,
                frameId: 0x8000_0001,
                hostCaptureMs: 10,
                sampleRate: 48_000
            },
            new Uint8Array(DHWA_MAX_PAYLOAD_BYTES)
        );
        const decodedMax = decodeDhwaPacket(maxPayload);

        expect(decodedMax?.payloadLen).toBe(DHWA_MAX_PAYLOAD_BYTES);
        expect(decodedMax?.frameId).toBe(0x8000_0001);

        expect(() =>
            encodeDhwaPacket(
                {
                    channels: 2,
                    codec: DHWA_CODEC_ID.OPUS,
                    flags: DHWA_FLAG.KEY,
                    frameId: 1,
                    hostCaptureMs: 10,
                    sampleRate: 48_000
                },
                new Uint8Array(DHWA_MAX_PAYLOAD_BYTES + 1)
            )
        ).toThrow(RangeError);
    });

    test('rejects malformed, bad-magic, invalid-channel, out-of-range-rate, truncated and non-finite DHWA packets', () => {
        expect(
            decodeDhwaPacket(new Uint8Array(DHWA_HEADER_BYTES - 1))
        ).toBeNull();

        const valid = encodeDhwaPacket(
            {
                channels: 2,
                codec: DHWA_CODEC_ID.OPUS,
                flags: DHWA_FLAG.KEY,
                frameId: 5,
                hostCaptureMs: 100.5,
                sampleRate: 48_000
            },
            new Uint8Array([1, 2, 3])
        );

        for (let magicIdx = 0; magicIdx < 4; magicIdx += 1) {
            const badMagic = new Uint8Array(valid);

            badMagic[magicIdx] = 0x00;
            expect(decodeDhwaPacket(badMagic)).toBeNull();
        }

        for (const badChannels of [0, 1, 4, 8]) {
            const mutated = new Uint8Array(valid);

            mutated[6] = badChannels;
            expect(decodeDhwaPacket(mutated)).toBeNull();
        }

        for (const badRate of [0, 7999, 48_001]) {
            const mutated = new Uint8Array(valid);

            new DataView(mutated.buffer).setUint16(8, badRate, true);
            expect(decodeDhwaPacket(mutated)).toBeNull();
        }

        const truncated = new Uint8Array(valid);

        new DataView(truncated.buffer).setUint16(10, 50, true);
        expect(decodeDhwaPacket(truncated)).toBeNull();

        const nanCapture = encodeDhwaPacket(
            {
                channels: 2,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 6,
                hostCaptureMs: Number.NaN,
                sampleRate: 48_000
            },
            new Uint8Array([1])
        );

        expect(decodeDhwaPacket(nanCapture)).toBeNull();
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

    test('parses RFC 6716 Opus TOC frame durations across all 32 configs and handles empty payload', () => {
        expect(parseOpusTocFrameDurationUs(new Uint8Array(0))).toBeNull();

        const expectedByConfig: readonly number[] = [
            10_000, 20_000, 40_000, 60_000, 10_000, 20_000, 40_000, 60_000,
            10_000, 20_000, 40_000, 60_000, 10_000, 20_000, 10_000, 20_000,
            2500, 5000, 10_000, 20_000, 2500, 5000, 10_000, 20_000, 2500, 5000,
            10_000, 20_000, 2500, 5000, 10_000, 20_000
        ];

        for (let config = 0; config < 32; config += 1) {
            expect(
                parseOpusTocFrameDurationUs(new Uint8Array([(config << 3) | 4]))
            ).toBe(expectedByConfig[config]);
        }
    });
});
