import { expectDefined } from './report';

export const DHWC_MAGIC_0 = 0x44;
export const DHWC_MAGIC_1 = 0x48;
export const DHWC_MAGIC_2 = 0x57;
export const DHWC_MAGIC_3 = 0x43;
export const DHWC_HEADER_BYTES = 24;
export const DHWC_MAX_MESSAGE_BYTES = 16_384;
export const DHWC_MAX_CHUNK_PAYLOAD =
    DHWC_MAX_MESSAGE_BYTES - DHWC_HEADER_BYTES;

export const DHWA_MAGIC_0 = 0x44;
export const DHWA_MAGIC_1 = 0x48;
export const DHWA_MAGIC_2 = 0x57;
export const DHWA_MAGIC_3 = 0x41;
export const DHWA_HEADER_BYTES = 24;
export const DHWA_MAX_PAYLOAD_BYTES = 0xffff;

const DHWA_MIN_SAMPLE_RATE = 8000;
const DHWA_MAX_SAMPLE_RATE = 48_000;

export const DHWA_FLAG = Object.freeze({
    DESC: 0x02,
    KEY: 0x01
} as const);

export const DHWA_CODEC_ID = Object.freeze({
    AAC: 2,
    OPUS: 1
} as const);

export type DhwaChannels = 2 | 6;

export interface DhwaCodecSpec {
    readonly codec: string;
    readonly id: number;
    readonly name: 'aac' | 'opus';
}

const DHWA_CODEC_TABLE: ReadonlyMap<number, DhwaCodecSpec> = new Map<
    number,
    DhwaCodecSpec
>([
    [
        DHWA_CODEC_ID.OPUS,
        Object.freeze({
            codec: 'opus',
            id: DHWA_CODEC_ID.OPUS,
            name: 'opus'
        })
    ],
    [
        DHWA_CODEC_ID.AAC,
        Object.freeze({
            codec: 'mp4a.40.2',
            id: DHWA_CODEC_ID.AAC,
            name: 'aac'
        })
    ]
]);

const AAC_SAMPLE_RATE_INDEX: ReadonlyMap<number, number> = new Map<
    number,
    number
>([
    [96_000, 0],
    [88_200, 1],
    [64_000, 2],
    [48_000, 3],
    [44_100, 4],
    [32_000, 5],
    [24_000, 6],
    [22_050, 7],
    [16_000, 8],
    [12_000, 9],
    [11_025, 10],
    [8000, 11],
    [7350, 12]
]);

// RFC 6716 Section 3.1 Table 2: frame duration in microseconds indexed by TOC config (0..31).
const OPUS_TOC_FRAME_DURATION_US: readonly number[] = Object.freeze([
    10_000, 20_000, 40_000, 60_000, 10_000, 20_000, 40_000, 60_000, 10_000,
    20_000, 40_000, 60_000, 10_000, 20_000, 10_000, 20_000, 2500, 5000, 10_000,
    20_000, 2500, 5000, 10_000, 20_000, 2500, 5000, 10_000, 20_000, 2500, 5000,
    10_000, 20_000
]);

export const DHPP_MAGIC_0 = 0x44;
export const DHPP_MAGIC_1 = 0x48;
export const DHPP_MAGIC_2 = 0x50;
export const DHPP_MAGIC_3 = 0x50;
export const DHPP_KIND_PING = 1;
export const DHPP_KIND_PONG = 2;
export const DHPP_PACKET_BYTES = 32;

export const DHWC_FLAG = Object.freeze({
    DESC: 0x02,
    KEY: 0x01
} as const);

export const DHWC_CODEC_ID = Object.freeze({
    H264_ANNEXB: 1,
    H264_AVCC: 2,
    HEVC_ANNEXB: 4,
    HEVC_AVCC: 5,
    VP9: 3
} as const);

export type DhwcCodecFamily = 'avc' | 'hevc' | 'vp9';

export type DhwcCodecFormat = 'annexb' | 'avc' | 'hevc' | null;

export interface DhwcCodecSpec {
    readonly codec: string;
    readonly family: DhwcCodecFamily;
    readonly format: DhwcCodecFormat;
    readonly id: number;
    readonly name: string;
}

const CODEC_TABLE: ReadonlyMap<number, DhwcCodecSpec> = new Map<
    number,
    DhwcCodecSpec
>([
    [
        DHWC_CODEC_ID.H264_ANNEXB,
        Object.freeze({
            codec: 'avc1.64002a',
            family: 'avc',
            format: 'annexb',
            id: DHWC_CODEC_ID.H264_ANNEXB,
            name: 'h264_annexb'
        })
    ],
    [
        DHWC_CODEC_ID.H264_AVCC,
        Object.freeze({
            codec: 'avc1.64002a',
            family: 'avc',
            format: 'avc',
            id: DHWC_CODEC_ID.H264_AVCC,
            name: 'h264_avcc'
        })
    ],
    [
        DHWC_CODEC_ID.VP9,
        Object.freeze({
            codec: 'vp09.00.41.08',
            family: 'vp9',
            format: null,
            id: DHWC_CODEC_ID.VP9,
            name: 'vp9'
        })
    ],
    [
        DHWC_CODEC_ID.HEVC_ANNEXB,
        Object.freeze({
            codec: 'hvc1.1.6.L120.90',
            family: 'hevc',
            format: 'annexb',
            id: DHWC_CODEC_ID.HEVC_ANNEXB,
            name: 'hevc_annexb'
        })
    ],
    [
        DHWC_CODEC_ID.HEVC_AVCC,
        Object.freeze({
            codec: 'hvc1.1.6.L120.90',
            family: 'hevc',
            format: 'hevc',
            id: DHWC_CODEC_ID.HEVC_AVCC,
            name: 'hevc_avcc'
        })
    ]
]);

