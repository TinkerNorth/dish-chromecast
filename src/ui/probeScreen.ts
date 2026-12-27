export interface ProbeScreenRenderer {
    readonly addRow: (label: string, text: string) => void;
    readonly setStatus: (text: string) => void;
    readonly setVersion: (text: string) => void;
}

/**
 * Find a required probe page element by id.
 * @param doc - Page document.
 * @param id - Element id.
 * @returns Found element.
 */
function findEl(doc: Document, id: string): HTMLElement {
    const element = doc.getElementById(id);

    if (element === null) {
        throw new Error(`the page has no #${id} element`);
    }

    return element;
}

/**
 * Create the renderer for the probe page's report. Text is only ever set
 * through textContent.
 * @param doc - The page document.
 * @returns Frozen ProbeScreenRenderer.
 */
export function createProbeScreenRenderer(doc: Document): ProbeScreenRenderer {
    const status = findEl(doc, 'status');
    const rows = findEl(doc, 'rows');
    const version = findEl(doc, 'version');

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
        setStatus: (text: string): void => {
            status.textContent = text;
        },
        setVersion: (text: string): void => {
            version.textContent = text;
        }
    });
}
