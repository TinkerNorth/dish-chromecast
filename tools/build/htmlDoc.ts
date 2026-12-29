import {
    HTMLSerializer,
    Node,
    Window,
    type Document,
    type Element
} from 'happy-dom';

/** Bitmask flag indicating a node follows another in document order. */
export const DOCUMENT_POSITION_FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;

const PARSER_WINDOW = new Window({
    settings: {
        disableJavaScriptFileLoading: true,
        enableCSSFileLoading: false,
        enableJavaScriptEvaluation: false
    }
});

const HTML_PARSER = new PARSER_WINDOW.DOMParser();
const HTML_SERIALIZER = new HTMLSerializer();

/**
 * Parse an HTML string into a detached happy-dom document without loading
 * external stylesheets or executing scripts.
 * @param html - HTML document text.
 * @returns Parsed DOM document.
 */
export function parseHtmlDocument(html: string): Document {
    return HTML_PARSER.parseFromString(html, 'text/html');
}

/**
 * Parse an HTML string, allow a callback to mutate the DOM, and serialize the
 * document back to HTML only when the callback reports a change.
 * @param html - HTML document text.
 * @param mutate - Callback returning true when the document was modified.
 * @returns Updated serialized HTML, or the original HTML when unchanged.
 */
export function transformHtmlDocument(
    html: string,
    mutate: (document: Document) => boolean
): string {
    const document = parseHtmlDocument(html);

    return mutate(document)
        ? HTML_SERIALIZER.serializeToString(document)
        : html;
}

/**
 * Find the first `<meta>` element declaring a Content-Security-Policy header
 * (case-insensitive on `http-equiv`).
 * @param document - Parsed HTML document.
 * @returns Matching meta element, or null when absent.
 */
export function findCspMetaElement(document: Document): Element | null {
    for (const meta of document.querySelectorAll('meta')) {
        if (
            meta.getAttribute('http-equiv')?.toLowerCase() ===
            'content-security-policy'
        ) {
            return meta;
        }
    }

    return null;
}
