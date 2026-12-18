import { describe, expect, test } from 'vitest';
import { describeError, expectDefined, toJsonValue } from '../report';

describe('describeError', () => {
    test('uses the message of an Error', () => {
        expect(describeError(new Error('decoder gone'))).toBe('decoder gone');
    });

    test('turns any other value into text', () => {
        expect(describeError('plain')).toBe('plain');
        expect(describeError(42)).toBe('42');
    });
});

describe('toJsonValue', () => {
    test('keeps JSON primitives', () => {
        expect(toJsonValue(null)).toBeNull();
        expect(toJsonValue(true)).toBe(true);
        expect(toJsonValue('text')).toBe('text');
        expect(toJsonValue(1.5)).toBe(1.5);
    });

    test('turns numbers JSON cannot hold into text', () => {
        expect(toJsonValue(Number.NaN)).toBe('NaN');
        expect(toJsonValue(Number.POSITIVE_INFINITY)).toBe('Infinity');
    });

    test('converts arrays, with undefined items as null', () => {
        expect(toJsonValue([1, undefined, 'a'])).toEqual([1, null, 'a']);
    });

    test('converts objects, dropping undefined fields', () => {
        expect(
            toJsonValue({ kept: { nested: 2 }, missing: undefined })
        ).toEqual({ kept: { nested: 2 } });
    });

    test('names the type of other values', () => {
        expect(toJsonValue(10n)).toBe('10');
        expect(toJsonValue(() => 1)).toBe('function');
        expect(toJsonValue(Symbol('s'))).toBe('symbol');
        expect(toJsonValue(undefined)).toBe('undefined');
    });
});

describe('expectDefined', () => {
    test('returns a present value', () => {
        expect(expectDefined(0, 'zero')).toBe(0);
    });

    test('throws for a missing value', () => {
        expect(() => {
            expectDefined(undefined, 'frame gap');
        }).toThrow('frame gap is missing');
    });
});
