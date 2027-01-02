import { describe, expect, test } from 'vitest';
import { buildOpusHead, OPUS_SURROUND_5_1 } from '../opusHead';

describe('OPUS_SURROUND_5_1', () => {
    test('defines the frozen RFC 7845 5.1 channel layout', () => {
        expect(OPUS_SURROUND_5_1).toEqual({
            channels: 6,
            coupledStreams: 2,
            mapping: [0, 4, 1, 2, 3, 5],
            streams: 4
        });
        expect(Object.isFrozen(OPUS_SURROUND_5_1)).toBe(true);
        expect(Object.isFrozen(OPUS_SURROUND_5_1.mapping)).toBe(true);
    });
});

describe('buildOpusHead', () => {
    test('builds the exact 27-byte OpusHead identification header for 5.1', () => {
        const head = buildOpusHead(OPUS_SURROUND_5_1);

        expect(head).toBeInstanceOf(Uint8Array);
        expect(head).toHaveLength(27);
        expect([...head]).toEqual([
            0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x06, 0x38,
            0x01, 0x80, 0xbb, 0x00, 0x00, 0x00, 0x00, 0x01, 0x04, 0x02, 0x00,
            0x04, 0x01, 0x02, 0x03, 0x05
        ]);
    });

    test('encodes custom input sampleRate in little-endian uint32 at offset 12', () => {
        const head = buildOpusHead(OPUS_SURROUND_5_1, 44_100);
        const view = new DataView(
            head.buffer,
            head.byteOffset,
            head.byteLength
        );

        expect(view.getUint32(12, true)).toBe(44_100);

        const highBit = buildOpusHead(OPUS_SURROUND_5_1, 0x8000_0001);

        expect(
            new DataView(
                highBit.buffer,
                highBit.byteOffset,
                highBit.byteLength
            ).getUint32(12, true)
        ).toBe(0x8000_0001);
    });

    test('returns a fresh buffer on every call', () => {
        const first = buildOpusHead(OPUS_SURROUND_5_1);
        const second = buildOpusHead(OPUS_SURROUND_5_1);

        expect(first).not.toBe(second);
        expect(first.buffer).not.toBe(second.buffer);

        first[0] = 0x00;
        expect(second[0]).toBe(0x4f);
    });

    test('builds a 29-byte header for a custom 7.1 layout', () => {
        const head = buildOpusHead({
            channels: 8,
            coupledStreams: 3,
            mapping: [0, 6, 1, 2, 3, 4, 5, 7],
            streams: 5
        });

        expect(head).toHaveLength(29);
        expect([...head]).toEqual([
            0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 0x01, 0x08, 0x38,
            0x01, 0x80, 0xbb, 0x00, 0x00, 0x00, 0x00, 0x01, 0x05, 0x03, 0x00,
            0x06, 0x01, 0x02, 0x03, 0x04, 0x05, 0x07
        ]);
    });
});
