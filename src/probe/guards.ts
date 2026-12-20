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

const GL_CONSTANTS = Object.freeze([
    'MAX_TEXTURE_SIZE',
    'RENDERER',
    'VENDOR',
    'VERSION'
] as const);

/**
 * Tell whether a value is a non-null object.
 * @param value - Candidate value.
 * @returns True when value is an object and not null.
 */
function isObject(value: unknown): value is object {
    return typeof value === 'object' && value !== null;
}

/**
 * Tell whether a value is an object with a callable member.
 * @param value - Candidate value.
 * @param name - Member name.
 * @returns True when value[name] is a function.
 */
export function hasMethod(value: unknown, name: string): boolean {
    return isObject(value) && typeof Reflect.get(value, name) === 'function';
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
 * Narrow a rendering context to WebGL by checking both its query methods and
 * its numeric parameter constants.
 * @param value - Context getContext returned.
 * @returns True when it has getParameter, getExtension and numeric GL constants.
 */
export function isGlContext(value: unknown): value is GlContextLike {
    if (!isObject(value)) {
        return false;
    }

    return (
        typeof Reflect.get(value, 'getParameter') === 'function' &&
        typeof Reflect.get(value, 'getExtension') === 'function' &&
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