const CODEC_FALLBACKS: Record<DhwcCodecFamily, readonly string[]> =
    Object.freeze({
        avc: Object.freeze(['avc1.640034', 'avc1.64002a']),
        hevc: Object.freeze(['hvc1.1.6.L153.B0', 'hvc1.1.6.L120.90']),
        vp9: Object.freeze(['vp09.00.51.08', 'vp09.00.41.08'])
    });

export interface DhwcChunkHeader {
    readonly chunkCount: number;
    readonly chunkIdx: number;
    readonly codec: number;
    readonly flags: number;
    readonly frameId: number;
    readonly hostDrawMs: number;
}

export interface DhwcChunkMessage extends DhwcChunkHeader {
    readonly payload: Uint8Array;
    readonly payloadLen: number;
}

export interface DhwcFrame {
    readonly codec: number;
    readonly flags: number;
    readonly frameId: number;
    readonly hostDrawMs: number;
    readonly payload: Uint8Array;
}

export type DhwcDropReason = 'incomplete-frame' | 'reassembly-timeout';

export interface DhwcDroppedFrame {
    readonly frameId: number;
    readonly reason: DhwcDropReason;
}

export interface DhwcFrameReassembler {
    readonly drainDrops: () => readonly DhwcDroppedFrame[];
    readonly droppedIncomplete: () => number;
    readonly pruneExpired: (nowMs: number) => number;
    readonly push: (
        message: DhwcChunkMessage,
        nowMs?: number
    ) => DhwcFrame | null;
    readonly reset: () => void;
}

export interface KeyframeRequestGate {
    readonly count: () => number;
    readonly reset: () => void;
    readonly tryAcquire: (nowMs: number) => boolean;
}

export interface DhwaHeader {
    readonly channels: DhwaChannels;
    readonly codec: number;
    readonly flags: number;
    readonly frameId: number;
    readonly hostCaptureMs: number;
    readonly sampleRate: number;
}

export interface DhwaPacket extends DhwaHeader {
    readonly payload: Uint8Array;
    readonly payloadLen: number;
}

export type DhppClockKind = typeof DHPP_KIND_PING | typeof DHPP_KIND_PONG;

export interface DhppClockPacket {
    readonly clientT0Ms: number;
    readonly hostNowMs: number;
    readonly kind: DhppClockKind;
    readonly seq: number;
}

export interface ClockSample {
    readonly clientT0Ms: number;
    readonly clientT1Ms: number;
    readonly hostNowMs: number;
    readonly offsetMs: number;
    readonly rttMs: number;
}

export interface ClockSyncSummary {
    readonly offsetMs: number | null;
    readonly rttMinMs: number | null;
    readonly rttP50Ms: number | null;
    readonly rttP95Ms: number | null;
    readonly samples: number;
}

export interface ClockSyncTracker {
    readonly bestSample: () => ClockSample | null;
    readonly hostToClientMs: (hostMs: number) => number | null;
    readonly recordSample: (
        clientT0Ms: number,
        hostNowMs: number,
        clientT1Ms: number
    ) => ClockSample | null;
    readonly reset: () => void;
    readonly summary: () => ClockSyncSummary;
}

export interface PercentileSummary {
    readonly count: number;
    readonly max: number | null;
    readonly mean: number | null;
    readonly min: number | null;
    readonly p50: number | null;
    readonly p95: number | null;
}

export interface SampleWindow {
    readonly percentiles: () => PercentileSummary;
    readonly push: (value: number) => void;
    readonly reset: () => void;
}

export interface FpsWindow {
    readonly fps: (nowMs?: number) => number | null;
    readonly push: (timestampMs: number) => void;
    readonly reset: () => void;
}

export interface MonotonicTimestampAnchor {
    readonly next: (hostMs: number, fallbackStepUs: number) => number;
    readonly reset: () => void;
}

/**
 * Look up a frozen DHWC codec specification by wire codec id.
 * @param codecId - Numeric codec id byte from an DHWC header.
 * @returns Matching codec spec, or null when unknown.
 */
export function lookupDhwcCodec(codecId: number): DhwcCodecSpec | null {
    return CODEC_TABLE.get(codecId) ?? null;
}

/**
 * Compare two nullable byte arrays for exact byte-for-byte equality.
 * @param left - First byte array or null.
 * @param right - Second byte array or null.
 * @returns True when both are null or have identical lengths and bytes.
 */
export function bytesEqual(
    left: Uint8Array | null,
    right: Uint8Array | null
): boolean {
    if (left === right) {
        return true;
    }

    if (left === null || right === null) {
        return false;
    }

    if (left.byteLength !== right.byteLength) {
        return false;
    }

    for (let idx = 0; idx < left.byteLength; idx += 1) {
        if (left[idx] !== right[idx]) {
            return false;
        }
    }

    return true;
}

