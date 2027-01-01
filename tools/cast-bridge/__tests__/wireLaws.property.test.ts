import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
    decodeCastMessage,
    encodeCastMessage,
    type CastMessage
} from '../castMessage.ts';
import {
    DNS_TYPE,
    encodeName,
    MAX_LABEL_BYTES,
    parseDnsQuery,
    sameName
} from '../dns.ts';
import {
    createFrameReader,
    encodeFrame,
    MAX_FRAME_BODY_BYTES
} from '../frames.ts';
import { bytesField, readFields, varintField } from '../protobuf.ts';
import { queryPacket } from './dns.helpers.ts';

const SEED = 0x4449_5348;
const NUM_RUNS = Number(process.env['FAST_CHECK_RUNS'] ?? 200);
const FC_OPTS: fc.Parameters<unknown> = {
    endOnFailure: true,
    numRuns: Number.isFinite(NUM_RUNS) && NUM_RUNS > 0 ? NUM_RUNS : 200,
    seed: SEED
};

/**
 * Encode an arbitrary non-negative BigInt as an unsigned protobuf varint.
 * @param value - Non-negative integer to encode.
 * @returns Varint wire bytes.
 */
function encodeBigVarint(value: bigint): Uint8Array {
    const bytes: number[] = [];
    let rest = value;

    while (rest > 0x7fn) {
        bytes.push(Number(rest & 0x7fn) | 0x80);
        rest >>= 7n;
    }

    bytes.push(Number(rest));

    return Uint8Array.from(bytes);
}

/**
 * Build a fast-check arbitrary producing valid DNS labels of 1..63 UTF-8 bytes.
 * @returns Arbitrary valid DNS label string.
 */
function dnsLabelArb(): fc.Arbitrary<string> {
    return fc.string({ maxLength: 32, minLength: 1 }).filter((label) => {
        const bytes = Buffer.byteLength(label, 'utf8');

        return bytes >= 1 && bytes <= MAX_LABEL_BYTES;
    });
}

