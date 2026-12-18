export interface CanvasLike {
    readonly getContext: (contextId: string, options?: object) => unknown;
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
    readonly getContextAttributes: () => { readonly desynchronized?: boolean };
}

export interface VideoElementLike {
    readonly canPlayType: (type: string) => string;
}

/**
 * Tell whether a value is an object with a callable member.
 * @param value - Candidate value.
 * @param name - Member name.
 * @returns True when value[name] is a function.
 */
export function hasMethod(value: unknown, name: string): boolean {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof Reflect.get(value, name) === 'function'
    );
}

/**
 * Narrow an element to a canvas.
 * @param value - Element the document created.
 * @returns True when it has getContext.
 */
export function isCanvas(value: unknown): value is CanvasLike {
    return hasMethod(value, 'getContext');
}

/**
 * Narrow a rendering context to WebGL.
 * @param value - Context getContext returned.
 * @returns True when it has getParameter and getExtension.
 */
export function isGlContext(value: unknown): value is GlContextLike {
    return hasMethod(value, 'getParameter') && hasMethod(value, 'getExtension');
}

/**
 * Narrow a rendering context to a 2D canvas context.
 * @param value - Context getContext returned.
 * @returns True when it has getContextAttributes.
 */
export function isCanvas2d(value: unknown): value is Canvas2dLike {
    return hasMethod(value, 'getContextAttributes');
}

/**
 * Narrow an element to a media element that answers canPlayType.
 * @param value - Element the document created.
 * @returns True when it has canPlayType.
 */
export function isVideoElement(value: unknown): value is VideoElementLike {
    return hasMethod(value, 'canPlayType');
}
