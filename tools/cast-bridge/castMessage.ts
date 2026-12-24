/** What a CastMessage carries: JSON text, or bytes for device authentication. */
export type CastPayload =
    | { readonly bytes: Uint8Array; readonly kind: 'binary' }
    | { readonly kind: 'string'; readonly text: string };

/** One CASTV2 message between two endpoints that share a TLS connection. */
export interface CastMessage {
    readonly destinationId: string;
    readonly namespace: string;
    readonly payload: CastPayload;
    readonly sourceId: string;
}

/** Field numbers of the CastMessage protobuf (cast_channel.proto). */
const FIELD = Object.freeze({
    DESTINATION_ID: 3,
    NAMESPACE: 4,
    PAYLOAD_BINARY: 7,
    PAYLOAD_TYPE: 5,
    PAYLOAD_UTF8: 6,
    PROTOCOL_VERSION: 1,
    SOURCE_ID: 2
});

const MAX_PROTOCOL_VERSION = 3;
const PAYLOAD_TYPE_BINARY = 1;
const PAYLOAD_TYPE_STRING = 0;

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_BYTES = 2;
const WIRE_FIXED32 = 5;

const MAX_VARINT_BYTES = 10;

/**
 * A DeviceAuthMessage whose error field holds an AuthError of type
 * INTERNAL_ERROR: what a device without credentials answers to a challenge.
 */
export const DEVICE_AUTH_ERROR: Uint8Array = Uint8Array.of(
    0x1a,
    0x02,
    0x08,
    0x00
);

interface WireFields {
    readonly byteFields: ReadonlyMap<number, Uint8Array>;
    readonly varints: ReadonlyMap<number, number>;
}

interface Varint {
    readonly next: number;
    readonly value: number;
}

/**
 * Encode an unsigned integer as a protobuf varint.
 * @param value - Non-negative integer.
 * @returns Varint bytes.
 */
function encodeVarint(value: number): readonly number[] {
    const bytes: number[] = [];
    let rest = value;

    while (rest > 0x7f) {
        bytes.push((rest % 0x80) + 0x80);
        rest = Math.floor(rest / 0x80);
    }

    return [...bytes, rest];
}

/**
 * Encode one integer field.
 * @param field - Field number.
 * @param value - Field value.
 * @returns Field bytes.
 */
function varintField(field: number, value: number): Uint8Array {
    return Uint8Array.from([
        ...encodeVarint(field * 8 + WIRE_VARINT),
        ...encodeVarint(value)
    ]);
}

/**
 * Encode one length-delimited field.
 * @param field - Field number.
 * @param value - Text (sent as UTF-8) or bytes.
 * @returns Field bytes.
 */
function bytesField(field: number, value: Uint8Array | string): Uint8Array {
    const bytes = Buffer.from(value);

    return Buffer.concat([
        Uint8Array.from([
            ...encodeVarint(field * 8 + WIRE_BYTES),
            ...encodeVarint(bytes.byteLength)
        ]),
        bytes
    ]);
}

/**
 * Encode a CastMessage as protobuf, with protocol version CASTV2_1_0.
 * @param message - Message to encode.
 * @returns Protobuf bytes, without the length prefix.
 */
export function encodeCastMessage(message: CastMessage): Uint8Array {
    const { destinationId, namespace, payload, sourceId } = message;

    return Buffer.concat([
        varintField(FIELD.PROTOCOL_VERSION, 0),
        bytesField(FIELD.SOURCE_ID, sourceId),
        bytesField(FIELD.DESTINATION_ID, destinationId),
        bytesField(FIELD.NAMESPACE, namespace),
        ...(payload.kind === 'string'
            ? [
                  varintField(FIELD.PAYLOAD_TYPE, PAYLOAD_TYPE_STRING),
                  bytesField(FIELD.PAYLOAD_UTF8, payload.text)
              ]
            : [
                  varintField(FIELD.PAYLOAD_TYPE, PAYLOAD_TYPE_BINARY),
                  bytesField(FIELD.PAYLOAD_BINARY, payload.bytes)
              ])
    ]);
}

/**
 * Read a varint.
 * @param bytes - Protobuf bytes.
 * @param start - Offset of the varint.
 * @returns The value and the offset after it, or null when it does not end.
 */