/**
 * Parse an exact WebCodecs codec string from an ISO avcC or hvcC description.
 * @param spec - DHWC video codec specification.
 * @param description - Optional codec configuration record bytes.
 * @returns Exact codec string when recognized, or null.
 */
function parseExactDhwcCodec(
    spec: DhwcCodecSpec,
    description: Uint8Array | null
): string | null {
    if (description === null) {
        return null;
    }

    if (
        spec.family === 'avc' &&
        description.byteLength >= 4 &&
        description[0] === 1
    ) {
        const view = new DataView(
            description.buffer,
            description.byteOffset,
            4
        );
        const profile = view.getUint8(1).toString(16).padStart(2, '0');
        const compat = view.getUint8(2).toString(16).padStart(2, '0');
        const level = view.getUint8(3).toString(16).padStart(2, '0');

        return `avc1.${profile}${compat}${level}`;
    }

    if (
        spec.family === 'hevc' &&
        description.byteLength >= 13 &&
        description[0] === 1
    ) {
        const level = new DataView(
            description.buffer,
            description.byteOffset,
            13
        ).getUint8(12);

        if (level > 0) {
            return `hvc1.1.6.L${level}.B0`;
        }
    }

    return null;
}

/**
 * Derive ordered WebCodecs VideoDecoder codec candidates for an DHWC stream:
 * exact profile/level parsed from avcC/hvcC when available, followed by
 * 4K60-capable levels and then 1080p60 fallback levels.
 * @param spec - DHWC video codec specification.
 * @param description - Optional avcC or hvcC configuration record bytes.
 * @returns Frozen deduplicated array of candidate codec strings.
 */
export function deriveDhwcCodecCandidates(
    spec: DhwcCodecSpec,
    description: Uint8Array | null = null
): readonly string[] {
    const candidates: string[] = [];
    const add = (codec: string): void => {
        if (!candidates.includes(codec)) {
            candidates.push(codec);
        }
    };
    const exact = parseExactDhwcCodec(spec, description);

    if (exact !== null) {
        add(exact);
    }

    for (const fallback of CODEC_FALLBACKS[spec.family]) {
        add(fallback);
    }

    add(spec.codec);

    return Object.freeze(candidates);
}

/**
 * Look up a frozen DHWA audio codec specification by wire codec id.
 * @param codecId - Numeric codec id byte from an DHWA header.
 * @returns Matching audio codec spec, or null when unknown.
 */
export function lookupDhwaCodec(codecId: number): DhwaCodecSpec | null {
    return DHWA_CODEC_TABLE.get(codecId) ?? null;
}

/**
 * Round a finite number to fixed decimal places, or return null.
 * @param value - Candidate number or null.
 * @param decimals - Decimal precision (default 3).
 * @returns Rounded number or null.
 */
export function roundOrNull(value: number | null, decimals = 3): number | null {
    if (value === null || !Number.isFinite(value)) {
        return null;
    }

    const factor = 10 ** decimals;

    return Math.round(value * factor) / factor;
}

/**
 * Convert an ArrayBuffer or Uint8Array into a Uint8Array view without copying.
 * @param input - Binary buffer or view.
 * @returns Uint8Array view over the input bytes.
 */
function asByteView(input: ArrayBuffer | Uint8Array): Uint8Array {
    return input instanceof Uint8Array ? input : new Uint8Array(input);
}

/**
 * Copy a byte slice into an independent Uint8Array backed by a fresh ArrayBuffer.
 * @param slice - Source byte slice.
 * @returns Independent Uint8Array copy.
 */
function copyBytes(slice: Uint8Array): Uint8Array {
    const copy = new Uint8Array(slice.byteLength);

    copy.set(slice);

    return copy;
}

/**
 * Encode one 24-byte DHWC header followed by its payload bytes.
 * @param header - Chunk header metadata.
 * @param payload - Chunk payload bytes.
 * @returns Encoded DHWC binary message.
 */
export function encodeDhwcChunk(
    header: DhwcChunkHeader,
    payload: Uint8Array
): Uint8Array<ArrayBuffer> {
    const payloadLen = payload.byteLength;
    const out = new Uint8Array(DHWC_HEADER_BYTES + payloadLen);
    const view = new DataView(out.buffer, out.byteOffset, DHWC_HEADER_BYTES);

    view.setUint8(0, DHWC_MAGIC_0);
    view.setUint8(1, DHWC_MAGIC_1);
    view.setUint8(2, DHWC_MAGIC_2);
    view.setUint8(3, DHWC_MAGIC_3);
    view.setUint8(4, header.codec & 0xff);
    view.setUint8(5, header.flags & 0xff);
    view.setUint8(6, header.chunkIdx & 0xff);
    view.setUint8(7, header.chunkCount & 0xff);
    view.setUint32(8, header.frameId >>> 0, true);
    view.setUint32(12, payloadLen >>> 0, true);
    view.setFloat64(16, header.hostDrawMs, true);
    out.set(payload, DHWC_HEADER_BYTES);

    return out;
}

/**
 * Decode one 24-byte DHWC chunk message from binary data.
 * @param input - Raw ArrayBuffer or Uint8Array received from transport.
 * @returns Frozen decoded chunk, or null when malformed or truncated.
 */
