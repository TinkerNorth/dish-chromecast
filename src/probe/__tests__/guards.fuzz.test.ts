import { afterAll, describe, expect, test } from 'vitest';
import { createPrng, objectPrototypeKeys, type Prng } from '../../test/prng';
import {
    hasMethod,
    isCanvas,
    isCanvas2d,
    isGlContext,
    isVideoElement
} from '../guards';

const SEEDS: readonly number[] = [23, 512, 77_777, 0xabcdef];
const ITERATIONS = 300;
const PROTOTYPE_KEYS = objectPrototypeKeys();

const GUARDS: readonly (readonly [string, (value: unknown) => boolean])[] = [
    ['isCanvas', isCanvas],
    ['isCanvas2d', isCanvas2d],
    ['isGlContext', isGlContext],
    ['isVideoElement', isVideoElement]
];

const METHOD_NAMES: readonly string[] = [
    'canPlayType',
    'drawImage',
    'getContext',
    'getExtension',
    'getImageData',
    'getParameter',
    'getSupportedExtensions',
    '__proto__',
    'constructor'
];

/**
 * Build a value a quirky DOM could return: primitives, objects with random
 * method-shaped and value fields, null-prototype objects and functions.
 * @param prng - Seeded generator.
 * @returns Candidate value.
 */
function quirkyElement(prng: Prng): unknown {
    if (prng.bool(0.3)) {
        return prng.jsonValue(2);
    }

    const fields = Object.fromEntries(
        Array.from({ length: prng.int(0, 6) }, () => [
            prng.pick(METHOD_NAMES),
            prng.pick<unknown>([
                (): null => null,
                (): string => 'probably',
                0,
                'x',
                null
            ])
        ])
    );

    return prng.bool(0.5) ? fields : Object.assign(Object.create(null), fields);
}

describe('probe guards seeded fuzzing', () => {
    afterAll(() => {
        expect(objectPrototypeKeys()).toEqual(PROTOTYPE_KEYS);
    });

    test.each(SEEDS)(
        'every DOM guard returns a boolean and never throws (seed %i)',
        (seed) => {
            const prng = createPrng(seed);

            for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
                const value = quirkyElement(prng);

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
            }
        }
    );
});
