import { isRecord, readOwn } from './report';

export const MAX_APP_ART_DATA_URL_CHARS = 48 * 1024;

const MAX_APP_BADGE_CHARS = 32;
const MAX_APP_SUBTITLE_CHARS = 96;
const MAX_APP_TITLE_CHARS = 120;
const ART_RE = /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/u;
const UNSAFE_TEXT_RE = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;

export interface LaunchAppMetadata {
    readonly artDataUrl: string | null;
    readonly badge: string | null;
    readonly subtitle: string | null;
    readonly title: string;
}

/**
 * Strip control and bidirectional override characters and trim whitespace.
 * @param raw - Untrusted text.
 * @returns Sanitized text.
 */
export function stripUnsafeText(raw: string): string {
    return raw.replace(UNSAFE_TEXT_RE, '').trim();
}

/**
 * Read a short text field from a launch app record, trimming whitespace and
 * collapsing blank strings to null.
 * @param data - Plain app record.
 * @param key - Field name.
 * @param maxChars - Maximum trimmed character length.
 * @returns Trimmed text, null when absent/blank, or undefined when invalid.
 */
function readText(
    data: Readonly<Record<string, unknown>>,
    key: string,
    maxChars: number
): string | null | undefined {
    const raw = readOwn(data, key);

    if (raw === undefined || raw === null) {
        return null;
    }

    if (typeof raw !== 'string') {
        return undefined;
    }

    const text = stripUnsafeText(raw);

    if (text.length === 0) {
        return null;
    }

    return text.length <= maxChars ? text : undefined;
}

/**
 * Validate sender-pushed launch splash metadata, enforcing the strict
 * `img-src data:` regex and 48 KiB cap on `artDataUrl`.
 * @param raw - Candidate app payload.
 * @returns Frozen LaunchAppMetadata, or a validation error message.
 */
export function parseLaunchApp(raw: unknown): LaunchAppMetadata | string {
    if (!isRecord(raw)) {
        return 'invalid app';
    }

    const title = readText(raw, 'title', MAX_APP_TITLE_CHARS);

    if (title === null || title === undefined) {
        return 'invalid app.title';
    }

    const subtitle = readText(raw, 'subtitle', MAX_APP_SUBTITLE_CHARS);

    if (subtitle === undefined) {
        return 'invalid app.subtitle';
    }

    const badge = readText(raw, 'badge', MAX_APP_BADGE_CHARS);

    if (badge === undefined) {
        return 'invalid app.badge';
    }

    const art = readOwn(raw, 'artDataUrl');

    if (
        art !== undefined &&
        art !== null &&
        (typeof art !== 'string' ||
            art.length > MAX_APP_ART_DATA_URL_CHARS ||
            !ART_RE.test(art))
    ) {
        return 'invalid app.artDataUrl';
    }

    return Object.freeze({
        artDataUrl: art ?? null,
        badge,
        subtitle,
        title
    });
}
