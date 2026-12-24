import { describe, expect, it } from 'vitest';
import { createPrng, type Prng } from '../../../src/test/prng.ts';
import {
    decodeCastMessage,
    encodeCastMessage,
    type CastMessage
} from '../castMessage.ts';
import { DNS_TYPE, encodeName, parseDnsQuery } from '../dns.ts';
import { createFrameReader, encodeFrame } from '../frames.ts';
import { createSocketReader } from '../webSocketFrames.ts';
import { queryPacket } from './dns.helpers.ts';
import { clientFrame } from './webSocket.helpers.ts';

const SEED = 0x63_61_73_74;
const ITERATIONS = 3000;

/**
 * Build a random message.
 * @param prng - Seeded generator.
 * @returns The message.
 */
function randomMessage(prng: Prng): CastMessage {
    return {
        destinationId: prng.string(20),
        namespace: prng.string(40),
        payload: prng.bool()
            ? { kind: 'string', text: prng.string(300) }
            : { bytes: prng.bytes(300), kind: 'binary' },
        sourceId: prng.string(20)
    };
}

/**
 * Change, cut or extend some bytes.
 * @param prng - Seeded generator.
 * @param bytes - Bytes to damage.
 * @returns Damaged copy.
 */
function damage(prng: Prng, bytes: Uint8Array): Uint8Array {
    const copy = Uint8Array.from(bytes);

    for (let count = prng.int(1, 4); count > 0; count -= 1) {
        copy[prng.int(0, Math.max(0, copy.byteLength - 1))] = prng.int(0, 255);
    }

    return Buffer.concat([
        copy.subarray(0, prng.int(0, copy.byteLength)),
        prng.bytes(prng.bool(0.3) ? 8 : 0)
    ]);
}

/**
 * Cut a byte stream into random pieces.
 * @param prng - Seeded generator.
 * @param bytes - Stream.
 * @returns Pieces, in order.
 */
function slices(prng: Prng, bytes: Uint8Array): readonly Uint8Array[] {
    const pieces: Uint8Array[] = [];
    let offset = 0;

    while (offset < bytes.byteLength) {
        const end = offset + prng.int(1, 40);

        pieces.push(bytes.subarray(offset, end));
        offset = end;
    }

    return pieces;
}

describe('bridge wire format fuzzing', () => {
    it('brings every CastMessage back unchanged', () => {
        const prng = createPrng(SEED);

        for (let index = 0; index < ITERATIONS; index += 1) {
            const message = randomMessage(prng);

            expect(
                decodeCastMessage(encodeCastMessage(message)),
                `seed ${prng.seed} iteration ${index}`
            ).toEqual(message);
        }
    });

    it('decodes damaged and random bytes to a whole message or to null, never throwing', () => {
        const prng = createPrng(SEED + 1);

        for (let index = 0; index < ITERATIONS; index += 1) {
            const bytes = prng.bool(0.7)
                ? damage(prng, encodeCastMessage(randomMessage(prng)))
                : prng.bytes(80);
            const message = decodeCastMessage(bytes);

            if (message !== null) {
                expect(
                    decodeCastMessage(encodeCastMessage(message)),
                    `seed ${prng.seed} iteration ${index}`
                ).toEqual(message);
            }
        }
    });

    it('finds the same frames however the stream is cut, and survives noise', () => {
        const prng = createPrng(SEED + 2);

        for (let index = 0; index < 500; index += 1) {
            const label = `seed ${prng.seed} iteration ${index}`;
            const bodies = Array.from({ length: prng.int(1, 6) }, () =>
                Uint8Array.of(1, ...prng.bytes(90))
            );
            const stream = Buffer.concat(
                bodies.map((body) => encodeFrame(body) ?? new Uint8Array())
            );
            const reader = createFrameReader();
            const noise = createFrameReader();

            expect(
                slices(prng, stream).flatMap(
                    (piece) => reader.push(piece).frames
                ),
                label
            ).toEqual(bodies);

            for (const piece of slices(prng, damage(prng, stream))) {
                for (const frame of noise.push(piece).frames) {
                    expect(frame.byteLength, label).toBeGreaterThan(0);
                }
            }
        }
    });

    it('reads the same WebSocket texts however the stream is cut, and survives noise', () => {
        const prng = createPrng(SEED + 3);
        const kinds = ['close', 'error', 'ping', 'text'];

        for (let index = 0; index < 500; index += 1) {
            const label = `seed ${prng.seed} iteration ${index}`;
            const texts = Array.from({ length: prng.int(1, 5) }, () =>
                prng.string(200)
            );
            const stream = Buffer.concat(
                texts.map((text) => clientFrame(0x1, text))
            );
            const reader = createSocketReader();
            const noise = createSocketReader();

            expect(
                slices(prng, stream).flatMap((piece) => reader.push(piece)),
                label
            ).toEqual(texts.map((text) => ({ text, type: 'text' })));

            for (const event of slices(prng, damage(prng, stream)).flatMap(
                (piece) => noise.push(piece)
            )) {
                expect(kinds, label).toContain(event.type);
            }
        }
    });

    it('parses damaged and random DNS packets to a query or to null, never throwing or hanging', () => {
        const prng = createPrng(SEED + 4);

        for (let index = 0; index < ITERATIONS; index += 1) {
            const name = Array.from(
                { length: prng.int(1, 4) },
                () => `x${prng.string(12)}`
            );
            const packet = queryPacket(name, DNS_TYPE.PTR);
            const label = `seed ${prng.seed} iteration ${index}`;

            expect(parseDnsQuery(packet)?.questions, label).toEqual([
                { name, type: DNS_TYPE.PTR, unicast: false }
            ]);
            expect(encodeName(name).byteLength, label).toBeGreaterThan(2);

            const query = parseDnsQuery(
                prng.bool(0.7) ? damage(prng, packet) : prng.bytes(60)
            );

            if (query !== null) {
                expect(Number.isInteger(query.id), label).toBe(true);
            }
        }
    });
});