export function decodeDhwcChunk(
    input: ArrayBuffer | Uint8Array
): DhwcChunkMessage | null {
    const bytes = asByteView(input);

    if (bytes.byteLength < DHWC_HEADER_BYTES) {
        return null;
    }

    const view = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        DHWC_HEADER_BYTES
    );

    if (
        view.getUint8(0) !== DHWC_MAGIC_0 ||
        view.getUint8(1) !== DHWC_MAGIC_1 ||
        view.getUint8(2) !== DHWC_MAGIC_2 ||
        view.getUint8(3) !== DHWC_MAGIC_3
    ) {
        return null;
    }

    const codec = view.getUint8(4);
    const flags = view.getUint8(5);
    const chunkIdx = view.getUint8(6);
    const chunkCount = view.getUint8(7);
    const frameId = view.getUint32(8, true);
    const payloadLen = view.getUint32(12, true);
    const hostDrawMs = view.getFloat64(16, true);

    if (
        chunkCount === 0 ||
        chunkIdx >= chunkCount ||
        DHWC_HEADER_BYTES + payloadLen > bytes.byteLength ||
        !Number.isFinite(hostDrawMs)
    ) {
        return null;
    }

    const payload = bytes.subarray(
        DHWC_HEADER_BYTES,
        DHWC_HEADER_BYTES + payloadLen
    );

    return Object.freeze({
        chunkCount,
        chunkIdx,
        codec,
        flags,
        frameId,
        hostDrawMs,
        payload,
        payloadLen
    });
}

/**
 * Encode one 24-byte DHWA audio packet header followed by its payload bytes.
 * @param header - Audio packet header metadata.
 * @param payload - Encoded audio frame or codec description bytes.
 * @returns Encoded DHWA binary message.
 */
export function encodeDhwaPacket(
    header: DhwaHeader,
    payload: Uint8Array
): Uint8Array<ArrayBuffer> {
    const payloadLen = payload.byteLength;

    if (payloadLen > DHWA_MAX_PAYLOAD_BYTES) {
        throw new RangeError(
            `DHWA payload exceeds ${DHWA_MAX_PAYLOAD_BYTES} bytes`
        );
    }

    const out = new Uint8Array(DHWA_HEADER_BYTES + payloadLen);
    const view = new DataView(out.buffer, out.byteOffset, DHWA_HEADER_BYTES);

    view.setUint8(0, DHWA_MAGIC_0);
    view.setUint8(1, DHWA_MAGIC_1);
    view.setUint8(2, DHWA_MAGIC_2);
    view.setUint8(3, DHWA_MAGIC_3);
    view.setUint8(4, header.codec & 0xff);
    view.setUint8(5, header.flags & 0xff);
    view.setUint8(6, header.channels & 0xff);
    view.setUint8(7, 0);
    view.setUint16(8, header.sampleRate & 0xffff, true);
    view.setUint16(10, payloadLen & 0xffff, true);
    view.setUint32(12, header.frameId >>> 0, true);
    view.setFloat64(16, header.hostCaptureMs, true);
    out.set(payload, DHWA_HEADER_BYTES);

    return out;
}

/**
 * Decode one 24-byte DHWA audio packet from binary data.
 * @param input - Raw ArrayBuffer or Uint8Array received from transport.
 * @returns Frozen decoded audio packet, or null when malformed or truncated.
 */
export function decodeDhwaPacket(
    input: ArrayBuffer | Uint8Array
): DhwaPacket | null {
    const bytes = asByteView(input);

    if (bytes.byteLength < DHWA_HEADER_BYTES) {
        return null;
    }

    const view = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        DHWA_HEADER_BYTES
    );

    if (
        view.getUint8(0) !== DHWA_MAGIC_0 ||
        view.getUint8(1) !== DHWA_MAGIC_1 ||
        view.getUint8(2) !== DHWA_MAGIC_2 ||
        view.getUint8(3) !== DHWA_MAGIC_3
    ) {
        return null;
    }

    const codec = view.getUint8(4);
    const flags = view.getUint8(5);
    const channelsByte = view.getUint8(6);
    const sampleRate = view.getUint16(8, true);
    const payloadLen = view.getUint16(10, true);
    const frameId = view.getUint32(12, true);
    const hostCaptureMs = view.getFloat64(16, true);

    if (
        (channelsByte !== 2 && channelsByte !== 6) ||
        sampleRate < DHWA_MIN_SAMPLE_RATE ||
        sampleRate > DHWA_MAX_SAMPLE_RATE ||
        DHWA_HEADER_BYTES + payloadLen > bytes.byteLength ||
        !Number.isFinite(hostCaptureMs)
    ) {
        return null;
    }

    const payload = bytes.subarray(
        DHWA_HEADER_BYTES,
        DHWA_HEADER_BYTES + payloadLen
    );

    return Object.freeze({
        channels: channelsByte,
        codec,
        flags,
        frameId,
        hostCaptureMs,
        payload,
        payloadLen,
        sampleRate
    });
}

/**
 * Tell whether an AAC payload begins with an ADTS 12-bit syncword (0xFFF).
 * @param payload - Raw audio payload bytes.
 * @returns True when the first two bytes start with an ADTS syncword.
 */
