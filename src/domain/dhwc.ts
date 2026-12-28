import {
    asByteView,
    EMPTY_BYTES,
    hasHeaderMagic,
    readFloat64Le,
    readUint32Le,
    readUint8
} from './bytes';

export const DHWC_MAGIC_0 = 0x44;

export const DHWC_MAGIC_1 = 0x48;

export const DHWC_MAGIC_2 = 0x57;

export const DHWC_MAGIC_3 = 0x43;

export const DHWC_HEADER_BYTES = 24;

export const DHWC_MAX_MESSAGE_BYTES = 16_384;

export const DHWC_MAX_CHUNK_PAYLOAD =
    DHWC_MAX_MESSAGE_BYTES - DHWC_HEADER_BYTES;

export const HDR10_COLOR_SPACE = Object.freeze({
    fullRange: false,
    matrix: 'bt2020-ncl',
    primaries: 'bt2020',
    transfer: 'pq'
} as const);

export const DHWC_FLAG = Object.freeze({
    DESC: 0x02,
    HDR10: 0x04,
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

/**
 * Construct a frozen DHWC codec map entry.
 * @param id - Wire codec id.
 * @param name - Canonical codec name.
 * @param codec - Default WebCodecs codec string.
 * @param family - Codec family.
 * @param format - Bitstream format, or null when unframed.
 * @returns Map key-value tuple.
 */
function codecEntry(
    id: number,
    name: string,
    codec: string,
    family: DhwcCodecFamily,
    format: DhwcCodecFormat
): readonly [number, DhwcCodecSpec] {
    return [id, Object.freeze({ codec, family, format, id, name })];
}

const CODEC_TABLE: ReadonlyMap<number, DhwcCodecSpec> = new Map<
    number,
    DhwcCodecSpec
>([
    codecEntry(
        DHWC_CODEC_ID.H264_ANNEXB,
        'h264_annexb',
        'avc1.64002a',
        'avc',
        'annexb'
    ),
    codecEntry(
        DHWC_CODEC_ID.H264_AVCC,
        'h264_avcc',
        'avc1.64002a',
        'avc',
        'avc'
    ),
    codecEntry(DHWC_CODEC_ID.VP9, 'vp9', 'vp09.00.41.08', 'vp9', null),
    codecEntry(
        DHWC_CODEC_ID.HEVC_ANNEXB,
        'hevc_annexb',
        'hvc1.1.6.L120.90',
        'hevc',
        'annexb'
    ),
    codecEntry(
        DHWC_CODEC_ID.HEVC_AVCC,
        'hevc_avcc',
        'hvc1.1.6.L120.90',
        'hevc',
        'hevc'
    )
]);

const CODEC_FALLBACKS: Record<DhwcCodecFamily, readonly string[]> = {
    avc: ['avc1.640034', 'avc1.64002a'],
    hevc: ['hvc1.1.6.L153.B0', 'hvc1.1.6.L120.90'],
    vp9: ['vp09.00.51.08', 'vp09.00.41.08']
};

const HEVC_HDR10_FALLBACKS: readonly string[] = [
    'hvc1.2.4.L153.B0',
    'hvc1.2.4.L120.90'
];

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

export interface MutableDhwcChunkMessage {
    chunkCount: number;
    chunkIdx: number;
    codec: number;
    flags: number;
    frameId: number;
    hostDrawMs: number;
    payload: Uint8Array;
    payloadLen: number;
}

export interface DhwcFrame {
    readonly codec: number;
    readonly flags: number;
    readonly frameId: number;
    readonly hostDrawMs: number;
    readonly payload: Uint8Array;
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
 * Reverse the 32 bits of an unsigned integer for ISO/IEC 14496-15 Annex E.3
 * HEVC general_profile_compatibility_flags formatting.
 * @param value - 32-bit unsigned integer.
 * @returns Bit-reversed 32-bit unsigned integer.
 */
function reverseBits32(value: number): number {
    let reversed = 0;

    for (let bit = 0; bit < 32; bit += 1) {
        reversed = ((reversed << 1) | ((value >>> bit) & 1)) >>> 0;
    }

    return reversed;
}

/**
 * Format one byte as a two-digit lowercase hexadecimal string.
 * @param value - Byte value (0..255).
 * @returns Two-character hex string.
 */
function hexByte(value: number): string {
    return value.toString(16).padStart(2, '0');
}

/**
 * Parse an ISO/IEC 14496-15 hvcC configuration record into a WebCodecs hvc1
 * codec string carrying profile space, profile idc, bit-reversed compatibility
 * flags, tier (L or H), level idc and trimmed constraint indicator bytes.
 * @param description - hvcC record bytes (at least 13 bytes, version 1).
 * @returns Exact hvc1 codec string, or null when profile or level is invalid.
 */
function parseHvccCodec(description: Uint8Array): string | null {
    const level = readUint8(description, 12);
    const profileByte = readUint8(description, 1);
    const profileIdc = profileByte & 0x1f;
    const compatFlags =
        ((readUint8(description, 2) << 24) |
            (readUint8(description, 3) << 16) |
            (readUint8(description, 4) << 8) |
            readUint8(description, 5)) >>>
        0;

    if (level === 0 || (profileIdc === 0 && compatFlags === 0)) {
        return null;
    }

    const space = (profileByte >> 6) & 0x03;
    const profileSpace = space === 0 ? '' : String.fromCharCode(64 + space);
    const tier = (profileByte & 0x20) !== 0 ? 'H' : 'L';
    const compatHex = reverseBits32(compatFlags).toString(16).toUpperCase();
    let constraintEnd = 6;

    while (
        constraintEnd > 0 &&
        readUint8(description, 5 + constraintEnd) === 0
    ) {
        constraintEnd -= 1;
    }

    let constraints = '';

    for (let index = 0; index < constraintEnd; index += 1) {
        constraints += `.${hexByte(readUint8(description, 6 + index)).toUpperCase()}`;
    }

    return `hvc1.${profileSpace}${profileIdc}.${compatHex}.${tier}${level}${constraints}`;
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
    if (description?.[0] !== 1) {
        return null;
    }

    if (spec.family === 'avc' && description.byteLength >= 4) {
        return `avc1.${hexByte(readUint8(description, 1))}${hexByte(readUint8(description, 2))}${hexByte(readUint8(description, 3))}`;
    }

    if (spec.family === 'hevc' && description.byteLength >= 13) {
        return parseHvccCodec(description);
    }

    return null;
}

/**
 * Tell whether an ISO avcC or hvcC description explicitly signals an 8-bit SDR
 * profile (AVC profile_idc below High 10, or HEVC Main profile_idc 1).
 * @param codecId - Wire DHWC codec id.
 * @param description - Codec configuration record bytes.
 * @returns True when the record unambiguously identifies 8-bit SDR.
 */
export function isSdrDhwcDescription(
    codecId: number,
    description: Uint8Array
): boolean {
    const spec = lookupDhwcCodec(codecId);

    if (spec === null || description[0] !== 1) {
        return false;
    }

    if (spec.family === 'avc' && description.byteLength >= 4) {
        return readUint8(description, 1) < 0x6e;
    }

    if (spec.family === 'hevc' && description.byteLength >= 13) {
        return (readUint8(description, 1) & 0x1f) === 1;
    }

    return false;
}

/**
 * Derive ordered WebCodecs VideoDecoder codec candidates for an DHWC stream:
 * exact profile/level parsed from avcC/hvcC when available, optional 10-bit
 * HEVC Main 10 candidates when HDR10 is requested, followed by 4K60-capable
 * levels and then 1080p60 fallback levels.
 * @param spec - DHWC video codec specification.
 * @param description - Optional avcC or hvcC configuration record bytes.
 * @param hdr10 - Whether 10-bit HDR10 (PQ/BT.2020) was negotiated.
 * @returns Frozen deduplicated array of candidate codec strings.
 */
export function deriveDhwcCodecCandidates(
    spec: DhwcCodecSpec,
    description: Uint8Array | null = null,
    hdr10 = false
): readonly string[] {
    const exact = parseExactDhwcCodec(spec, description);

    return Object.freeze([
        ...new Set([
            ...(exact === null ? [] : [exact]),
            ...(hdr10 && spec.family === 'hevc' ? HEVC_HDR10_FALLBACKS : []),
            ...CODEC_FALLBACKS[spec.family]
        ])
    ]);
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

    out.set([
        DHWC_MAGIC_0,
        DHWC_MAGIC_1,
        DHWC_MAGIC_2,
        DHWC_MAGIC_3,
        header.codec,
        header.flags,
        header.chunkIdx,
        header.chunkCount
    ]);
    view.setUint32(8, header.frameId >>> 0, true);
    view.setUint32(12, payloadLen >>> 0, true);
    view.setFloat64(16, header.hostDrawMs, true);
    out.set(payload, DHWC_HEADER_BYTES);

    return out;
}

/**
 * Decode one 24-byte DHWC chunk message directly into a caller-owned record
 * to avoid per-chunk object allocation on the 60 fps hot path.
 * @param input - Raw ArrayBuffer or Uint8Array received from transport.
 * @param out - Mutable destination record populated on success.
 * @returns True when valid and written to out, false when malformed or truncated.
 */
export function decodeDhwcChunkInto(
    input: ArrayBuffer | Uint8Array,
    out: MutableDhwcChunkMessage
): boolean {
    const bytes = asByteView(input);

    if (
        !hasHeaderMagic(
            bytes,
            DHWC_HEADER_BYTES,
            DHWC_MAGIC_0,
            DHWC_MAGIC_1,
            DHWC_MAGIC_2,
            DHWC_MAGIC_3
        )
    ) {
        return false;
    }

    const codec = readUint8(bytes, 4);
    const flags = readUint8(bytes, 5);
    const chunkIdx = readUint8(bytes, 6);
    const chunkCount = readUint8(bytes, 7);
    const frameId = readUint32Le(bytes, 8);
    const payloadLen = readUint32Le(bytes, 12);
    const hostDrawMs = readFloat64Le(bytes, 16);

    if (
        chunkCount === 0 ||
        chunkIdx >= chunkCount ||
        DHWC_HEADER_BYTES + payloadLen > bytes.byteLength ||
        !Number.isFinite(hostDrawMs)
    ) {
        return false;
    }

    out.chunkCount = chunkCount;
    out.chunkIdx = chunkIdx;
    out.codec = codec;
    out.flags = flags;
    out.frameId = frameId;
    out.hostDrawMs = hostDrawMs;
    out.payload = bytes.subarray(
        DHWC_HEADER_BYTES,
        DHWC_HEADER_BYTES + payloadLen
    );
    out.payloadLen = payloadLen;

    return true;
}

/**
 * Decode one 24-byte DHWC chunk message from binary data without freezing on
 * the video hot path.
 * @param input - Raw ArrayBuffer or Uint8Array received from transport.
 * @returns Decoded chunk, or null when malformed or truncated.
 */
export function decodeDhwcChunk(
    input: ArrayBuffer | Uint8Array
): DhwcChunkMessage | null {
    const out: MutableDhwcChunkMessage = {
        chunkCount: 0,
        chunkIdx: 0,
        codec: 0,
        flags: 0,
        frameId: 0,
        hostDrawMs: 0,
        payload: EMPTY_BYTES,
        payloadLen: 0
    };

    return decodeDhwcChunkInto(input, out) ? out : null;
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
