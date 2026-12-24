import type { DisplaySize } from './protocol';

/** The part of the browser's global scope that says how large the screen is. */
export interface DisplayScope {
    readonly devicePixelRatio: number;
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
 * Measure the screen in physical pixels, as best the page can know.
 * @param scope - Browser scope.
 * @returns Frozen display size, or null when it cannot be known.
 */
export function measureDisplay(scope: DisplayScope): DisplaySize | null {
    if (scope.screen === undefined) {
        return null;
    }

    const height = toPhysicalPixels(
        scope.screen.height,
        scope.devicePixelRatio
    );
    const width = toPhysicalPixels(scope.screen.width, scope.devicePixelRatio);

    return height === null || width === null
        ? null
        : Object.freeze({ height, width });
}
