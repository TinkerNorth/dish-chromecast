import { describeError, type JsonValue } from './report';

/**
 * Narrow an object to an iterable ArrayBufferView (all typed arrays, excluding
 * DataView which has no iterator).
 * @param value - Candidate object.
 * @returns True when value is a TypedArray instance.
 */
function isTypedArray(
    value: object
): value is ArrayBufferView & Iterable<unknown> {
    return (
        ArrayBuffer.isView(value) &&
        typeof Reflect.get(value, Symbol.iterator) === 'function'
    );
}

/**
 * Convert a container object (array or plain object) into frozen JSON data,
 * tracking it on the active recursion stack so reference cycles become
 * '[Circular]'.
 * @param value - Array or plain object.
 * @param seen - Active ancestor objects on the current recursion path.
 * @returns Frozen JSON array or object, or '[Circular]'.
 */
function convertContainer(value: object, seen: WeakSet<object>): JsonValue {
    if (seen.has(value)) {
        return '[Circular]';
    }

    seen.add(value);

    try {
        if (Array.isArray(value)) {
            return Object.freeze(
                Array.from(value, (item: unknown): JsonValue =>
                    item === undefined ? null : convertToJson(item, seen)
                )
            );
        }

        const fields: [string, JsonValue][] = [];

        for (const [key, field] of Object.entries(value)) {
            if (field !== undefined) {
                fields.push([key, convertToJson(field, seen)]);
            }
        }

        return Object.freeze(Object.fromEntries(fields));
    } finally {
        seen.delete(value);
    }
}

/**
 * Convert a Date to its ISO string. An object that merely inherits from
 * Date.prototype has no time value (getTime() throws), so it is not a Date.
 * @param value - Object passing instanceof Date.
 * @returns ISO string, 'Invalid Date', or null for a non-Date impostor.
 */
function convertDate(value: Date): string | null {
    let time: number;

    try {
        time = value.getTime();
    } catch {
        return null;
    }

    return Number.isNaN(time) ? 'Invalid Date' : value.toISOString();
}

/**
 * Convert an object into frozen JSON data: Dates become ISO strings, Errors
 * their description, typed arrays arrays of their items, and any other object
 * a JSON array or object.
 * @param value - Non-null object.
 * @param seen - Active ancestor objects on the current recursion path.
 * @returns Frozen JSON data.
 */
function convertObject(value: object, seen: WeakSet<object>): JsonValue {
    const date = value instanceof Date ? convertDate(value) : null;

    if (date !== null) {
        return date;
    }

    if (value instanceof Error) {
        return describeError(value);
    }

    if (isTypedArray(value)) {
        return Object.freeze(
            Array.from(value, (item: unknown): JsonValue =>
                convertToJson(item, seen)
            )
        );
    }

    return convertContainer(value, seen);
}

/**
 * Recursively convert an unknown value into frozen plain JSON data while
 * breaking reference cycles on the active recursion stack.
 * @param value - Value of unknown shape.
 * @param seen - Active ancestor objects on the current recursion path.
 * @returns Frozen JSON data.
 */
function convertToJson(value: unknown, seen: WeakSet<object>): JsonValue {
    if (
        value === null ||
        typeof value === 'boolean' ||
        typeof value === 'string'
    ) {
        return value;
    }

    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : String(value);
    }

    if (typeof value === 'object') {
        return convertObject(value, seen);
    }

    return typeof value === 'bigint' ? value.toString() : typeof value;
}

/**
 * Convert any value a browser API returned into frozen plain JSON data.
 * Handles reference cycles, Dates, Errors, typed arrays, non-finite numbers
 * and bigints safely.
 * @param value - Value of unknown shape.
 * @returns Frozen JSON data. Undefined object fields are dropped; a bigint becomes its digits; any other non-JSON value becomes the name of its type.
 */
export function toJsonValue(value: unknown): JsonValue {
    return convertToJson(value, new WeakSet());
}
