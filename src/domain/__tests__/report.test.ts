import { describe, expect, test } from 'vitest';
import { toJsonValue } from '../jsonValue';
import {
    deepFreeze,
    describeError,
    expectDefined,
    isNotSupportedError,
    REPORT_SCHEMA,
    SECTION_NAMES
} from '../report';

describe('report constants', () => {
    test('pins REPORT_SCHEMA and frozen SECTION_NAMES in order', () => {
        expect(REPORT_SCHEMA).toBe(1);
        expect(SECTION_NAMES).toEqual([
            'identity',
            'screen',
            'frameRate',
            'webCodecs',
            'mediaSource',
            'decodingInfo',
            'webRtc',
            'webGl',
            'audio',
            'video',
            'apis'
        ]);
        expect(Object.isFrozen(SECTION_NAMES)).toBe(true);
    });
});

describe('deepFreeze', () => {
    test('freezes nested objects and arrays in place', () => {
        const item = { count: 1 };
        const graph = { list: [item], nested: { ok: true } };
        const frozen = deepFreeze(graph);

        expect(frozen).toBe(graph);
        expect(Object.isFrozen(frozen)).toBe(true);
        expect(Object.isFrozen(frozen.nested)).toBe(true);
        expect(Object.isFrozen(frozen.list)).toBe(true);
        expect(Object.isFrozen(item)).toBe(true);
    });

    test('handles primitives, null and cyclic references safely', () => {
        expect(deepFreeze(null)).toBeNull();
        expect(deepFreeze('text')).toBe('text');
        expect(deepFreeze(42)).toBe(42);

        const cyclic: { self?: unknown } = {};

        cyclic.self = cyclic;

        const frozen = deepFreeze(cyclic);

        expect(frozen).toBe(cyclic);
        expect(Object.isFrozen(frozen)).toBe(true);
    });

    test('skips ArrayBufferView instances without throwing TypeError', () => {
        const bytes = new Uint8Array([1, 2]);
        const frozenBytes = deepFreeze(bytes);

        expect(frozenBytes).toBe(bytes);

        const container = deepFreeze({ bytes: new Uint8Array([3, 4]) });

        expect(Object.isFrozen(container)).toBe(true);
        expect(container.bytes).toEqual(new Uint8Array([3, 4]));
    });

    test('still freezes mutable descendants reachable through a shallowly frozen parent', () => {
        const child = { count: 1 };
        const shallowParent = Object.freeze({ child });

        expect(Object.isFrozen(shallowParent)).toBe(true);
        expect(Object.isFrozen(child)).toBe(false);

        deepFreeze(shallowParent);

        expect(Object.isFrozen(child)).toBe(true);
    });
});

describe('describeError', () => {
    test('uses single-line Error message and falls back to name or Error', () => {
        expect(describeError(new Error('boom'))).toBe('boom');
        expect(describeError(new Error('a\nb\r\nc'))).toBe('a b c');
        expect(describeError(new DOMException('', 'AbortError'))).toBe(
            'AbortError'
        );
        expect(describeError(new Error(''))).toBe('Error');

        const unnamed = new Error('');

        unnamed.name = '   ';
        expect(describeError(unnamed)).toBe('Error');
    });

    test('handles primitives, blank text and unprintable objects safely', () => {
        expect(describeError('plain')).toBe('plain');
        expect(describeError('line1\nline2')).toBe('line1 line2');
        expect(describeError(42)).toBe('42');
        expect(describeError(false)).toBe('false');
        expect(describeError('')).toBe('unknown error');
        expect(describeError('  \n\r  ')).toBe('unknown error');
        expect(describeError(Object.create(null))).toBe('unknown error');
        expect(
            describeError({
                toString: (): never => {
                    throw new Error('cannot stringify');
                }
            })
        ).toBe('unknown error');

        const throwingError = new Error('ignored');

        Object.defineProperty(throwingError, 'message', {
            get(): never {
                throw new Error('message getter failed');
            }
        });
        expect(describeError(throwingError)).toBe('unknown error');
    });
});

describe('isNotSupportedError', () => {
    test('recognises an Error or DOMException named NotSupportedError and nothing else', () => {
        const unsupported = new Error('VideoDecoder is not supported');

        unsupported.name = 'NotSupportedError';

        expect(isNotSupportedError(unsupported)).toBe(true);
        expect(
            isNotSupportedError(new DOMException('codec', 'NotSupportedError'))
        ).toBe(true);
        expect(isNotSupportedError(new Error('NotSupportedError'))).toBe(false);
        expect(isNotSupportedError({ name: 'NotSupportedError' })).toBe(false);
        expect(isNotSupportedError('NotSupportedError')).toBe(false);
        expect(isNotSupportedError(null)).toBe(false);
    });
});

