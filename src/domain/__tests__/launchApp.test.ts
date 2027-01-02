import { describe, expect, test } from 'vitest';
import { MAX_APP_ART_DATA_URL_CHARS, parseLaunchApp } from '../launchApp';

const VALID_PNG = 'data:image/png;base64,iVBORw0KGgo=';
const VALID_WEBP = 'data:image/webp;base64,UklGRh4AAABXRUJQ';
const VALID_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

describe('parseLaunchApp', () => {
    test('accepts trimmed metadata with valid inline webp, jpeg and png data URLs', () => {
        const parsed = parseLaunchApp({
            artDataUrl: VALID_PNG,
            badge: '  STEAM  ',
            subtitle: '  4K \u00b7 60 Hz \u00b7 HDR10  ',
            title: '  Hades II  '
        });

        expect(parsed).toEqual({
            artDataUrl: VALID_PNG,
            badge: 'STEAM',
            subtitle: '4K \u00b7 60 Hz \u00b7 HDR10',
            title: 'Hades II'
        });
        expect(Object.isFrozen(parsed)).toBe(true);

        expect(
            parseLaunchApp({
                artDataUrl: VALID_WEBP,
                badge: '   ',
                subtitle: '',
                title: 'Celeste'
            })
        ).toEqual({
            artDataUrl: VALID_WEBP,
            badge: null,
            subtitle: null,
            title: 'Celeste'
        });

        expect(
            parseLaunchApp({
                artDataUrl: VALID_JPEG,
                badge: null,
                subtitle: null,
                title: 'Hollow Knight'
            })
        ).toEqual({
            artDataUrl: VALID_JPEG,
            badge: null,
            subtitle: null,
            title: 'Hollow Knight'
        });

        expect(parseLaunchApp({ title: 'Balatro' })).toEqual({
            artDataUrl: null,
            badge: null,
            subtitle: null,
            title: 'Balatro'
        });
    });

    test('enforces the 48 KiB cap on artDataUrl and rejects non-inline or non-image URLs', () => {
        const prefix = 'data:image/webp;base64,';
        const exactCap =
            prefix + 'A'.repeat(MAX_APP_ART_DATA_URL_CHARS - prefix.length);
        const overCap = `${exactCap}A`;

        expect(exactCap.length).toBe(MAX_APP_ART_DATA_URL_CHARS);
        expect(
            parseLaunchApp({ artDataUrl: exactCap, title: 'MaxArt' })
        ).toEqual({
            artDataUrl: exactCap,
            badge: null,
            subtitle: null,
            title: 'MaxArt'
        });
        expect(parseLaunchApp({ artDataUrl: overCap, title: 'MaxArt' })).toBe(
            'invalid app.artDataUrl'
        );

        for (const badArt of [
            123,
            '',
            'https://example.com/cover.webp',
            'http://10.0.0.1/cover.png',
            'data:image/svg+xml;base64,PHN2Zz4=',
            'data:image/gif;base64,R0lGODlh',
            'data:image/png;base64,bad!chars',
            'prefix data:image/png;base64,iVBORw0KGgo=',
            'javascript:alert(1)'
        ]) {
            expect(parseLaunchApp({ artDataUrl: badArt, title: 'Game' })).toBe(
                'invalid app.artDataUrl'
            );
        }
    });

    test('rejects non-objects and malformed title, subtitle or badge fields', () => {
        for (const bad of [null, undefined, 'str', 42, []]) {
            expect(parseLaunchApp(bad)).toBe('invalid app');
        }

        for (const badTitle of [
            undefined,
            null,
            '',
            '   ',
            99,
            'a'.repeat(121)
        ]) {
            expect(parseLaunchApp({ title: badTitle })).toBe(
                'invalid app.title'
            );
        }

        for (const badSubtitle of [42, 'a'.repeat(97)]) {
            expect(
                parseLaunchApp({ subtitle: badSubtitle, title: 'Game' })
            ).toBe('invalid app.subtitle');
        }

        for (const badBadge of [false, 'a'.repeat(33)]) {
            expect(parseLaunchApp({ badge: badBadge, title: 'Game' })).toBe(
                'invalid app.badge'
            );
        }

        // Exact maximum text lengths are accepted.
        expect(
            parseLaunchApp({
                badge: 'c'.repeat(32),
                subtitle: 'b'.repeat(96),
                title: 'a'.repeat(120)
            })
        ).toEqual({
            artDataUrl: null,
            badge: 'c'.repeat(32),
            subtitle: 'b'.repeat(96),
            title: 'a'.repeat(120)
        });
    });

    test('strips ASCII control characters and bidi overrides from text fields', () => {
        expect(
            parseLaunchApp({
                badge: '\u202ePC\u202c\u007f',
                subtitle: '\u00004K \u00b7 60 Hz\u001f\u2066\u2069',
                title: '\u202aHades\u0007 II\u202d'
            })
        ).toEqual({
            artDataUrl: null,
            badge: 'PC',
            subtitle: '4K \u00b7 60 Hz',
            title: 'Hades II'
        });

        expect(
            parseLaunchApp({
                badge: '\u0000\u001f\u007f',
                subtitle: '\u202a\u202e\u2066\u2069',
                title: 'Clean'
            })
        ).toEqual({
            artDataUrl: null,
            badge: null,
            subtitle: null,
            title: 'Clean'
        });

        expect(
            parseLaunchApp({ title: '\u0000\u001f\u007f\u202e\u2066' })
        ).toBe('invalid app.title');
    });
});
