// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { createScreenRenderer } from '../screen';

beforeEach(() => {
    document.body.replaceChildren();
});

/**
 * Mount the specified subset of screen elements in the document body.
 * @param ids - Element ids to mount.
 */
function mountElements(ids: readonly ('rows' | 'status' | 'version')[]): void {
    const tags: Record<'rows' | 'status' | 'version', string> = {
        rows: 'ol',
        status: 'div',
        version: 'footer'
    };
    const nodes = ids.map((id) => {
        const element = document.createElement(tags[id]);

        element.id = id;

        return element;
    });

    document.body.replaceChildren(...nodes);
}

describe('createScreenRenderer', () => {
    test('throws when #status, #rows or #version is missing', () => {
        expect(() => createScreenRenderer(document)).toThrow(
            'the page has no #status element'
        );

        mountElements(['status']);
        expect(() => createScreenRenderer(document)).toThrow(
            'the page has no #rows element'
        );

        mountElements(['status', 'rows']);
        expect(() => createScreenRenderer(document)).toThrow(
            'the page has no #version element'
        );
    });

    test('returns a frozen renderer and writes status and version as plain text', () => {
        mountElements(['status', 'rows', 'version']);

        const renderer = createScreenRenderer(document);

        expect(Object.isFrozen(renderer)).toBe(true);

        renderer.setStatus('<img src=x onerror=alert(1)><b>Ready</b>');
        renderer.setVersion('<script>alert(1)</script>0.1.0');

        expect(document.getElementById('status')?.textContent).toBe(
            '<img src=x onerror=alert(1)><b>Ready</b>'
        );
        expect(document.querySelector('#status *')).toBeNull();
        expect(document.getElementById('version')?.textContent).toBe(
            '<script>alert(1)</script>0.1.0'
        );
        expect(document.querySelector('#version *')).toBeNull();
    });

    test('renders row labels and text safely, clears rows and allows re-adding rows', () => {
        mountElements(['status', 'rows', 'version']);

        const renderer = createScreenRenderer(document);

        renderer.addRow('<b>webCodecs</b>', '{available:true}');
        renderer.addRow('audio', '<script>x</script>');

        const readRows = (): [string, string][][] =>
            [...document.querySelectorAll('#rows > li.row')].map((row) =>
                [...row.children].map((cell) => [
                    cell.className,
                    cell.textContent
                ])
            );

        expect(readRows()).toEqual([
            [
                ['rowLabel', '<b>webCodecs</b>'],
                ['rowText', '{available:true}']
            ],
            [
                ['rowLabel', 'audio'],
                ['rowText', '<script>x</script>']
            ]
        ]);
        expect(document.querySelector('#rows b')).toBeNull();
        expect(document.querySelector('#rows script')).toBeNull();

        renderer.clearRows();
        expect(document.getElementById('rows')?.children).toHaveLength(0);

        renderer.addRow('screen', '[1920,1080]');
        expect(readRows()).toEqual([
            [
                ['rowLabel', 'screen'],
                ['rowText', '[1920,1080]']
            ]
        ]);
    });

    test('lays #screen out as a report or not when present and is a safe no-op when absent', () => {
        mountElements(['status', 'rows', 'version']);

        const withoutScreen = createScreenRenderer(document);

        expect(() => {
            withoutScreen.setReport(true);
        }).not.toThrow();

        const screen = document.createElement('main');

        screen.id = 'screen';
        screen.className = 'screen';
        document.body.prepend(screen);

        const withScreen = createScreenRenderer(document);

        withScreen.setReport(true);
        withScreen.setReport(true);
        expect(screen.className).toBe('screen report');

        withScreen.setReport(false);
        expect(screen.className).toBe('screen');
    });

    test('toggles #screen hidden state when present and is a safe no-op when absent', () => {
        mountElements(['status', 'rows', 'version']);

        const withoutScreen = createScreenRenderer(document);

        expect(() => {
            withoutScreen.setHidden(true);
            withoutScreen.setHidden(false);
        }).not.toThrow();

        const screen = document.createElement('main');

        screen.id = 'screen';
        document.body.prepend(screen);

        const withScreen = createScreenRenderer(document);

        withScreen.setHidden(true);
        expect(screen.hidden).toBe(true);

        withScreen.setHidden(false);
        expect(screen.hidden).toBe(false);
    });
});
