export interface ScreenRenderer {
    readonly addRow: (label: string, text: string) => void;
    readonly clearRows: () => void;
    readonly setHidden: (hidden: boolean) => void;
    readonly setReport: (report: boolean) => void;
    readonly setStatus: (text: string) => void;
    readonly setVersion: (text: string) => void;
}

/**
 * Find an element the page must have.
 * @param doc - The page document.
 * @param id - Element id.
 * @returns The element.
 */
function requireElement(doc: Document, id: string): HTMLElement {
    const element = doc.getElementById(id);

    if (element === null) {
        throw new Error(`the page has no #${id} element`);
    }

    return element;
}

/**
 * Create the renderer for the receiver and probe screens. The receiver's
 * screen is the glyph and the status line, or a probe's report. Text is only
 * ever set through textContent.
 * @param doc - The page document.
 * @returns Frozen ScreenRenderer.
 */
export function createScreenRenderer(doc: Document): ScreenRenderer {
    const screen = doc.getElementById('screen');
    const status = requireElement(doc, 'status');
    const rows = requireElement(doc, 'rows');
    const version = requireElement(doc, 'version');

    return Object.freeze({
        addRow: (label: string, text: string): void => {
            const row = doc.createElement('li');
            const labelCell = doc.createElement('span');
            const textCell = doc.createElement('span');

            row.className = 'row';
            labelCell.className = 'rowLabel';
            labelCell.textContent = label;
            textCell.className = 'rowText';
            textCell.textContent = text;
            row.replaceChildren(labelCell, textCell);
            rows.append(row);
        },
        clearRows: (): void => {
            rows.replaceChildren();
        },
        setHidden: (hidden: boolean): void => {
            if (screen !== null) {
                screen.hidden = hidden;
            }
        },
        setReport: (report: boolean): void => {
            screen?.classList.toggle('report', report);
        },
        setStatus: (text: string): void => {
            status.textContent = text;
        },
        setVersion: (text: string): void => {
            version.textContent = text;
        }
    });
}
