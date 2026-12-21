/**
 * Seeded deterministic pseudo-random generator for fuzz tests. The same seed
 * always yields the same sequence, so a failing case is reproduced by its
 * seed and iteration number.
 */
export interface Prng {
    readonly bool: (probability?: number) => boolean;
    readonly bytes: (maxLength: number) => Uint8Array<ArrayBuffer>;
    readonly float: () => number;
    readonly hostileNumber: () => number;
    readonly int: (min: number, max: number) => number;
    readonly jsonValue: (depth: number) => unknown;
    readonly pick: <T>(items: readonly T[]) => T;
    readonly seed: number;
    readonly string: (
        maxLength: number,
        alphabet?: readonly string[]
    ) => string;
}

const DEFAULT_ALPHABET_TEXT =
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-.:/?#&=%@[]{}"\'\\\u00e9\u{1f3ac}\u0000';

/** Code points the string generator draws from by default. */
const DEFAULT_ALPHABET: readonly string[] = Object.freeze(
    Array.from(DEFAULT_ALPHABET_TEXT)
);

/** Keys that historically enable prototype pollution when merged naively. */
export const POLLUTION_KEYS: readonly string[] = Object.freeze([
    '__proto__',
    'constructor',
    'prototype'
]);

const HOSTILE_NUMBERS: readonly number[] = Object.freeze([
    0,
    -0,
    1,
    -1,
    0.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_VALUE,
    Number.MIN_VALUE,
    Number.EPSILON,
    2 ** 31,
    2 ** 32,
    2 ** 53,
    -(2 ** 31),
    0xffff,
    0x10000,
    1e308,
    -1e308
]);

/**
 * Mulberry32: a tiny 32-bit seeded PRNG with a full 2^32 period.
 * @param seed - 32-bit seed.
 * @returns Function returning floats in [0, 1).
 */
export function mulberry32(seed: number): () => number {
    let state = seed >>> 0;

    return (): number => {
        state = (state + 0x6d2b79f5) >>> 0;

        let mixed = Math.imul(state ^ (state >>> 15), state | 1);

        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
}

/**
 * Create a seeded fuzz generator.
 * @param seed - 32-bit seed printed in failure messages.
 * @returns Frozen Prng.
 */
export function createPrng(seed: number): Prng {
    const next = mulberry32(seed);
    const int = (min: number, max: number): number =>
        min + Math.floor(next() * (max - min + 1));
    const pick = <T>(items: readonly T[]): T => {
        const wanted = int(0, items.length - 1);

        for (const [index, item] of items.entries()) {
            if (index === wanted) {
                return item;
            }
        }

        throw new RangeError('pick() needs a non-empty list');
    };
    const string = (
        maxLength: number,
        alphabet: readonly string[] = DEFAULT_ALPHABET
    ): string => {
        const length = int(0, maxLength);
        let out = '';

        for (let index = 0; index < length; index += 1) {
            out += pick(alphabet);
        }

        return out;
    };
    const hostileNumber = (): number =>
        next() < 0.6
            ? pick(HOSTILE_NUMBERS)
            : (next() - 0.5) * 10 ** int(0, 12);
    const jsonValue = (depth: number): unknown => {
        const kind = int(0, depth <= 0 ? 4 : 6);

        switch (kind) {
            case 0:
                return null;
            case 1:
                return next() < 0.5;
            case 2:
                return hostileNumber();
            case 3:
                return string(12);
            case 4:
                return undefined;
            case 5:
                return Array.from({ length: int(0, 4) }, () =>
                    jsonValue(depth - 1)
                );
            default:
                return Object.fromEntries(
                    Array.from({ length: int(0, 4) }, () => [
                        next() < 0.2 ? pick(POLLUTION_KEYS) : string(8),
                        jsonValue(depth - 1)
                    ])
                );
        }
    };

    return Object.freeze({
        bool: (probability = 0.5): boolean => next() < probability,
        bytes: (maxLength: number): Uint8Array<ArrayBuffer> =>
            Uint8Array.from({ length: int(0, maxLength) }, () => int(0, 255)),
        float: next,
        hostileNumber,
        int,
        jsonValue,
        pick,
        seed,
        string
    });
}

/**
 * Snapshot the own property names of Object.prototype so a suite can assert
 * that nothing it parsed polluted it.
 * @returns Sorted own property names.
 */
export function objectPrototypeKeys(): readonly string[] {
    return Object.getOwnPropertyNames(Object.prototype).sort();
}
