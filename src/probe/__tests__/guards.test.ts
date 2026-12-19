import { describe, expect, test } from 'vitest';
import {
    hasMethod,
    isCanvas,
    isCanvas2d,
    isGlContext,
    isVideoElement
} from '../guards';

const VALID_GL = {
    getExtension: (): null => null,
    getParameter: (): null => null,
    MAX_TEXTURE_SIZE: 0x0d33,
    RENDERER: 0x1f01,
    VENDOR: 0x1f00,
    VERSION: 0x1f02
};

describe('hasMethod', () => {
    test('is false for primitives, null and non-callable properties', () => {
        expect(hasMethod('getContext', 'getContext')).toBe(false);
        expect(hasMethod(42, 'toFixed')).toBe(false);
        expect(hasMethod(null, 'getContext')).toBe(false);
        expect(hasMethod(undefined, 'getContext')).toBe(false);
        expect(hasMethod({ getContext: 1 }, 'getContext')).toBe(false);
    });

    test('is true for own and prototype-inherited callable members', () => {
        expect(hasMethod({ getContext: () => null }, 'getContext')).toBe(true);

        const inherited: unknown = Object.create({
            getContext: (): null => null
        });

        expect(hasMethod(inherited, 'getContext')).toBe(true);
    });
});

describe('element and context guards', () => {
    test('isCanvas requires own or inherited getContext', () => {
        expect(isCanvas({ getContext: () => null })).toBe(true);
        expect(isCanvas(Object.create({ getContext: () => null }))).toBe(true);
        expect(isCanvas({})).toBe(false);
        expect(isCanvas(null)).toBe(false);
    });

    test('isGlContext requires methods and all numeric GL constants', () => {
        expect(isGlContext(VALID_GL)).toBe(true);
        expect(isGlContext(Object.create(VALID_GL))).toBe(true);
        expect(isGlContext(null)).toBe(false);
        expect(isGlContext('webgl')).toBe(false);
        expect(
            isGlContext({
                getExtension: (): null => null,
                MAX_TEXTURE_SIZE: 1,
                RENDERER: 2,
                VENDOR: 3,
                VERSION: 4
            })
        ).toBe(false);
        expect(
            isGlContext({
                getParameter: (): null => null,
                MAX_TEXTURE_SIZE: 1,
                RENDERER: 2,
                VENDOR: 3,
                VERSION: 4
            })
        ).toBe(false);
        expect(
            isGlContext({
                getExtension: (): null => null,
                getParameter: (): null => null
            })
        ).toBe(false);
        expect(
            isGlContext({ ...VALID_GL, MAX_TEXTURE_SIZE: 'not-a-number' })
        ).toBe(false);
        expect(isGlContext({ ...VALID_GL, RENDERER: undefined })).toBe(false);
        expect(isGlContext({ ...VALID_GL, VENDOR: null })).toBe(false);
        expect(isGlContext({ ...VALID_GL, VERSION: '2.0' })).toBe(false);
    });

    test('isCanvas2d requires both getContextAttributes and fillRect', () => {
        expect(
            isCanvas2d({
                fillRect: (): void => undefined,
                getContextAttributes: (): object => ({})
            })
        ).toBe(true);
        expect(
            isCanvas2d(
                Object.create({
                    fillRect: (): void => undefined,
                    getContextAttributes: (): object => ({})
                })
            )
        ).toBe(true);
        expect(
            isCanvas2d({
                ...VALID_GL,
                getContextAttributes: (): object => ({ alpha: true })
            })
        ).toBe(false);
        expect(isCanvas2d({ fillRect: (): void => undefined })).toBe(false);
        expect(isCanvas2d({})).toBe(false);
        expect(isCanvas2d(null)).toBe(false);
    });

    test('isVideoElement requires own or inherited canPlayType', () => {
        expect(isVideoElement({ canPlayType: () => '' })).toBe(true);
        expect(isVideoElement(Object.create({ canPlayType: () => '' }))).toBe(
            true
        );
        expect(isVideoElement({})).toBe(false);
        expect(isVideoElement(null)).toBe(false);
    });
});
