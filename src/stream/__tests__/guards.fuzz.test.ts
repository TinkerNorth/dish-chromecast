import { afterAll, describe, expect, test } from 'vitest';
import { createPrng, objectPrototypeKeys, type Prng } from '../../test/prng';
import {
    hasMethod,
    isAudioContextCtor,
    isAudioDecoderStatic,
    isAudioMstgCtor,
    isCanvas2dContext,
    isEncodedAudioChunkCtor,
    isEncodedVideoChunkCtor,
    isGpuLike,
    isMediaStreamCtor,
    isMstgCtor,
    isPeerConnectionCtor,
    isVideoDecoderStatic,
    isWebGl2Context,
    isWebGpuContext,
    readRenderAttachmentUsage,
    toBinaryBytes
} from '../guards';

const SEEDS: readonly number[] = [17, 99, 4096, 0xbadc0de];
const ITERATIONS = 300;
const PROTOTYPE_KEYS = objectPrototypeKeys();

const GUARDS: readonly (readonly [string, (value: unknown) => boolean])[] = [
    ['isAudioContextCtor', isAudioContextCtor],
    ['isAudioDecoderStatic', isAudioDecoderStatic],
    ['isAudioMstgCtor', isAudioMstgCtor],
    ['isCanvas2dContext', isCanvas2dContext],
    ['isEncodedAudioChunkCtor', isEncodedAudioChunkCtor],
    ['isEncodedVideoChunkCtor', isEncodedVideoChunkCtor],
    ['isGpuLike', isGpuLike],
    ['isMediaStreamCtor', isMediaStreamCtor],
    ['isMstgCtor', isMstgCtor],
    ['isPeerConnectionCtor', isPeerConnectionCtor],
    ['isVideoDecoderStatic', isVideoDecoderStatic],
    ['isWebGl2Context', isWebGl2Context],
    ['isWebGpuContext', isWebGpuContext]
];

const METHOD_NAMES: readonly string[] = [
    'configure',
    'drawImage',
    'getContext',
    'getPreferredCanvasFormat',
    'isConfigSupported',
    'requestAdapter',
    'texImage2D',
    '__proto__',
    'constructor'
];

/**
 * Build a value a hostile or quirky browser could hand a guard: primitives,
 * plain and null-prototype objects with method-shaped fields, functions with
 * static fields and binary views.
 * @param prng - Seeded generator.
 * @returns Candidate value.
 */
function quirkyValue(prng: Prng): unknown {
    const roll = prng.int(0, 5);

    if (roll === 0) {
        return prng.jsonValue(2);
    }

    if (roll === 1) {
        const fields = Object.fromEntries(
            Array.from({ length: prng.int(0, 5) }, () => [
                prng.pick(METHOD_NAMES),
                prng.pick<unknown>([(): number => 1, 0, 'x', null, {}])
            ])
        );

        return prng.bool(0.5)
            ? fields
            : Object.assign(Object.create(null), fields);
    }

    if (roll === 2) {
        /**
         * Function stand-in carrying random static fields.
         * @returns Nothing useful.
         */
        function candidate(): number {
            return 0;
        }

        return Object.assign(candidate, {
            isConfigSupported: prng.pick<unknown>([(): number => 1, 0])
        });
    }

    if (roll === 3) {
        const bytes = prng.bytes(32);

        return prng.pick<unknown>([
            bytes,
            bytes.buffer,
            new DataView(bytes.buffer),
            new Float64Array(2),
            bytes.subarray(prng.int(0, bytes.byteLength))
        ]);
    }

    return roll === 4 ? prng.string(10) : Symbol('quirky');
}

describe('stream guards seeded fuzzing', () => {
    afterAll(() => {
        expect(objectPrototypeKeys()).toEqual(PROTOTYPE_KEYS);
    });

    test.each(SEEDS)(
        'every feature-detection guard returns a boolean and never throws (seed %i)',
        (seed) => {
            const prng = createPrng(seed);

            for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
                const value = quirkyValue(prng);

                for (const [name, guard] of GUARDS) {
                    expect(
                        typeof guard(value),
                        `seed ${seed} iteration ${iteration} ${name}`
                    ).toBe('boolean');
                }

                expect(
                    typeof hasMethod(value, prng.pick(METHOD_NAMES)),
                    `seed ${seed} iteration ${iteration} hasMethod`
                ).toBe('boolean');
                expect(
                    Number.isFinite(readRenderAttachmentUsage(value)),
                    `seed ${seed} iteration ${iteration} usage`
                ).toBe(true);
            }
        }
    );

    test.each(SEEDS)(
        'toBinaryBytes returns an exact byte view for binary payloads and null otherwise (seed %i)',
        (seed) => {
            const prng = createPrng(seed);

            for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
                const label = `seed ${seed} iteration ${iteration}`;
                const value = quirkyValue(prng);
                const bytes = toBinaryBytes(value);

                if (value instanceof ArrayBuffer) {
                    expect(bytes?.byteLength, label).toBe(value.byteLength);
                } else if (ArrayBuffer.isView(value)) {
                    expect(bytes?.byteLength, label).toBe(value.byteLength);
                    expect(bytes?.byteOffset, label).toBe(value.byteOffset);
                    expect(bytes?.buffer, label).toBe(value.buffer);
                } else {
                    expect(bytes, label).toBeNull();
                }
            }
        }
    );
});
