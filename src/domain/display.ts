import type { DisplaySize } from './protocol';

const UHD_HEIGHT = 2160;
const UHD_WIDTH = 3840;

/** The part of the browser's global scope that says how large the screen is. */
export interface DisplayScope {
    readonly devicePixelRatio: number;
    readonly matchMedia?: (query: string) => { readonly matches: boolean };
    readonly screen?: { readonly height: number; readonly width: number };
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
 * Measure the screen in physical pixels, as best the page can know. On 4K
 * Cast devices whose web UI framebuffer renders below 4K, promotes a smaller
 * measured size to 3840x2160 when the platform reports 4K display support, and
 * attaches hdr10 when the platform or CSS media queries report PQ/BT.2020.
 * @param scope - Browser scope.
 * @param is4kSupported - Whether the Cast platform reports 4K output support.
 * @param isHdr10Supported - Whether the Cast platform reports HDR10 output support.
 * @returns Frozen display size, or null when it cannot be known.
 */
export function measureDisplay(
    scope: DisplayScope,
    is4kSupported = false,
    isHdr10Supported = false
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
    const hdr10 =
        isHdr10Supported ||
        (scope.matchMedia?.('(video-dynamic-range: high)').matches === true &&
            scope.matchMedia('(color-gamut: rec2020)').matches);

    return Object.freeze(
        hdr10 ? { hdr10: true, height, width } : { height, width }
    );
}
