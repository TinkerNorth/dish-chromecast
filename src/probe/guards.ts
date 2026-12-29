import { hasMethod, isObject } from '../domain/report';
import type { ProbeCancelSignal } from './types';

export { hasMethod };

/**
 * Tell whether an optional probe cancel signal has already fired.
 * @param signal - Optional cancellation signal.
 * @returns True when cancellation has been requested.
 */
export function isCancelled(signal: ProbeCancelSignal | undefined): boolean {
    return signal?.isCancelled() === true;
}

export interface CanvasLike {
    readonly getContext: (contextId: string, options?: object) => unknown;
    height?: number;
    width?: number;
}

export interface GlContextLike {
    readonly MAX_TEXTURE_SIZE: number;
    readonly RENDERER: number;
    readonly VENDOR: number;
    readonly VERSION: number;
    readonly getExtension: (name: string) => unknown;
    readonly getParameter: (parameter: number) => unknown;
}

export interface Canvas2dLike {
    readonly fillRect: (
        x: number,
        y: number,
        width: number,
        height: number
    ) => void;
    readonly getContextAttributes: () =>
        { readonly desynchronized?: boolean } | null | undefined;
}

export interface VideoElementLike {
    readonly canPlayType: (type: string) => string;
}

const GL_CONSTANTS = [
    'MAX_TEXTURE_SIZE',
    'RENDERER',
    'VENDOR',
    'VERSION'
] as const;

/**
 * Narrow an element to a canvas.
 * @param value - Element the document created.
 * @returns True when it has getContext.
 */
export function isCanvas(value: unknown): value is CanvasLike {
    return hasMethod(value, 'getContext');
}

/**
 * Narrow a rendering context to WebGL by checking both its query methods and
 * its numeric parameter constants.
 * @param value - Context getContext returned.
 * @returns True when it has getParameter, getExtension and numeric GL constants.
 */
export function isGlContext(value: unknown): value is GlContextLike {
    return (
        isObject(value) &&
        hasMethod(value, 'getParameter') &&
        hasMethod(value, 'getExtension') &&
        GL_CONSTANTS.every(
            (name) => typeof Reflect.get(value, name) === 'number'
        )
    );
}

/**
 * Narrow a rendering context to a 2D canvas context, checking fillRect as well
 * as getContextAttributes so WebGL contexts are not mistaken for 2D.
 * @param value - Context getContext returned.
 * @returns True when it has getContextAttributes and fillRect.
 */
export function isCanvas2d(value: unknown): value is Canvas2dLike {
    return (
        hasMethod(value, 'getContextAttributes') && hasMethod(value, 'fillRect')
    );
}

/**
 * Narrow an element to a media element that answers canPlayType.
 * @param value - Element the document created.
 * @returns True when it has canPlayType.
 */
export function isVideoElement(value: unknown): value is VideoElementLike {
    return hasMethod(value, 'canPlayType');
}
