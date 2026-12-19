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
 * Silently no-ops when #streamOverlay is absent (such as on probe.html).
 * @param doc - Active HTML document.
 * @returns Frozen OverlayRenderer.
 */
export function createOverlayRenderer(doc: Document): OverlayRenderer {
    const root = doc.getElementById('streamOverlay');

    const hide = (): void => {
        if (root === null) {
            return;
        }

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

        const header = doc.createElement('div');
        const title = doc.createElement('span');

        header.className = 'overlayHeader';
        title.className = 'overlayTitle';
        title.textContent = model.title;

        const badges = doc.createElement('div');

        badges.className = 'overlayBadges';

        for (const text of model.badges) {
            const badge = doc.createElement('span');

            badge.className = 'overlayBadge';
            badge.textContent = text;
            badges.append(badge);
        }

        header.replaceChildren(title, badges);

        const lines = doc.createElement('div');

        lines.className = 'overlayLines';

        for (const text of model.lines) {
            const line = doc.createElement('div');

            line.className = 'overlayLine';
            line.textContent = text;
            lines.append(line);
        }

        root.replaceChildren(header, lines);
        root.className =
            model.phase === 'fading'
                ? 'streamOverlay overlayFading'
                : 'streamOverlay';
        root.hidden = false;
    };

    return Object.freeze({ hide, render });
}
