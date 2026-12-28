import { describe, expect, test } from 'vitest';
import { measureDisplay } from '../display';

describe('display size', () => {
    test('is the screen in physical pixels: CSS pixels times the pixel ratio, rounded', () => {
        expect(
            measureDisplay({
                devicePixelRatio: 2,
                screen: { height: 1080, width: 1920 }
            })
        ).toEqual({ height: 2160, maxRefreshRateHz: 60, width: 3840 });
        expect(
            measureDisplay({
                devicePixelRatio: 1.5,
                screen: { height: 721, width: 1281 }
            })
        ).toEqual({ height: 1082, maxRefreshRateHz: 60, width: 1922 });
        expect(
            Object.isFrozen(
                measureDisplay({
                    devicePixelRatio: 1,
                    screen: { height: 720, width: 1280 }
                })
            )
        ).toBe(true);
    });

    test.each([
        ['no width', 0, 1080, 1],
        ['no height', 1920, 0, 1],
        ['a negative side', -1920, 1080, 1],
        ['no pixel ratio', 1920, 1080, 0],
        ['a pixel ratio that is not a number', 1920, 1080, Number.NaN],
        ['two negatives', -1920, -1080, -1],
        ['a size that rounds to nothing', 1, 1, 0.1],
        ['an unbounded size', Number.POSITIVE_INFINITY, 1080, 1],
        ['an overflowing size', 1e300, 1e300, 1e300]
    ])('is unknown with %s', (_case, width, height, devicePixelRatio) => {
        expect(
            measureDisplay({ devicePixelRatio, screen: { height, width } })
        ).toBeNull();
    });

    test('is unknown when the page has no screen to read', () => {
        expect(measureDisplay({ devicePixelRatio: 1 })).toBeNull();
        expect(measureDisplay({ devicePixelRatio: 1 }, true)).toBeNull();
    });

    test('promotes smaller measured dimensions to 3840x2160 when 4K output is supported, without shrinking larger or ultrawide displays', () => {
        const promoted1080 = measureDisplay(
            { devicePixelRatio: 1, screen: { height: 1080, width: 1920 } },
            true
        );

        expect(promoted1080).toEqual({
            height: 2160,
            maxRefreshRateHz: 60,
            width: 3840
        });
        expect(Object.isFrozen(promoted1080)).toBe(true);

        expect(
            measureDisplay(
                { devicePixelRatio: 1, screen: { height: 720, width: 1280 } },
                true
            )
        ).toEqual({ height: 2160, maxRefreshRateHz: 60, width: 3840 });

        expect(
            measureDisplay(
                { devicePixelRatio: 1, screen: { height: 1080, width: 1920 } },
                false
            )
        ).toEqual({ height: 1080, maxRefreshRateHz: 60, width: 1920 });

        expect(
            measureDisplay(
                { devicePixelRatio: 2, screen: { height: 2160, width: 3840 } },
                true
            )
        ).toEqual({ height: 4320, maxRefreshRateHz: 60, width: 7680 });

        expect(
            measureDisplay(
                { devicePixelRatio: 1, screen: { height: 1600, width: 3840 } },
                true
            )
        ).toEqual({ height: 1600, maxRefreshRateHz: 60, width: 3840 });

        expect(
            measureDisplay(
                { devicePixelRatio: 1, screen: { height: 2160, width: 1920 } },
                true
            )
        ).toEqual({ height: 2160, maxRefreshRateHz: 60, width: 1920 });
    });

    test('reports hdr10, hdrFormats and maxRefreshRateHz from CAF hints and PQ/BT.2020 media queries', () => {
        const hdrFromCaf = measureDisplay(
            { devicePixelRatio: 1, screen: { height: 1080, width: 1920 } },
            true,
            true
        );

        expect(hdrFromCaf).toEqual({
            hdr10: true,
            hdrFormats: ['hdr10'],
            height: 2160,
            maxRefreshRateHz: 60,
            width: 3840
        });
        expect(Object.isFrozen(hdrFromCaf)).toBe(true);
        expect(Object.isFrozen(hdrFromCaf?.hdrFormats)).toBe(true);

        const hdrFromMedia = measureDisplay({
            devicePixelRatio: 1,
            matchMedia: (query) => ({
                matches:
                    query === '(video-dynamic-range: high)' ||
                    query === '(color-gamut: rec2020)'
            }),
            screen: { height: 2160, width: 3840 }
        });

        expect(hdrFromMedia).toEqual({
            hdr10: true,
            hdrFormats: ['hdr10'],
            height: 2160,
            maxRefreshRateHz: 60,
            width: 3840
        });

        // High dynamic range without BT.2020 gamut does not advertise HDR10.
        expect(
            measureDisplay({
                devicePixelRatio: 1,
                matchMedia: (query) => ({
                    matches: query === '(video-dynamic-range: high)'
                }),
                screen: { height: 1080, width: 1920 }
            })
        ).toEqual({ height: 1080, maxRefreshRateHz: 60, width: 1920 });

        // SDR display with matchMedia returning false omits hdr10 and hdrFormats.
        expect(
            measureDisplay({
                devicePixelRatio: 1,
                matchMedia: () => ({ matches: false }),
                screen: { height: 1080, width: 1920 }
            })
        ).toEqual({ height: 1080, maxRefreshRateHz: 60, width: 1920 });

        // Multi-format hints preserve canonical hdr10/hlg/dv order and custom refresh rate.
        expect(
            measureDisplay(
                { devicePixelRatio: 1, screen: { height: 1080, width: 1920 } },
                true,
                false,
                { hdrFormats: ['dv', 'hlg', 'hdr10'], maxRefreshRateHz: 120 }
            )
        ).toEqual({
            hdr10: true,
            hdrFormats: ['hdr10', 'hlg', 'dv'],
            height: 2160,
            maxRefreshRateHz: 120,
            width: 3840
        });

        // HLG/DV without HDR10 omits hdr10: true while preserving hdrFormats.
        expect(
            measureDisplay(
                { devicePixelRatio: 1, screen: { height: 1080, width: 1920 } },
                false,
                false,
                { hdrFormats: ['dv', 'hlg'], maxRefreshRateHz: 0 }
            )
        ).toEqual({
            hdrFormats: ['hlg', 'dv'],
            height: 1080,
            maxRefreshRateHz: 60,
            width: 1920
        });
    });
});
