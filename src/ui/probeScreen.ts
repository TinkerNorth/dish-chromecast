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
        throw new Error(`missing #${id}`);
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

    const span = (className: string, text: string): HTMLSpanElement => {
        const el = doc.createElement('span');

        el.className = className;
        el.textContent = text;

        return el;
    };

    return Object.freeze({
        addRow: (label: string, text: string): void => {
            const row = doc.createElement('li');

            row.className = 'row';
            row.replaceChildren(span('rowLabel', label), span('rowText', text));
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