describe('toJsonValue', () => {
    test('keeps JSON primitives including falsy values', () => {
        expect(toJsonValue(null)).toBeNull();
        expect(toJsonValue(true)).toBe(true);
        expect(toJsonValue(false)).toBe(false);
        expect(toJsonValue(0)).toBe(0);
        expect(toJsonValue(1.5)).toBe(1.5);
        expect(toJsonValue('')).toBe('');
        expect(toJsonValue('text')).toBe('text');
    });

    test('turns non-finite numbers into strings', () => {
        expect(toJsonValue(Number.NaN)).toBe('NaN');
        expect(toJsonValue(Number.POSITIVE_INFINITY)).toBe('Infinity');
        expect(toJsonValue(Number.NEGATIVE_INFINITY)).toBe('-Infinity');
    });

    test('converts Date, invalid Date, Error, TypedArray and DataView', () => {
        expect(toJsonValue(new Date('2026-12-18T12:00:00.000Z'))).toBe(
            '2026-12-18T12:00:00.000Z'
        );
        expect(toJsonValue(new Date('not-a-date'))).toBe('Invalid Date');
        expect(toJsonValue(new Error('decoder\ngone'))).toBe('decoder gone');

        const typed = toJsonValue(new Int32Array([1, -2, 3]));

        expect(typed).toEqual([1, -2, 3]);
        expect(Object.isFrozen(typed)).toBe(true);

        const view = toJsonValue(new DataView(new ArrayBuffer(4)));

        expect(view).toEqual({});
        expect(Object.isFrozen(view)).toBe(true);
    });

    test('converts an object that only inherits from Date.prototype as a plain object instead of throwing', () => {
        const impostor: unknown = Object.create(Date.prototype, {
            value: { enumerable: true, value: 7 }
        });

        expect(() => toJsonValue(impostor)).not.toThrow();
        expect(toJsonValue(impostor)).toEqual({ value: 7 });
        expect(toJsonValue({ nested: [impostor] })).toEqual({
            nested: [{ value: 7 }]
        });
    });

    test('converts arrays and objects into frozen JSON and breaks cycles', () => {
        const array = toJsonValue([1, undefined, 'a']);

        expect(array).toEqual([1, null, 'a']);
        expect(Object.isFrozen(array)).toBe(true);

        const sparse = new Array<unknown>(3);

        sparse[0] = 1;
        sparse[2] = 'a';

        const normalizedSparse = toJsonValue(sparse);

        expect(normalizedSparse).toEqual([1, null, 'a']);
        expect(Object.isFrozen(normalizedSparse)).toBe(true);
        expect(Array.isArray(normalizedSparse) && 1 in normalizedSparse).toBe(
            true
        );

        const record = toJsonValue({ kept: { nested: 2 }, missing: undefined });

        expect(record).toEqual({ kept: { nested: 2 } });
        expect(Object.isFrozen(record)).toBe(true);

        const shared = { id: 1 };

        expect(toJsonValue({ first: shared, second: shared })).toEqual({
            first: { id: 1 },
            second: { id: 1 }
        });

        const cyclicObject: { label: string; self?: unknown } = {
            label: 'node'
        };

        cyclicObject.self = cyclicObject;
        expect(toJsonValue(cyclicObject)).toEqual({
            label: 'node',
            self: '[Circular]'
        });

        const cyclicArray: unknown[] = ['head'];

        cyclicArray.push(cyclicArray);
        expect(toJsonValue(cyclicArray)).toEqual(['head', '[Circular]']);
    });

    test('names the type of other values and stringifies bigints', () => {
        expect(toJsonValue(10n)).toBe('10');
        expect(toJsonValue(() => 1)).toBe('function');
        expect(toJsonValue(Symbol('s'))).toBe('symbol');
        expect(toJsonValue(undefined)).toBe('undefined');
    });
});

describe('expectDefined', () => {
    test('returns present values including falsy ones', () => {
        expect(expectDefined(0, 'zero')).toBe(0);
        expect(expectDefined(false, 'flag')).toBe(false);
        expect(expectDefined(null, 'nullable')).toBeNull();
    });

    test('throws for undefined with the given label', () => {
        expect(() => {
            expectDefined(undefined, 'frame gap');
        }).toThrow('frame gap is missing');
    });
});
