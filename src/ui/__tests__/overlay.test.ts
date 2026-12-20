// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { createOverlayRenderer } from '../overlay';

beforeEach(() => {
    document.body.replaceChildren();
});

describe('createOverlayRenderer', () => {
    test('is a frozen safe no-op when #streamOverlay is absent', () => {
        const renderer = createOverlayRenderer(document);

        expect(Object.isFrozen(renderer)).toBe(true);
        expect(() => {
            renderer.render({
                badges: ['WC-DC'],
                lines: ['FPS 60.0'],
                phase: 'visible',
                title: 'Dish'
            });
            renderer.hide();
        }).not.toThrow();
    });

    test('projects visible, fading, hidden and hide() states using plain text only', () => {
        const aside = document.createElement('aside');

        aside.id = 'streamOverlay';
        aside.className = 'streamOverlay';
        aside.hidden = true;
        document.body.append(aside);

        const renderer = createOverlayRenderer(document);

        renderer.render({
            badges: ['WC-DC U', '<script>alert(1)</script>'],
            lines: ['<img src=x onerror=alert(1)>', 'DEC 1.2ms'],
            phase: 'visible',
            title: '<b>Dish</b>'
        });

        expect(aside.hidden).toBe(false);
        expect(aside.className).toBe('streamOverlay');
        expect(aside.querySelector('script')).toBeNull();
        expect(aside.querySelector('img')).toBeNull();
        expect(aside.querySelector('b')).toBeNull();
        expect(aside.querySelector('.overlayTitle')?.textContent).toBe(
            '<b>Dish</b>'
        );
        expect(
            [...aside.querySelectorAll('.overlayBadge')].map(
                (node) => node.textContent
            )
        ).toEqual(['WC-DC U', '<script>alert(1)</script>']);
        expect(
            [...aside.querySelectorAll('.overlayLine')].map(
                (node) => node.textContent
            )
        ).toEqual(['<img src=x onerror=alert(1)>', 'DEC 1.2ms']);

        renderer.render({
            badges: ['WC-DC'],
            lines: ['FPS 60.0'],
            phase: 'fading',
            title: 'Dish'
        });

        expect(aside.hidden).toBe(false);
        expect(aside.className).toBe('streamOverlay overlayFading');

        renderer.render({
            badges: [],
            lines: [],
            phase: 'hidden',
            title: 'Dish'
        });

        expect(aside.hidden).toBe(true);
        expect(aside.className).toBe('streamOverlay');
        expect(aside.children).toHaveLength(0);

        renderer.render({
            badges: ['WEBRTC'],
            lines: ['FPS 30.0'],
            phase: 'visible',
            title: 'Dish'
        });
        expect(aside.hidden).toBe(false);

        renderer.hide();
        expect(aside.hidden).toBe(true);
        expect(aside.className).toBe('streamOverlay');
        expect(aside.children).toHaveLength(0);
    });

    test('reuses mounted DOM nodes across steady-state refreshes and grows or shrinks badges and lines in place', () => {
        const aside = document.createElement('aside');

        aside.id = 'streamOverlay';
        aside.className = 'streamOverlay';
        aside.hidden = true;
        document.body.append(aside);

        const renderer = createOverlayRenderer(document);

        renderer.render({
            badges: ['WC-DC U', 'MSTG'],
            lines: ['FPS 60.0', 'DEC 1.0ms'],
            phase: 'visible',
            title: 'Dish'
        });

        const initialTitle = aside.querySelector('.overlayTitle');
        const initialBadge0 = aside.querySelectorAll('.overlayBadge')[0];
        const initialLine0 = aside.querySelectorAll('.overlayLine')[0];

        renderer.render({
            badges: ['WC-DC U', 'MSTG', '4K'],
            lines: ['FPS 60.0', 'DEC 1.4ms', 'AUD DEC 0.5ms'],
            phase: 'visible',
            title: 'Dish'
        });

        expect(aside.querySelector('.overlayTitle')).toBe(initialTitle);
        expect(aside.querySelectorAll('.overlayBadge')[0]).toBe(initialBadge0);
        expect(aside.querySelectorAll('.overlayLine')[0]).toBe(initialLine0);
        expect(
            [...aside.querySelectorAll('.overlayBadge')].map(
                (node) => node.textContent
            )
        ).toEqual(['WC-DC U', 'MSTG', '4K']);
        expect(
            [...aside.querySelectorAll('.overlayLine')].map(
                (node) => node.textContent
            )
        ).toEqual(['FPS 60.0', 'DEC 1.4ms', 'AUD DEC 0.5ms']);

        renderer.render({
            badges: ['WC-DC U'],
            lines: ['FPS 59.9'],
            phase: 'fading',
            title: 'Dish Live'
        });

        expect(aside.querySelector('.overlayTitle')).toBe(initialTitle);
        expect(aside.querySelector('.overlayTitle')?.textContent).toBe(
            'Dish Live'
        );
        expect(aside.className).toBe('streamOverlay overlayFading');
        expect(aside.querySelectorAll('.overlayBadge')).toHaveLength(1);
        expect(aside.querySelectorAll('.overlayBadge')[0]).toBe(initialBadge0);
        expect(aside.querySelectorAll('.overlayBadge')[0]?.textContent).toBe(
            'WC-DC U'
        );
        expect(aside.querySelectorAll('.overlayLine')).toHaveLength(1);
        expect(aside.querySelectorAll('.overlayLine')[0]).toBe(initialLine0);
        expect(aside.querySelectorAll('.overlayLine')[0]?.textContent).toBe(
            'FPS 59.9'
        );
    });
});
