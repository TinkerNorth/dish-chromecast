const HERO_FADE_FALLBACK_MS = 350;
const ONCE = { once: true } as const;

export interface ScreenHeroApp {
    readonly artDataUrl: string | null;
    readonly badge: string | null;
    readonly subtitle: string | null;
    readonly title: string;
}

export interface ScreenRenderer {
    readonly setApp: (app: ScreenHeroApp | null) => void;
    readonly setHidden: (hidden: boolean) => void;
    readonly setHint: (text: string) => void;
    readonly setNotice: (text: string) => void;
    readonly setStatus: (text: string) => void;
}

/**
 * Find an element the page must have.
 * @param doc - The page document.
 * @param id - Element id.
 * @returns The element.
 */
export function requireElement(doc: Document, id: string): HTMLElement {
    const element = doc.getElementById(id);

    if (element === null) {
        throw new Error(`missing #${id}`);
    }

    return element;
}

/**
 * Build the single hero splash container holding optional artwork, scrim and
 * text metadata.
 * @param doc - Page document.
 * @param app - Validated hero launch metadata.
 * @returns Mounted .heroSplash element.
 */
function buildHeroSplash(doc: Document, app: ScreenHeroApp): HTMLDivElement {
    const el = <K extends 'div' | 'img' | 'span'>(
        tag: K,
        className: string,
        text?: string
    ): HTMLElementTagNameMap[K] => {
        const node = doc.createElement(tag);

        node.className = className;

        if (text !== undefined) {
            node.textContent = text;
        }

        return node;
    };
    const splash = el('div', 'heroSplash');

    if (app.artDataUrl !== null) {
        const img = el('img', 'heroArt');

        img.alt = '';
        img.addEventListener(
            'error',
            () => {
                img.remove();
            },
            ONCE
        );
        img.src = app.artDataUrl;
        splash.append(img);
    }

    const meta = el('div', 'heroMeta');

    if (app.badge !== null) {
        meta.append(el('span', 'heroBadge', app.badge));
    }

    meta.append(el('div', 'heroTitle', app.title));

    if (app.subtitle !== null) {
        meta.append(el('div', 'heroSubtitle', app.subtitle));
    }

    splash.append(el('div', 'heroScrim'), meta);

    return splash;
}

/**
 * Create the renderer for the receiver's screen: the glyph, which is in the
 * page, the status line and the optional sender-pushed hero launch splash.
 * Text is only ever set through textContent.
 * @param doc - The page document.
 * @returns Frozen ScreenRenderer.
 */
export function createScreenRenderer(doc: Document): ScreenRenderer {
    const screen = requireElement(doc, 'screen');
    const status = requireElement(doc, 'status');
    const hint = requireElement(doc, 'hint');
    const notice = requireElement(doc, 'streamNotice');
    let hero: HTMLDivElement | null = null;
    let stopFade: (() => void) | null = null;

    const clearFade = (): void => {
        if (stopFade !== null) {
            stopFade();
            stopFade = null;
        }

        screen.classList.remove('heroFading');
    };

    return Object.freeze({
        setApp: (app: ScreenHeroApp | null): void => {
            clearFade();

            if (hero !== null) {
                hero.remove();
            }

            hero = app === null ? null : buildHeroSplash(doc, app);
            screen.classList.toggle('hasHero', hero !== null);

            if (hero !== null) {
                screen.prepend(hero);
            }
        },
        setHidden: (hidden: boolean): void => {
            clearFade();

            if (hidden && hero !== null && screen.hidden === false) {
                const view = doc.defaultView;
                const timerId =
                    view === null
                        ? undefined
                        : view.setTimeout(clearFade, HERO_FADE_FALLBACK_MS);

                screen.addEventListener('transitionend', clearFade, ONCE);
                stopFade = (): void => {
                    screen.removeEventListener('transitionend', clearFade);

                    if (view !== null) {
                        view.clearTimeout(timerId);
                    }
                };
                screen.classList.add('heroFading');
            }

            screen.hidden = hidden;
        },
        setHint: (text: string): void => {
            hint.hidden = text.length === 0;
            hint.textContent = text;
        },
        setNotice: (text: string): void => {
            notice.hidden = text.length === 0;
            notice.textContent = text;
        },
        setStatus: (text: string): void => {
            status.textContent = text;
        }
    });
}
