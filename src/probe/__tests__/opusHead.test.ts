import { describe, expect, test } from 'vitest';
import { buildOpusHead, OPUS_SURROUND_5_1 } from '../opusHead';

describe('buildOpusHead', () => {
    test('writes the 5.1 header libopus surround streams use', () => {
        expect([...buildOpusHead(OPUS_SURROUND_5_1)]).toEqual([
            ...[0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64],
            1,
            6,
            ...[0x38, 0x01],
            ...[0x80, 0xbb, 0x00, 0x00],
            ...[0x00, 0x00],
            1,
            4,
            2,
            ...[0, 4, 1, 2, 3, 5]
        ]);
    });

    test('sizes the header by the channel mapping', () => {
        expect(
            buildOpusHead({
                channels: 8,
                coupledStreams: 3,
                mapping: [0, 6, 1, 2, 3, 4, 5, 7],
                streams: 5
            })
        ).toHaveLength(29);
    });
});
