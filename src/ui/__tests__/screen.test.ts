// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createScreenRenderer } from '../screen';

beforeEach(() => {
    document.body.replaceChildren();
});

/**
 * Put an empty element on the page.
 * @param id - Element id.
 * @returns The element.
 */
function mount(id: string): HTMLElement {
    const element = document.createElement('div');

    element.id = id;
    document.body.append(element);

    return element;
}

describe('createScreenRenderer', () => {
    test('throws when #screen, #status, #hint or #streamNotice is missing', () => {
        expect(() => createScreenRenderer(document)).toThrow('missing #screen');
        mount('screen');
        expect(() => createScreenRenderer(document)).toThrow('missing #status');
        mount('status');
        expect(() => createScreenRenderer(document)).toThrow('missing #hint');
        mount('hint');
        expect(() => createScreenRenderer(document)).toThrow(
            'missing #streamNotice'
        );
    });

    test('is frozen, writes status, hint and notice as plain text and toggles visibility cleanly', () => {
        const screen = mount('screen');
        const status = mount('status');
        const hint = mount('hint');
        const notice = mount('streamNotice');
        const renderer = createScreenRenderer(document);

        expect(Object.isFrozen(renderer)).toBe(true);
        renderer.setStatus('<img src=x onerror=alert(1)><b>Ready</b>');
        expect(status.textContent).toBe(
            '<img src=x onerror=alert(1)><b>Ready</b>'
        );
        expect(status.childElementCount).toBe(0);

        renderer.setHint('<b>Controller hint</b>');
        expect(hint.hidden).toBe(false);
        expect(hint.textContent).toBe('<b>Controller hint</b>');
        expect(hint.childElementCount).toBe(0);
        renderer.setHint('');
        expect(hint.hidden).toBe(true);
        expect(hint.textContent).toBe('');

        renderer.setNotice('<script>alert(1)</script>');
        expect(notice.hidden).toBe(false);
        expect(notice.textContent).toBe('<script>alert(1)</script>');
        expect(notice.childElementCount).toBe(0);
        renderer.setNotice('');
        expect(notice.hidden).toBe(true);
        expect(notice.textContent).toBe('');

        renderer.setHidden(true);
        expect(screen.hidden).toBe(true);
        renderer.setHidden(false);
        expect(screen.hidden).toBe(false);
    });

    test('renders hero launch splash metadata, replaces or clears it, and fades smoothly on hide', () => {
        const screen = mount('screen');
        const status = mount('status');

        mount('hint');
        mount('streamNotice');

        const renderer = createScreenRenderer(document);
        const art = 'data:image/png;base64,iVBORw0KGgo=';

        renderer.setApp({
            artDataUrl: art,
            badge: 'STEAM',
            subtitle: '4K \u00b7 60 Hz \u00b7 HDR10',
            title: 'Hades II'
        });

        expect(screen.classList.contains('hasHero')).toBe(true);
        expect(screen.firstElementChild?.className).toBe('heroSplash');

        const img = screen.querySelector('img.heroArt');

        expect(img?.getAttribute('alt')).toBe('');
        expect(img?.getAttribute('src')).toBe(art);
        expect(screen.querySelector('.heroBadge')?.textContent).toBe('STEAM');
        expect(screen.querySelector('.heroTitle')?.textContent).toBe(
            'Hades II'
        );
        expect(screen.querySelector('.heroSubtitle')?.textContent).toBe(
            '4K \u00b7 60 Hz \u00b7 HDR10'
        );
        expect(screen.querySelector('.heroScrim')).not.toBeNull();
        expect(status.textContent).toBe('');

        // Hiding while hero is visible triggers opacity fade and cleans up on transitionend.
        renderer.setHidden(true);
        expect(screen.hidden).toBe(true);
        expect(screen.classList.contains('heroFading')).toBe(true);
        screen.dispatchEvent(new Event('transitionend'));
        expect(screen.classList.contains('heroFading')).toBe(false);

        // Hiding again when already hidden does not re-trigger heroFading.
        renderer.setHidden(true);
        expect(screen.classList.contains('heroFading')).toBe(false);

        // Showing cancels an in-flight fade before transitionend fires.
        renderer.setHidden(false);
        renderer.setHidden(true);
        expect(screen.classList.contains('heroFading')).toBe(true);
        renderer.setHidden(false);
        expect(screen.classList.contains('heroFading')).toBe(false);

        // Replacing with title-only app omits artwork, badge and subtitle elements.
        renderer.setApp({
            artDataUrl: null,
            badge: null,
            subtitle: null,
            title: 'Balatro'
        });
        expect(screen.querySelectorAll('.heroSplash')).toHaveLength(1);
        expect(screen.querySelector('.heroArt')).toBeNull();
        expect(screen.querySelector('.heroBadge')).toBeNull();
        expect(screen.querySelector('.heroSubtitle')).toBeNull();
        expect(screen.querySelector('.heroTitle')?.textContent).toBe('Balatro');

        // Clearing app removes the hero splash and .hasHero class.
        renderer.setApp(null);
        expect(screen.classList.contains('hasHero')).toBe(false);
        expect(screen.querySelector('.heroSplash')).toBeNull();
    });

    test('removes heroArt on image decode error, clears heroFading via fallback timer and handles detached documents', () => {
        vi.useFakeTimers();

        try {
            const screen = mount('screen');

            mount('status');
            mount('hint');
            mount('streamNotice');

            const renderer = createScreenRenderer(document);

            renderer.setApp({
                artDataUrl: 'data:image/png;base64,AAAA',
                badge: null,
                subtitle: null,
                title: 'Broken Art'
            });

            const img = screen.querySelector('img.heroArt');

            expect(img).not.toBeNull();
            img?.dispatchEvent(new Event('error'));
            expect(screen.querySelector('img.heroArt')).toBeNull();

            // If transitionend never fires, the fallback timer still clears .heroFading.
            renderer.setHidden(true);
            expect(screen.classList.contains('heroFading')).toBe(true);
            vi.advanceTimersByTime(350);
            expect(screen.classList.contains('heroFading')).toBe(false);
        } finally {
            vi.useRealTimers();
        }

        // Detached document (defaultView === null) still fades and cleans up safely.
        const detached = document.implementation.createHTMLDocument('detached');
        const detachedScreen = detached.createElement('div');
        const detachedStatus = detached.createElement('div');
        const detachedHint = detached.createElement('div');
        const detachedNotice = detached.createElement('div');

        detachedScreen.id = 'screen';
        detachedStatus.id = 'status';
        detachedHint.id = 'hint';
        detachedNotice.id = 'streamNotice';
        detached.body.append(
            detachedScreen,
            detachedStatus,
            detachedHint,
            detachedNotice
        );

        const detachedRenderer = createScreenRenderer(detached);

        detachedRenderer.setApp({
            artDataUrl: null,
            badge: null,
            subtitle: null,
            title: 'Detached'
        });
        detachedRenderer.setHidden(true);
        expect(detachedScreen.classList.contains('heroFading')).toBe(true);
        detachedScreen.dispatchEvent(new Event('transitionend'));
        expect(detachedScreen.classList.contains('heroFading')).toBe(false);
    });
});