describe('cast-bridge wire codecs property laws', () => {
    test('protobuf varintField and readFields roundtrip all safe unsigned integers and field numbers', async () => {
        const boundaryValues = fc.constantFrom(
            0,
            1,
            127,
            128,
            16_383,
            16_384,
            0x7fff_ffff,
            0xffff_ffff,
            0x1_0000_0000,
            Number.MAX_SAFE_INTEGER - 1,
            Number.MAX_SAFE_INTEGER
        );
        const valueArb = fc.oneof(
            boundaryValues,
            fc.integer({ max: Number.MAX_SAFE_INTEGER, min: 0 })
        );
        const fieldArb = fc.integer({ max: 1_000_000, min: 1 });

        await fc.assert(
            fc.property(fieldArb, valueArb, (field, value) => {
                const decoded = readFields(varintField(field, value));

                expect(decoded).not.toBeNull();
                expect(decoded?.varints.get(field)).toBe(value);
                expect(decoded?.byteFields.size).toBe(0);
            }),
            FC_OPTS
        );
    });

    test('protobuf readFields rejects every varint above Number.MAX_SAFE_INTEGER', async () => {
        const overflowArb = fc.oneof(
            fc.constant(BigInt(Number.MAX_SAFE_INTEGER) + 1n),
            fc.constant((1n << 64n) - 1n),
            fc.bigInt({
                max: (1n << 64n) - 1n,
                min: BigInt(Number.MAX_SAFE_INTEGER) + 1n
            })
        );

        await fc.assert(
            fc.property(overflowArb, (overflow) => {
                const wire = Buffer.concat([
                    Uint8Array.of(0x08),
                    encodeBigVarint(overflow)
                ]);

                expect(readFields(wire)).toBeNull();
            }),
            FC_OPTS
        );
    });

    test('protobuf bytesField and readFields roundtrip arbitrary binary and UTF-8 payloads', async () => {
        await fc.assert(
            fc.property(
                fc.integer({ max: 50_000, min: 1 }),
                fc.uint8Array({ maxLength: 512, minLength: 0 }),
                fc.string({ maxLength: 256 }),
                (field, raw, text) => {
                    const decodedRaw = readFields(bytesField(field, raw));

                    expect(
                        Uint8Array.from(decodedRaw?.byteFields.get(field) ?? [])
                    ).toEqual(raw);

                    const decodedText = readFields(bytesField(field, text));

                    expect(
                        Buffer.from(
                            decodedText?.byteFields.get(field) ??
                                new Uint8Array()
                        ).toString('utf8')
                    ).toBe(text);
                }
            ),
            FC_OPTS
        );
    });

    test('createFrameReader reassembles frames byte-identically under arbitrary stream chunking', async () => {
        const bodiesArb = fc.array(
            fc.uint8Array({ maxLength: 512, minLength: 1 }),
            { maxLength: 12, minLength: 1 }
        );
        const cutsArb = fc.array(fc.integer({ max: 2048, min: 0 }), {
            maxLength: 40,
            minLength: 0
        });

        await fc.assert(
            fc.property(bodiesArb, cutsArb, (bodies, rawCuts) => {
                const encoded = bodies.map((body) => encodeFrame(body));

                expect(encoded.every((frame) => frame !== null)).toBe(true);

                const stream = Buffer.concat(
                    encoded.filter(
                        (frame): frame is Uint8Array => frame !== null
                    )
                );
                const points = [
                    0,
                    ...rawCuts
                        .map((cut) => cut % (stream.byteLength + 1))
                        .sort((a, b) => a - b),
                    stream.byteLength
                ];
                const reader = createFrameReader();
                const received: Uint8Array[] = [];

                for (let idx = 0; idx < points.length - 1; idx += 1) {
                    const from = points[idx] ?? 0;
                    const to = points[idx + 1] ?? from;
                    const batch = reader.push(stream.subarray(from, to));

                    expect(batch.broken).toBe(false);
                    received.push(...batch.frames);
                }

                expect(received).toEqual(bodies);
            }),
            FC_OPTS
        );
    });

    test('createFrameReader marks invalid lengths broken permanently across subsequent valid frames', async () => {
        const badLengthArb = fc.oneof(
            fc.constant(0),
            fc.constant(MAX_FRAME_BODY_BYTES + 1),
            fc.integer({ max: 0xffff_ffff, min: MAX_FRAME_BODY_BYTES + 1 })
        );

        await fc.assert(
            fc.property(
                badLengthArb,
                fc.uint8Array({ maxLength: 64, minLength: 1 }),
                (badLength, followBody) => {
                    const reader = createFrameReader();
                    const header = Buffer.alloc(4);

                    header.writeUInt32BE(badLength);

                    const first = reader.push(header);

                    expect(first).toEqual({ broken: true, frames: [] });

                    const valid = encodeFrame(followBody) ?? new Uint8Array();
                    const second = reader.push(valid);

                    expect(second).toEqual({ broken: true, frames: [] });
                }
            ),
            FC_OPTS
        );
    });

    test('encodeCastMessage and decodeCastMessage roundtrip arbitrary string and binary messages', async () => {
        const messageArb: fc.Arbitrary<CastMessage> = fc.record({
            destinationId: fc.string({ maxLength: 48 }),
            namespace: fc.string({ maxLength: 64 }),
            payload: fc.oneof(
                fc.record({
                    kind: fc.constant('string' as const),
                    text: fc.string({ maxLength: 256 })
                }),
                fc.record({
                    bytes: fc.uint8Array({ maxLength: 256 }),
                    kind: fc.constant('binary' as const)
                })
            ),
            sourceId: fc.string({ maxLength: 48 })
        });

        await fc.assert(
            fc.property(messageArb, (message) => {
                expect(decodeCastMessage(encodeCastMessage(message))).toEqual(
                    message
                );
            }),
            FC_OPTS
        );
    });

    test('DNS query encode/decode roundtrips valid names and sameName is an ASCII case-insensitive equivalence relation', async () => {
        const nameArb = fc
            .array(dnsLabelArb(), { maxLength: 4, minLength: 1 })
            .filter((labels) => encodeName(labels).byteLength <= 255);

        await fc.assert(
            fc.property(
                nameArb,
                fc.integer({ max: 0xffff, min: 0 }),
                fc.boolean(),
                (name, id, unicast) => {
                    const packet = queryPacket(name, DNS_TYPE.PTR, {
                        id,
                        unicast
                    });
                    const parsed = parseDnsQuery(packet);

                    expect(parsed).toEqual({
                        id,
                        questions: [{ name, type: DNS_TYPE.PTR, unicast }]
                    });
                    expect(sameName(name, name)).toBe(true);
                    expect(
                        sameName(
                            name,
                            name.map((label) => label.toUpperCase())
                        )
                    ).toBe(true);
                }
            ),
            FC_OPTS
        );
    });
});