export function isAdtsFrame(payload: Uint8Array): boolean {
    const first = payload[0];
    const second = payload[1];

    return first === 0xff && second !== undefined && (second & 0xf0) === 0xf0;
}

/**
 * Build a 2-byte ISO 14496-3 AAC-LC AudioSpecificConfig for standard rates
 * and stereo or 5.1 channel layouts.
 * @param sampleRate - Sampling frequency in Hz.
 * @param channels - Channel count (2 or 6).
 * @returns Fresh 2-byte AudioSpecificConfig, or null for unsupported rates.
 */
export function buildAacLcAudioSpecificConfig(
    sampleRate: number,
    channels: DhwaChannels
): Uint8Array<ArrayBuffer> | null {
    const freqIdx = AAC_SAMPLE_RATE_INDEX.get(sampleRate);

    if (freqIdx === undefined) {
        return null;
    }

    const byte0 = (2 << 3) | (freqIdx >> 1);
    const byte1 = ((freqIdx & 1) << 7) | (channels << 3);

    return new Uint8Array([byte0, byte1]);
}

/**
 * Parse the RFC 6716 frame duration in microseconds from an Opus packet's
 * leading TOC byte (config = payload[0] >> 3).
 * @param payload - Raw encoded Opus frame bytes.
 * @returns Frame duration in microseconds (2500 to 60000), or null when empty.
 */
export function parseOpusTocFrameDurationUs(
    payload: Uint8Array
): number | null {
    const toc = payload[0];

    if (toc === undefined) {
        return null;
    }

    return expectDefined(
        OPUS_TOC_FRAME_DURATION_US[toc >> 3],
        'opus toc duration'
    );
}

/**
 * Split a complete DHWC frame into chunk messages bounded to maxPayload bytes each.
 * @param frame - Complete frame metadata and payload.
 * @param maxPayload - Maximum payload bytes per chunk (default 16360).
 * @returns Frozen array of encoded DHWC chunk messages.
 */
export function chunkDhwcFrame(
    frame: DhwcFrame,
    maxPayload = DHWC_MAX_CHUNK_PAYLOAD
): readonly Uint8Array[] {
    if (!Number.isInteger(maxPayload) || maxPayload <= 0) {
        throw new RangeError('maxPayload must be a positive integer');
    }

    const totalLen = frame.payload.byteLength;
    const chunkCount = Math.max(1, Math.ceil(totalLen / maxPayload));

    if (chunkCount > 255) {
        throw new RangeError(
            `Frame ${frame.frameId} requires ${chunkCount} chunks (max 255)`
        );
    }

    const messages: Uint8Array[] = [];

    for (let idx = 0; idx < chunkCount; idx += 1) {
        const start = idx * maxPayload;
        const end = Math.min(start + maxPayload, totalLen);
        const slice = frame.payload.subarray(start, end);

        messages.push(
            encodeDhwcChunk(
                {
                    chunkCount,
                    chunkIdx: idx,
                    codec: frame.codec,
                    flags: frame.flags,
                    frameId: frame.frameId,
                    hostDrawMs: frame.hostDrawMs
                },
                slice
            )
        );
    }

    return Object.freeze(messages);
}

interface PendingFrameEntry {
    readonly chunkCount: number;
    readonly chunks: (Uint8Array | undefined)[];
    readonly codec: number;
    readonly firstSeenMs: number;
    readonly flags: number;
    readonly frameId: number;
    readonly hostDrawMs: number;
    receivedChunks: number;
    totalBytes: number;
}

const EMPTY_DROPS: readonly DhwcDroppedFrame[] = Object.freeze([]);
const EMPTY_PERCENTILES: PercentileSummary = Object.freeze({
    count: 0,
    max: null,
    mean: null,
    min: null,
    p50: null,
    p95: null
});

/**
 * Create a bounded timed reassembler for single-chunk and multi-chunk DHWC frames.
 * Uses numeric frame keys and fixed chunk arrays to avoid per-chunk string and
 * Map allocations on the 60 fps hot path.
 * @param maxPending - Maximum incomplete frames retained simultaneously.
 * @param maxAgeMs - Maximum milliseconds an incomplete frame stays pending before timeout.
 * @returns Frozen DhwcFrameReassembler.
 */
