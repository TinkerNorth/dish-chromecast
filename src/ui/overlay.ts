export type OverlayDisplayPhase = 'fading' | 'hidden' | 'visible';

export interface OverlayDisplayModel {
    readonly badges: readonly string[];
    readonly lines: readonly string[];
    readonly phase: OverlayDisplayPhase;
    readonly title: string;
}

export interface OverlayRenderer {
    readonly hide: () => void;
    readonly render: (model: OverlayDisplayModel) => void;
}

/**
 * Create a text-only DOM projector for the on-screen stream stats HUD.
 * Reuses mounted DOM nodes across refreshes and only writes changed text or
 * attributes so steady-state 2 Hz HUD updates avoid DOM node churn.
 * Silently no-ops when #streamOverlay is absent (such as on probe.html).
 * @param doc - Active HTML document.
 * @returns Frozen OverlayRenderer.
 */
export function createOverlayRenderer(doc: Document): OverlayRenderer {
    const root = doc.getElementById('streamOverlay');
    const badgeEls: HTMLSpanElement[] = [];
    const lineEls: HTMLDivElement[] = [];
    let mounted: {
        readonly badges: HTMLDivElement;
        readonly lines: HTMLDivElement;
        readonly title: HTMLSpanElement;
    } | null = null;

    const ensureMounted = (
        container: HTMLElement
    ): {
        readonly badges: HTMLDivElement;
        readonly lines: HTMLDivElement;
        readonly title: HTMLSpanElement;
    } => {
        if (mounted !== null) {
            return mounted;
        }

        const header = doc.createElement('div');
        const title = doc.createElement('span');
        const badges = doc.createElement('div');
        const lines = doc.createElement('div');

        header.className = 'overlayHeader';
        title.className = 'overlayTitle';
        badges.className = 'overlayBadges';
        lines.className = 'overlayLines';
        header.replaceChildren(title, badges);
        container.replaceChildren(header, lines);
        badgeEls.length = 0;
        lineEls.length = 0;
        mounted = { badges, lines, title };

        return mounted;
    };

    const syncItems = <T extends HTMLElement>(
        container: HTMLElement,
        pool: T[],
        values: readonly string[],
        createItem: () => T
    ): void => {
        for (const removed of pool.splice(values.length)) {
            removed.remove();
        }

        let index = 0;

        for (const text of values) {
            let node = pool[index];

            if (node === undefined) {
                node = createItem();
                pool.push(node);
                container.append(node);
            }

            if (node.textContent !== text) {
                node.textContent = text;
            }

            index += 1;
        }
    };

    const hide = (): void => {
        if (root === null) {
            return;
        }

        mounted = null;
        badgeEls.length = 0;
        lineEls.length = 0;
        root.hidden = true;
        root.className = 'streamOverlay';
        root.replaceChildren();
    };

    const render = (model: OverlayDisplayModel): void => {
        if (root === null) {
            return;
        }

        if (model.phase === 'hidden') {
            hide();

            return;
        }

        const { badges, lines, title } = ensureMounted(root);

        if (title.textContent !== model.title) {
            title.textContent = model.title;
        }

        syncItems(badges, badgeEls, model.badges, () => {
            const badge = doc.createElement('span');

            badge.className = 'overlayBadge';

            return badge;
        });
        syncItems(lines, lineEls, model.lines, () => {
            const line = doc.createElement('div');

            line.className = 'overlayLine';

            return line;
        });

        const nextClassName =
            model.phase === 'fading'
                ? 'streamOverlay overlayFading'
                : 'streamOverlay';

        if (root.className !== nextClassName) {
            root.className = nextClassName;
        }

        if (root.hidden) {
            root.hidden = false;
        }
    };

    return Object.freeze({ hide, render });
}
