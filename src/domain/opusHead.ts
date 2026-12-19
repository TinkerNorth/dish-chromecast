export interface OpusChannelLayout {
    readonly channels: number;
    readonly coupledStreams: number;
    readonly mapping: readonly number[];
    readonly streams: number;
}

export const OPUS_SURROUND_5_1: OpusChannelLayout = Object.freeze({
    channels: 6,
    coupledStreams: 2,
    mapping: Object.freeze([0, 4, 1, 2, 3, 5]),
    streams: 4
});

const OPUS_HEAD_MAGIC = Object.freeze([
    0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64
] as const);
const OPUS_PRE_SKIP = 312;
const OPUS_SAMPLE_RATE = 48_000;
const VORBIS_CHANNEL_ORDER = 1;

/**
 * Build the Opus identification header for a multichannel layout without
 * depending on browser globals. WebCodecs refuses an Opus configuration of
 * more than two channels without it.
 * Layout (RFC 7845 section 5.1): "OpusHead", version, channels, pre-skip,
 * input rate, output gain, mapping family, streams, coupled streams, mapping.
 * @param layout - Channel count, stream split and channel mapping.
 * @param sampleRate - Input sample rate in Hz (default 48000).
 * @returns Fresh header bytes for the given layout.
 */
export function buildOpusHead(
    layout: OpusChannelLayout,
    sampleRate = OPUS_SAMPLE_RATE
): Uint8Array<ArrayBuffer> {
    const head = new Uint8Array(21 + layout.mapping.length);
    const view = new DataView(head.buffer);

    head.set(OPUS_HEAD_MAGIC, 0);
    view.setUint8(8, 1);
    view.setUint8(9, layout.channels);
    view.setUint16(10, OPUS_PRE_SKIP, true);
    view.setUint32(12, sampleRate >>> 0, true);
    view.setInt16(16, 0, true);
    view.setUint8(18, VORBIS_CHANNEL_ORDER);
    view.setUint8(19, layout.streams);
    view.setUint8(20, layout.coupledStreams);
    head.set(layout.mapping, 21);

    return head;
}