export function createFrameReassembler(
    maxPending = 32,
    maxAgeMs = 80
): DhwcFrameReassembler {
    const limit = Math.max(1, Math.floor(maxPending));
    const ageLimitMs = Math.max(0, maxAgeMs);
    const drops: DhwcDroppedFrame[] = [];
    const pending = new Map<number, PendingFrameEntry>();
    let incompleteDropped = 0;

    const pruneExpired = (nowMs: number): number => {
        if (
            pending.size === 0 ||
            ageLimitMs <= 0 ||
            !Number.isFinite(nowMs) ||
            nowMs <= 0
        ) {
            return 0;
        }

        let expired = 0;

        for (const [entryKey, entry] of pending) {
            if (
                entry.firstSeenMs > 0 &&
                nowMs - entry.firstSeenMs >= ageLimitMs
            ) {
                pending.delete(entryKey);
                incompleteDropped += 1;
                drops.push(
                    Object.freeze({
                        frameId: entry.frameId,
                        reason: 'reassembly-timeout'
                    })
                );
                expired += 1;
            }
        }

        return expired;
    };
    const purgeOlderPending = (keyFrameId: number): void => {
        if (pending.size === 0) {
            return;
        }

        for (const [entryKey, entry] of pending) {
            if (entry.frameId < keyFrameId) {
                pending.delete(entryKey);
                incompleteDropped += 1;
            }
        }
    };
    const evictOldest = (): void => {
        while (pending.size > limit) {
            const oldestKey = expectDefined(
                pending.keys().next().value,
                'oldest frame key'
            );
            const oldest = expectDefined(
                pending.get(oldestKey),
                'oldest frame entry'
            );

            pending.delete(oldestKey);
            incompleteDropped += 1;
            drops.push(
                Object.freeze({
                    frameId: oldest.frameId,
                    reason: 'incomplete-frame'
                })
            );
        }
    };

    return Object.freeze({
        drainDrops: (): readonly DhwcDroppedFrame[] =>
            drops.length === 0 ? EMPTY_DROPS : Object.freeze(drops.splice(0)),
        droppedIncomplete: (): number => incompleteDropped,
        pruneExpired,
        push: (message: DhwcChunkMessage, nowMs = 0): DhwcFrame | null => {
            if (message.chunkCount === 1) {
                if ((message.flags & DHWC_FLAG.KEY) !== 0) {
                    purgeOlderPending(message.frameId);
                }

                pruneExpired(nowMs);

                return Object.freeze({
                    codec: message.codec,
                    flags: message.flags,
                    frameId: message.frameId,
                    hostDrawMs: message.hostDrawMs,
                    payload: copyBytes(message.payload)
                });
            }

            pruneExpired(nowMs);

            const key = message.frameId * 256 + (message.flags & 0xff);
            let entry = pending.get(key);

            if (entry === undefined) {
                entry = {
                    chunkCount: message.chunkCount,
                    chunks: new Array<Uint8Array | undefined>(
                        message.chunkCount
                    ),
                    codec: message.codec,
                    firstSeenMs: nowMs,
                    flags: message.flags,
                    frameId: message.frameId,
                    hostDrawMs: message.hostDrawMs,
                    receivedChunks: 0,
                    totalBytes: 0
                };
                pending.set(key, entry);
                evictOldest();
            }

            if (entry.chunkCount !== message.chunkCount) {
                return null;
            }

            if (entry.chunks[message.chunkIdx] === undefined) {
                const copy = copyBytes(message.payload);

                entry.chunks[message.chunkIdx] = copy;
                entry.receivedChunks += 1;
                entry.totalBytes += copy.byteLength;
            }

            if (entry.receivedChunks < entry.chunkCount) {
                return null;
            }

            pending.delete(key);

            if ((entry.flags & DHWC_FLAG.KEY) !== 0) {
                purgeOlderPending(entry.frameId);
            }

            const merged = new Uint8Array(entry.totalBytes);
            let offset = 0;

            for (let idx = 0; idx < entry.chunkCount; idx += 1) {
                const chunk = expectDefined(entry.chunks[idx], `chunk ${idx}`);

                merged.set(chunk, offset);
                offset += chunk.byteLength;
            }

            return Object.freeze({
                codec: entry.codec,
                flags: entry.flags,
                frameId: entry.frameId,
                hostDrawMs: entry.hostDrawMs,
                payload: merged
            });
        },
        reset: (): void => {
            pending.clear();
            drops.length = 0;
            incompleteDropped = 0;
        }
    });
}

/**
 * Create a rate limiter gating receiver-to-sender STREAM_KEYFRAME requests to
 * at most one emission per minIntervalMs window.
 * @param minIntervalMs - Minimum milliseconds between permitted emissions (default 250).
 * @returns Frozen KeyframeRequestGate.
 */
export function createKeyframeRequestGate(
    minIntervalMs = 250
): KeyframeRequestGate {
    const intervalMs = Math.max(0, minIntervalMs);
    let lastSentAtMs: number | null = null;
    let sentCount = 0;

    return Object.freeze({
        count: (): number => sentCount,
        reset: (): void => {
            lastSentAtMs = null;
            sentCount = 0;
        },
        tryAcquire: (nowMs: number): boolean => {
            if (!Number.isFinite(nowMs)) {
                return false;
            }

            if (lastSentAtMs !== null && nowMs - lastSentAtMs < intervalMs) {
                return false;
            }

            lastSentAtMs = nowMs;
            sentCount += 1;

            return true;
        }
    });
}

/**
 * Encode one 32-byte DHPP clock PING or PONG packet.
 * @param packet - Clock packet fields.
 * @returns 32-byte encoded Uint8Array.
 */
export function encodeClockPacket(
    packet: DhppClockPacket
): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(DHPP_PACKET_BYTES);
    const view = new DataView(out.buffer, out.byteOffset, DHPP_PACKET_BYTES);

    view.setUint8(0, DHPP_MAGIC_0);
    view.setUint8(1, DHPP_MAGIC_1);
    view.setUint8(2, DHPP_MAGIC_2);
    view.setUint8(3, DHPP_MAGIC_3);
    view.setUint8(4, packet.kind & 0xff);
    view.setUint32(8, packet.seq >>> 0, true);
    view.setFloat64(16, packet.clientT0Ms, true);
    view.setFloat64(24, packet.hostNowMs, true);

    return out;
}

