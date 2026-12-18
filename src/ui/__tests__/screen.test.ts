// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { createScreenRenderer } from '../screen';

beforeEach(() => {
    document.body.replaceChildren();
});

/**
 * Add the elements the renderer writes to.
 */
function mountScreen(): void {
    const status = document.createElement('div');
    const rows = document.createElement('ol');
    const version = document.createElement('footer');

    status.id = 'status';
    rows.id = 'rows';
    version.id = 'version';
    document.body.replaceChildren(status, rows, version);
}

describe('createScreenRenderer', () => {
    test('needs the status, rows and version elements', () => {
        expect(() => createScreenRenderer(document)).toThrow(
            'the page has no #status element'
        );
    });

    test('writes status and version as text', () => {
        mountScreen();

        const renderer = createScreenRenderer(document);

        renderer.setStatus('<b>Ready</b>');
        renderer.setVersion('Satellite Cast receiver 0.1.0');

        expect(document.getElementById('status')?.textContent).toBe(
            '<b>Ready</b>'
        );
        expect(document.querySelector('#status b')).toBeNull();
        expect(document.getElementById('version')?.textContent).toBe(
            'Satellite Cast receiver 0.1.0'
        );
    });

    test('adds and clears rows', () => {
        mountScreen();

        const renderer = createScreenRenderer(document);

        renderer.addRow('webCodecs', '{available:true}');
        renderer.addRow('audio', '<i>x</i>');

        const rows = [...document.querySelectorAll('#rows > li.row')];

        expect(
            rows.map((row) =>
                [...row.children].map((cell) => [
                    cell.className,
                    cell.textContent
                ])
            )
        ).toEqual([
            [
                ['rowLabel', 'webCodecs'],
                ['rowText', '{available:true}']
            ],
            [
                ['rowLabel', 'audio'],
                ['rowText', '<i>x</i>']
            ]
        ]);

        renderer.clearRows();

        expect(document.getElementById('rows')?.children).toHaveLength(0);
    });
});
