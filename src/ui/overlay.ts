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

interface OverlayRow<K extends 'div' | 'span'> {
    readonly container: HTMLDivElement;
    readonly els: HTMLElementTagNameMap[K][];
    readonly texts: string[];
}

interface MountedOverlay {
    readonly badges: OverlayRow<'span'>;
    readonly lines: OverlayRow<'div'>;
    readonly title: HTMLSpanElement;
    titleText: string;
}

interface OverlayDom {
    readonly doc: Document;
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
    const badgesEl = doc.createElement('div');
    const linesEl = doc.createElement('div');

    header.className = 'overlayHeader';
    title.className = 'overlayTitle';
    badgesEl.className = 'overlayBadges';
    linesEl.className = 'overlayLines';
    header.replaceChildren(title, badgesEl);
    dom.root.replaceChildren(header, linesEl);
    dom.mounted = {
        badges: { container: badgesEl, els: [], texts: [] },
        lines: { container: linesEl, els: [], texts: [] },
        title,
        titleText: ''
    };

    return dom.mounted;
}

/**
 * Reconcile one pooled HUD row with wanted texts without per-tick factory
 * closures, empty splice allocations or redundant DOM textContent reads.
 * @param doc - Active HTML document.
 * @param row - Mounted row container, node pool and cached text strings.
 * @param tag - Child element tag name.
 * @param className - Class name on newly created child elements.
 * @param values - Wanted texts in display order.
 */
function syncRow<K extends 'div' | 'span'>(
    doc: Document,
    row: OverlayRow<K>,
    tag: K,
    className: string,
    values: readonly string[]
): void {
    const { els, texts } = row;

    if (els.length > values.length) {
        for (const removed of els.splice(values.length)) {
            removed.remove();
        }

        texts.length = values.length;
    }

    let index = 0;

    for (const text of values) {
        let node = els[index];

        if (node === undefined) {
            node = doc.createElement(tag);
            node.className = className;
            els.push(node);
            row.container.append(node);
        }

        if (texts[index] !== text) {
            texts[index] = text;
            node.textContent = text;
        }

        index += 1;
    }
}

/**
 * Unmount the HUD and hide its container, short-circuiting when already hidden.
 * @param dom - Overlay DOM state.
 */
function hideOverlay(dom: OverlayDom): void {
    if (dom.mounted === null && dom.root.hidden === true) {
        return;
    }

    dom.mounted = null;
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
    const mounted = ensureMounted(dom);

    if (mounted.titleText !== model.title) {
        mounted.titleText = model.title;
        mounted.title.textContent = model.title;
    }

    syncRow(doc, mounted.badges, 'span', 'overlayBadge', model.badges);
    syncRow(doc, mounted.lines, 'div', 'overlayLine', model.lines);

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
        doc,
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