/**
 * Decode one 32-byte DHPP clock PING or PONG packet.
 * @param input - Raw ArrayBuffer or Uint8Array.
 * @returns Frozen clock packet, or null when malformed or truncated.
 */
export function decodeClockPacket(
    input: ArrayBuffer | Uint8Array
): DhppClockPacket | null {
    const bytes = asByteView(input);

    if (bytes.byteLength < DHPP_PACKET_BYTES) {
        return null;
    }

    const view = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        DHPP_PACKET_BYTES
    );

    if (
        view.getUint8(0) !== DHPP_MAGIC_0 ||
        view.getUint8(1) !== DHPP_MAGIC_1 ||
        view.getUint8(2) !== DHPP_MAGIC_2 ||
        view.getUint8(3) !== DHPP_MAGIC_3
    ) {
        return null;
    }

    const kindByte = view.getUint8(4);

    if (kindByte !== DHPP_KIND_PING && kindByte !== DHPP_KIND_PONG) {
        return null;
    }

    const seq = view.getUint32(8, true);
    const clientT0Ms = view.getFloat64(16, true);
    const hostNowMs = view.getFloat64(24, true);

    if (!Number.isFinite(clientT0Ms) || !Number.isFinite(hostNowMs)) {
        return null;
    }

    return Object.freeze({
        clientT0Ms,
        hostNowMs,
        kind: kindByte,
        seq
    });
}

/**
 * Round a finite number to 3 decimal places without string formatting,
 * normalising negative zero to 0.
 * @param value - Finite number.
 * @returns Number rounded to 3 decimals.
 */
function round3(value: number): number {
    const rounded = Math.round(value * 1000) / 1000;

    return rounded === 0 ? 0 : rounded;
}

/**
 * Summarize a pre-sorted, non-empty array or Float64Array of finite numbers.
 * @param sorted - Ascending sorted finite samples.
 * @param sum - Sum of all samples in sorted.
 * @returns Frozen PercentileSummary rounded to 3 decimal places.
 */
function summarizeSorted(
    sorted: Float64Array | readonly number[],
    sum: number
): PercentileSummary {
    const length = sorted.length;
    const pick = (quantile: number): number => {
        const index = Math.floor(quantile * (length - 1));

        return round3(expectDefined(sorted[index], 'percentile'));
    };

    return Object.freeze({
        count: length,
        max: round3(expectDefined(sorted[length - 1], 'max')),
        mean: round3(sum / length),
        min: round3(expectDefined(sorted[0], 'min')),
        p50: pick(0.5),
        p95: pick(0.95)
    });
}

/**
 * Compute count, min, p50, p95, max and mean over finite numeric samples.
 * @param values - Raw numeric sample sequence.
 * @returns Frozen PercentileSummary rounded to 3 decimal places.
 */
export function computePercentiles(
    values: readonly number[]
): PercentileSummary {
    const clean: number[] = [];
    let sum = 0;

    for (const value of values) {
        if (Number.isFinite(value)) {
            clean.push(value);
            sum += value;
        }
    }

    if (clean.length === 0) {
        return EMPTY_PERCENTILES;
    }

    clean.sort((left, right) => left - right);

    return summarizeSorted(clean, sum);
}

/**
 * Create a bounded circular window of finite numeric samples so long streaming
 * sessions keep constant memory while reporting rolling percentiles via native
 * Float64Array sorting.
 * @param capacity - Maximum samples retained (default 256).
 * @returns Frozen SampleWindow.
 */
export function createSampleWindow(capacity = 256): SampleWindow {
    const limit = Math.max(1, Math.floor(capacity));
    const buffer = new Float64Array(limit);
    let count = 0;
    let cursor = 0;

    return Object.freeze({
        percentiles: (): PercentileSummary => {
            if (count === 0) {
                return EMPTY_PERCENTILES;
            }

            const sorted = buffer.slice(0, count);
            let sum = 0;

            for (const value of sorted) {
                sum += value;
            }

            sorted.sort();

            return summarizeSorted(sorted, sum);
        },
        push: (value: number): void => {
            if (!Number.isFinite(value)) {
                return;
            }

            buffer[cursor] = value;
            cursor = (cursor + 1) % limit;

            if (count < limit) {
                count += 1;
            }
        },
        reset: (): void => {
            count = 0;
            cursor = 0;
        }
    });
}

/**
 * Create a best-of-N minimum-RTT clock offset tracker converting host
 * monotonic milliseconds into receiver monotonic milliseconds:
 * clientMs = hostMs + offsetMs. Caches the minimum-RTT sample in a ring buffer
 * so hostToClientMs is O(1) on every video and audio frame.
 * @param windowSize - Maximum recent RTT samples retained (default 16).
 * @returns Frozen ClockSyncTracker.
 */
