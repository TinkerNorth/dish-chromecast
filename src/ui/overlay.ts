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

interface MountedOverlay {
    readonly badges: HTMLDivElement;
    readonly lines: HTMLDivElement;
    readonly title: HTMLSpanElement;
}

interface OverlayDom {
    readonly badgeEls: HTMLSpanElement[];
    readonly doc: Document;
    readonly lineEls: HTMLDivElement[];
    mounted: MountedOverlay | null;
    readonly root: HTMLElement;
}

/**
 * Mount the HUD header, title, badge row and line list once, reusing them on
 * later refreshes.
 * @param dom - Overlay DOM state.
 * @returns The mounted HUD nodes.
 */
function ensureMounted(dom: OverlayDom): MountedOverlay {
    if (dom.mounted !== null) {
        return dom.mounted;
    }

    const { doc } = dom;
    const header = doc.createElement('div');
    const title = doc.createElement('span');
    const badges = doc.createElement('div');
    const lines = doc.createElement('div');

    header.className = 'overlayHeader';
    title.className = 'overlayTitle';
    badges.className = 'overlayBadges';
    lines.className = 'overlayLines';
    header.replaceChildren(title, badges);
    dom.root.replaceChildren(header, lines);
    dom.badgeEls.length = 0;
    dom.lineEls.length = 0;
    dom.mounted = { badges, lines, title };

    return dom.mounted;
}

/**
 * Reconcile a pooled list of text nodes with the wanted texts, removing
 * surplus nodes, appending missing ones and writing only changed text.
 * @param container - Parent element of the pooled nodes.
 * @param pool - Mounted nodes in display order.
 * @param values - Wanted texts in display order.
 * @param createItem - Creates one empty node.
 */
function syncItems<T extends HTMLElement>(
    container: HTMLElement,
    pool: T[],
    values: readonly string[],
    createItem: () => T
): void {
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
}

/**
 * Create one element with a class name.
 * @param doc - Active HTML document.
 * @param tag - Element tag name.
 * @param className - Class to assign.
 * @returns The new element.
 */
function createClassed<K extends 'div' | 'span'>(
    doc: Document,
    tag: K,
    className: string
): HTMLElementTagNameMap[K] {
    const element = doc.createElement(tag);

    element.className = className;

    return element;
}

/**
 * Unmount the HUD and hide its container.
 * @param dom - Overlay DOM state.
 */
function hideOverlay(dom: OverlayDom): void {
    dom.mounted = null;
    dom.badgeEls.length = 0;
    dom.lineEls.length = 0;
    dom.root.hidden = true;
    dom.root.className = 'streamOverlay';
    dom.root.replaceChildren();
}

/**
 * Project one HUD view model onto the DOM, touching only what changed.
 * @param dom - Overlay DOM state.
 * @param model - HUD view model.
 */
function renderOverlay(dom: OverlayDom, model: OverlayDisplayModel): void {
    if (model.phase === 'hidden') {
        hideOverlay(dom);

        return;
    }

    const { doc, root } = dom;
    const { badges, lines, title } = ensureMounted(dom);

    if (title.textContent !== model.title) {
        title.textContent = model.title;
    }

    syncItems(badges, dom.badgeEls, model.badges, () =>
        createClassed(doc, 'span', 'overlayBadge')
    );
    syncItems(lines, dom.lineEls, model.lines, () =>
        createClassed(doc, 'div', 'overlayLine')
    );

    const nextClassName =
        model.phase === 'fading'
            ? 'streamOverlay overlayFading'
            : 'streamOverlay';

    if (root.className !== nextClassName) {
        root.className = nextClassName;
    }

    if (root.hidden !== false) {
        root.hidden = false;
    }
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

    if (root === null) {
        return Object.freeze({
            hide: (): void => undefined,
            render: (): void => undefined
        });
    }

    const dom: OverlayDom = {
        badgeEls: [],
        doc,
        lineEls: [],
        mounted: null,
        root
    };

    return Object.freeze({
        hide: (): void => {
            hideOverlay(dom);
        },
        render: (model: OverlayDisplayModel): void => {
            renderOverlay(dom, model);
        }
    });
}