function readVarint(bytes: Uint8Array, start: number): Varint | null {
    let scale = 1;
    let value = 0;

    for (const [index, byte] of bytes
        .subarray(start, start + MAX_VARINT_BYTES)
        .entries()) {
        value += (byte % 0x80) * scale;
        scale *= 0x80;

        if (byte < 0x80) {
            return { next: start + index + 1, value };
        }
    }

    return null;
}

/**
 * Find where a field that is not a varint ends.
 * @param bytes - Protobuf bytes.
 * @param start - Offset after the field's tag.
 * @param wireType - Wire type of the field.
 * @returns Offsets of its content, or null when it is malformed.
 */
function readSpan(
    bytes: Uint8Array,
    start: number,
    wireType: number
): { readonly from: number; readonly to: number } | null {
    if (wireType === WIRE_FIXED64 || wireType === WIRE_FIXED32) {
        return { from: start, to: start + (wireType === WIRE_FIXED64 ? 8 : 4) };
    }

    const length = wireType === WIRE_BYTES ? readVarint(bytes, start) : null;

    return length === null
        ? null
        : { from: length.next, to: length.next + length.value };
}

/**
 * Split protobuf bytes into their fields. As protobuf asks, the last value of
 * a repeated field wins and fields nobody asked for are carried along.
 * @param bytes - Protobuf bytes.
 * @returns The fields, or null when the bytes are not a protobuf message.
 */
function readFields(bytes: Uint8Array): WireFields | null {
    const byteFields = new Map<number, Uint8Array>();
    const varints = new Map<number, number>();
    let offset = 0;

    while (offset < bytes.byteLength) {
        const tag = readVarint(bytes, offset);

        if (tag === null || tag.value < 8) {
            return null;
        }

        const field = Math.floor(tag.value / 8);
        const wireType = tag.value % 8;

        if (wireType === WIRE_VARINT) {
            const varint = readVarint(bytes, tag.next);

            if (varint === null) {
                return null;
            }

            varints.set(field, varint.value);
            offset = varint.next;
        } else {
            const span = readSpan(bytes, tag.next, wireType);

            if (span === null || span.to > bytes.byteLength) {
                return null;
            }

            byteFields.set(field, bytes.subarray(span.from, span.to));
            offset = span.to;
        }
    }

    return { byteFields, varints };
}

/**
 * Decode UTF-8 text strictly.
 * @param bytes - Bytes, or undefined for an absent field.
 * @returns The text, or null when it is absent or not UTF-8.
 */
function readText(bytes: Uint8Array | undefined): string | null {
    if (bytes === undefined) {
        return null;
    }

    try {
        return new TextDecoder('utf-8', {
            fatal: true,
            ignoreBOM: true
        }).decode(bytes);
    } catch {
        return null;
    }
}

/**
 * Read the payload the payload type announces.
 * @param fields - Message fields.
 * @returns The payload, or null when it is missing or malformed.
 */
function readPayload(fields: WireFields): CastPayload | null {
    const payloadType = fields.varints.get(FIELD.PAYLOAD_TYPE);

    if (payloadType === PAYLOAD_TYPE_STRING) {
        const text = readText(fields.byteFields.get(FIELD.PAYLOAD_UTF8));

        return text === null ? null : { kind: 'string', text };
    }

    const bytes = fields.byteFields.get(FIELD.PAYLOAD_BINARY);

    return payloadType === PAYLOAD_TYPE_BINARY && bytes !== undefined
        ? { bytes: Uint8Array.from(bytes), kind: 'binary' }
        : null;
}

/**
 * Decode a CastMessage from protobuf.
 * @param bytes - Protobuf bytes, without the length prefix.
 * @returns The message, or null when a required field is missing or malformed.
 */
export function decodeCastMessage(bytes: Uint8Array): CastMessage | null {
    const fields = readFields(bytes);

    if (fields === null) {
        return null;
    }

    const version = fields.varints.get(FIELD.PROTOCOL_VERSION);
    const sourceId = readText(fields.byteFields.get(FIELD.SOURCE_ID));
    const destinationId = readText(fields.byteFields.get(FIELD.DESTINATION_ID));
    const namespace = readText(fields.byteFields.get(FIELD.NAMESPACE));
    const payload = readPayload(fields);

    if (
        version === undefined ||
        version > MAX_PROTOCOL_VERSION ||
        sourceId === null ||
        destinationId === null ||
        namespace === null ||
        payload === null
    ) {
        return null;
    }

    return { destinationId, namespace, payload, sourceId };
}