export function createClockSync(windowSize = 16): ClockSyncTracker {
    const limit = Math.max(1, Math.floor(windowSize));
    const samples: ClockSample[] = [];
    let cachedBest: ClockSample | null = null;
    let cursor = 0;

    const recomputeBest = (): void => {
        const startIndex = samples.length < limit ? 0 : cursor;
        let best = expectDefined(samples[startIndex], 'clock sample');

        for (let offset = 1; offset < samples.length; offset += 1) {
            const candidate = expectDefined(
                samples[(startIndex + offset) % samples.length],
                'clock sample'
            );

            if (candidate.rttMs < best.rttMs) {
                best = candidate;
            }
        }

        cachedBest = best;
    };

    return Object.freeze({
        bestSample: (): ClockSample | null => cachedBest,
        hostToClientMs: (hostMs: number): number | null => {
            if (cachedBest === null || !Number.isFinite(hostMs)) {
                return null;
            }

            return hostMs + cachedBest.offsetMs;
        },
        recordSample: (
            clientT0Ms: number,
            hostNowMs: number,
            clientT1Ms: number
        ): ClockSample | null => {
            const rttMs = clientT1Ms - clientT0Ms;

            if (
                !Number.isFinite(clientT0Ms) ||
                !Number.isFinite(hostNowMs) ||
                !Number.isFinite(clientT1Ms) ||
                rttMs < 0
            ) {
                return null;
            }

            const clientMidMs = (clientT0Ms + clientT1Ms) * 0.5;
            const offsetMs = clientMidMs - hostNowMs;
            const sample: ClockSample = Object.freeze({
                clientT0Ms,
                clientT1Ms,
                hostNowMs,
                offsetMs,
                rttMs
            });

            if (samples.length < limit) {
                samples.push(sample);
            } else {
                samples[cursor] = sample;
            }

            cursor = (cursor + 1) % limit;
            recomputeBest();

            return sample;
        },
        reset: (): void => {
            samples.length = 0;
            cachedBest = null;
            cursor = 0;
        },
        summary: (): ClockSyncSummary => {
            const best = cachedBest;
            const rttStats = computePercentiles(
                samples.map((entry) => entry.rttMs)
            );

            return Object.freeze({
                offsetMs: best === null ? null : roundOrNull(best.offsetMs, 3),
                rttMinMs: best === null ? null : roundOrNull(best.rttMs, 3),
                rttP50Ms: rttStats.p50,
                rttP95Ms: rttStats.p95,
                samples: samples.length
            });
        }
    });
}

/**
 * Create a rolling frame-rate window recording frame timestamps over the most
 * recent windowMs milliseconds (default 1000 ms) so startup ramps or pauses
 * cannot permanently drag down reported FPS.
 * @param windowMs - Sliding window duration in milliseconds (default 1000).
 * @returns Frozen FpsWindow.
 */
export function createFpsWindow(windowMs = 1000): FpsWindow {
    const limitMs = Math.max(1, windowMs);
    const timestamps: number[] = [];
    let head = 0;

    const prune = (cutoffMs: number): void => {
        while (head < timestamps.length) {
            const oldest = expectDefined(
                timestamps[head],
                'oldest fps timestamp'
            );

            if (oldest >= cutoffMs) {
                break;
            }

            head += 1;
        }

        if (head > 0 && head * 2 >= timestamps.length) {
            timestamps.splice(0, head);
            head = 0;
        }
    };

    return Object.freeze({
        fps: (nowMs?: number): number | null => {
            if (nowMs !== undefined && Number.isFinite(nowMs)) {
                prune(nowMs - limitMs);
            }

            const count = timestamps.length - head;

            if (count < 2) {
                return null;
            }

            const first = expectDefined(
                timestamps[head],
                'first fps timestamp'
            );
            const last = expectDefined(
                timestamps[timestamps.length - 1],
                'last fps timestamp'
            );
            const spanSec = (last - first) / 1000;

            if (spanSec <= 0) {
                return null;
            }

            return roundOrNull((count - 1) / spanSec, 2);
        },
        push: (timestampMs: number): void => {
            if (!Number.isFinite(timestampMs)) {
                return;
            }

            timestamps.push(timestampMs);
            prune(timestampMs - limitMs);
        },
        reset: (): void => {
            timestamps.length = 0;
            head = 0;
        }
    });
}

/**
 * Create a monotonic microsecond timestamp anchor derived from host monotonic
 * millisecond timestamps, clamping strictly increasing and falling back to an
 * explicit step duration when hostMs is non-finite or negative.
 * @returns Frozen MonotonicTimestampAnchor.
 */
export function createMonotonicTimestampAnchor(): MonotonicTimestampAnchor {
    let anchorHostMs: number | null = null;
    let lastTimestampUs = -1;

    return Object.freeze({
        next: (hostMs: number, fallbackStepUs: number): number => {
            let timestampUs: number;

            if (Number.isFinite(hostMs) && hostMs >= 0) {
                anchorHostMs ??= hostMs;

                const derivedUs = Math.round((hostMs - anchorHostMs) * 1000);

                timestampUs = Math.max(lastTimestampUs + 1, derivedUs);
            } else {
                const stepUs = Math.max(1, Math.round(fallbackStepUs));

                timestampUs =
                    lastTimestampUs < 0 ? 0 : lastTimestampUs + stepUs;
            }

            lastTimestampUs = timestampUs;

            return timestampUs;
        },
        reset: (): void => {
            anchorHostMs = null;
            lastTimestampUs = -1;
        }
    });
}
