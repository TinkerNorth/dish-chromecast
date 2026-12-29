export const REPORT_SCHEMA = 1;

export type JsonPrimitive = boolean | number | string | null;

export type JsonValue =
    | JsonPrimitive
    | readonly JsonValue[]
    | { readonly [key: string]: JsonValue };

export type SectionOutcome =
    | { readonly ok: true; readonly value: JsonValue }
    | { readonly error: string; readonly ok: false };

export const SECTION_NAMES = /* @__PURE__ */ Object.freeze([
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
] as const);

export type SectionName = (typeof SECTION_NAMES)[number];

export interface CapabilityReport {
    readonly finishedAt: string;
    readonly receiverVersion: string;
    readonly schema: typeof REPORT_SCHEMA;
    readonly sections: Readonly<Record<SectionName, SectionOutcome>>;
    readonly startedAt: string;
}

/**
 * Recursively freeze every reachable object and array in place, stopping on
 * references already visited during this traversal and skipping ArrayBufferView
 * instances because Object.freeze throws on non-empty typed arrays.
 * @param value - Value to inspect and freeze.
 * @param seen - Objects already visited during this traversal.
 */
function freezeGraph(value: unknown, seen: WeakSet<object>): void {
    if (
        typeof value !== 'object' ||
        value === null ||
        ArrayBuffer.isView(value) ||
        seen.has(value)
    ) {
        return;
    }

    seen.add(value);
    Object.freeze(value);

    for (const key of Object.keys(value)) {
        const child: unknown = Reflect.get(value, key);

        freezeGraph(child, seen);
    }
}

/**
 * Deeply freeze an object or array graph in place so callers cannot mutate it.
 * @param value - Value to freeze.
 * @returns The same value, deeply frozen.
 */
export function deepFreeze<T>(value: T): T {
    freezeGraph(value, new WeakSet());

    return value;
}

/**
 * Collapse line breaks into single spaces and trim surrounding whitespace.
 * @param text - Raw text to normalize.
 * @returns Single-line trimmed text.
 */
function singleLine(text: string): string {
    return text.replace(/[\r\n]+/gu, ' ').trim();
}

/**
 * Tell whether an error means this device cannot do what was asked, so trying
 * again the same way cannot help. It follows the platform's own vocabulary: a
 * DOMException or Error named NotSupportedError.
 * @param error - Thrown value.
 * @returns True for a NotSupportedError.
 */
export function isNotSupportedError(error: unknown): boolean {
    return error instanceof Error && error.name === 'NotSupportedError';
}

/**
 * Describe a thrown value in one line without throwing on null-prototype or
 * otherwise unprintable objects.
 * @param error - Value caught from a rejected promise or a throw.
 * @returns A non-empty single-line error description.
 */
export function describeError(error: unknown): string {
    try {
        if (error instanceof Error) {
            const message = singleLine(error.message);

            if (message.length > 0) {
                return message;
            }

            const name = singleLine(error.name);

            return name.length > 0 ? name : 'Error';
        }

        const text = singleLine(String(error));

        return text.length > 0 ? text : 'unknown error';
    } catch {
        return 'unknown error';
    }
}

/**
 * Tell whether an unknown value is a non-null object.
 * @param value - Candidate value.
 * @returns True when value is a non-null object.
 */
export function isObject(value: unknown): value is object {
    return typeof value === 'object' && value !== null;
}

/**
 * Tell whether a value is a non-null object exposing a callable method.
 * @param value - Candidate object.
 * @param name - Method name.
 * @returns True when value[name] is a function.
 */
export function hasMethod(value: unknown, name: string): boolean {
    return isObject(value) && typeof Reflect.get(value, name) === 'function';
}

/**
 * Narrow an unknown value to a plain object record.
 * @param value - Candidate value.
 * @returns True when value is a non-null, non-array object.
 */
export function isRecord(
    value: unknown
): value is Readonly<Record<string, unknown>> {
    return isObject(value) && !Array.isArray(value);
}

/**
 * Read an own property from a record without walking its prototype chain.
 * @param record - Plain object record.
 * @param key - Property name to inspect.
 * @returns The own property value, or undefined when absent.
 */
export function readOwn(
    record: Readonly<Record<string, unknown>>,
    key: string
): unknown {
    return Object.prototype.hasOwnProperty.call(record, key)
        ? record[key]
        : undefined;
}

/**
 * Return a value that the caller knows is present, failing loudly when it is not.
 * @param value - Value that may be undefined by its type only.
 * @param label - Name used in the error message.
 * @returns The value.
 */
export function expectDefined<T>(value: T | undefined, label = 'value'): T {
    if (value === undefined) {
        throw new Error(`${label} is missing`);
    }

    return value;
}
