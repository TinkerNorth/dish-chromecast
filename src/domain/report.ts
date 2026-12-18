export const REPORT_SCHEMA = 1;

export type JsonPrimitive = boolean | number | string | null;

export type JsonValue =
    | JsonPrimitive
    | readonly JsonValue[]
    | { readonly [key: string]: JsonValue };

export type SectionOutcome =
    | { readonly ok: true; readonly value: JsonValue }
    | { readonly error: string; readonly ok: false };

export const SECTION_NAMES = [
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
] as const;

export type SectionName = (typeof SECTION_NAMES)[number];

export interface CapabilityReport {
    readonly finishedAt: string;
    readonly receiverVersion: string;
    readonly schema: typeof REPORT_SCHEMA;
    readonly sections: Readonly<Record<string, SectionOutcome>>;
    readonly startedAt: string;
}

/**
 * Describe a thrown value in one line.
 * @param error - Value caught from a rejected promise or a throw.
 * @returns The error message, or the value as text.
 */
export function describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Convert any value a browser API returned into plain JSON data.
 * @param value - Value of unknown shape.
 * @returns JSON data. Undefined object fields are dropped; a bigint becomes its digits; any other non-JSON value becomes the name of its type.
 */
export function toJsonValue(value: unknown): JsonValue {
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

    if (Array.isArray(value)) {
        return value.map((item: unknown) =>
            item === undefined ? null : toJsonValue(item)
        );
    }

    if (typeof value === 'object') {
        const fields: [string, JsonValue][] = [];

        for (const [key, field] of Object.entries(value)) {
            if (field !== undefined) {
                fields.push([key, toJsonValue(field)]);
            }
        }

        return Object.fromEntries(fields);
    }

    return typeof value === 'bigint' ? value.toString() : typeof value;
}

/**
 * Return a value that the caller knows is present, failing loudly when it is not.
 * @param value - Value that may be undefined by its type only.
 * @param what - Name used in the error.
 * @returns The value.
 */
export function expectDefined<T>(value: T | undefined, what: string): T {
    if (value === undefined) {
        throw new Error(`${what} is missing`);
    }

    return value;
}
