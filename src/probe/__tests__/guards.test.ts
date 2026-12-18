import { describe, expect, test } from 'vitest';
import {
    hasMethod,
    isCanvas,
    isCanvas2d,
    isGlContext,
    isVideoElement
} from '../guards';

describe('hasMethod', () => {
    test('is false for values that are not objects', () => {
        expect(hasMethod('getContext', 'getContext')).toBe(false);
        expect(hasMethod(null, 'getContext')).toBe(false);
    });

    test('is false for a member that is not a function', () => {
        expect(hasMethod({ getContext: 1 }, 'getContext')).toBe(false);
    });

    test('is true for a callable member', () => {
        expect(hasMethod({ getContext: () => null }, 'getContext')).toBe(true);
    });
});

describe('element and context guards', () => {
    test('isCanvas needs getContext', () => {
        expect(isCanvas({ getContext: () => null })).toBe(true);
        expect(isCanvas({})).toBe(false);
    });

    test('isGlContext needs getParameter and getExtension', () => {
        expect(
            isGlContext({ getExtension: () => null, getParameter: () => null })
        ).toBe(true);
        expect(isGlContext({ getParameter: () => null })).toBe(false);
        expect(isGlContext(null)).toBe(false);
    });

    test('isCanvas2d needs getContextAttributes', () => {
        expect(isCanvas2d({ getContextAttributes: () => ({}) })).toBe(true);
        expect(isCanvas2d({})).toBe(false);
    });

    test('isVideoElement needs canPlayType', () => {
        expect(isVideoElement({ canPlayType: () => '' })).toBe(true);
        expect(isVideoElement({})).toBe(false);
    });
});
