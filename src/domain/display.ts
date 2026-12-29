import type { DisplaySize, HdrFormat } from './protocol';

const DEFAULT_REFRESH_RATE_HZ = 60;
const HDR_FORMAT_ORDER: readonly HdrFormat[] = ['hdr10', 'hlg', 'dv'];
const UHD_HEIGHT = 2160;
const UHD_WIDTH = 3840;

/** The part of the browser's global scope that says how large the screen is. */
export interface DisplayScope {
    readonly devicePixelRatio: number;
    readonly matchMedia?: (query: string) => { readonly matches: boolean };
    readonly screen?: { readonly height: number; readonly width: number };
}

/** Optional cold-boot display capability hints probed from CAF. */
export interface DisplayCapabilityHints {
    readonly hdrFormats?: readonly HdrFormat[];
    readonly maxRefreshRateHz?: number;
}

/**
 * Convert one side of the screen to physical pixels.
 * @param cssPixels - Side length in CSS pixels.
 * @param devicePixelRatio - Physical pixels per CSS pixel.
 * @returns Whole physical pixels, or null when the numbers describe no screen.
 */
function toPhysicalPixels(
    cssPixels: number,
    devicePixelRatio: number
): number | null {
    const pixels = Math.round(cssPixels * devicePixelRatio);

    return cssPixels > 0 && Number.isSafeInteger(pixels) && pixels > 0
        ? pixels
        : null;
}

/**
 * Resolve the ordered list of HDR formats supported by CAF or CSS media queries.
 * @param scope - Browser scope.
 * @param isHdr10Supported - Whether CAF reports HDR10 support.
 * @param hints - Optional CAF HDR format hints.
 * @returns Frozen canonical HDR format list.
 */
function resolveHdrFormats(
    scope: DisplayScope,
    isHdr10Supported: boolean,
    hints?: DisplayCapabilityHints
): readonly HdrFormat[] {
    const mm = scope.matchMedia;
    const hasHdr10 =
        isHdr10Supported ||
        (mm !== undefined &&
            mm('(video-dynamic-range: high)').matches &&
            mm('(color-gamut: rec2020)').matches);
    const hintFormats = hints === undefined ? undefined : hints.hdrFormats;

    return Object.freeze(
        HDR_FORMAT_ORDER.filter(
            (format) =>
                (format === 'hdr10' && hasHdr10) ||
                hintFormats?.includes(format) === true
        )
    );
}

/**
 * Normalize an optional probed refresh rate ceiling, falling back to 60 Hz.
 * @param hints - Optional CAF display capability hints.
 * @returns Positive integer refresh rate in Hz.
 */
function resolveRefreshRateHz(hints?: DisplayCapabilityHints): number {
    const rate = hints === undefined ? undefined : hints.maxRefreshRateHz;

    return typeof rate === 'number' && Number.isSafeInteger(rate) && rate > 0
        ? rate
        : DEFAULT_REFRESH_RATE_HZ;
}

/**
 * Measure the screen in physical pixels, as best the page can know. On 4K
 * Cast devices whose web UI framebuffer renders below 4K, promotes a smaller
 * measured size to 3840x2160 when the platform reports 4K display support,
 * attaches maxRefreshRateHz (fallback 60) and attaches hdr10 / hdrFormats
 * when the platform or CSS media queries report HDR output.
 * @param scope - Browser scope.
 * @param is4kSupported - Whether the Cast platform reports 4K output support.
 * @param isHdr10Supported - Whether the Cast platform reports HDR10 output support.
 * @param hints - Optional refresh-rate and HDR format hints from CAF.
 * @returns Frozen display size, or null when it cannot be known.
 */
export function measureDisplay(
    scope: DisplayScope,
    is4kSupported = false,
    isHdr10Supported = false,
    hints?: DisplayCapabilityHints
): DisplaySize | null {
    if (scope.screen === undefined) {
        return null;
    }

    const rawHeight = toPhysicalPixels(
        scope.screen.height,
        scope.devicePixelRatio
    );
    const rawWidth = toPhysicalPixels(
        scope.screen.width,
        scope.devicePixelRatio
    );

    if (rawHeight === null || rawWidth === null) {
        return null;
    }

    const promote =
        is4kSupported && rawWidth < UHD_WIDTH && rawHeight < UHD_HEIGHT;
    const height = promote ? UHD_HEIGHT : rawHeight;
    const width = promote ? UHD_WIDTH : rawWidth;
    const hdrFormats = resolveHdrFormats(scope, isHdr10Supported, hints);

    return Object.freeze({
        ...(hdrFormats[0] === 'hdr10' ? { hdr10: true } : {}),
        ...(hdrFormats.length > 0 ? { hdrFormats } : {}),
        height,
        maxRefreshRateHz: resolveRefreshRateHz(hints),
        width
    });
}
