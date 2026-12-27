// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { createFakeScope } from '../../test/fakeScope';
import { bootProbePage, type ProbePageScope } from '../probePage';

beforeEach(() => {
    document.body.replaceChildren();

    for (const id of ['status', 'rows', 'version']) {
        const node = document.createElement('div');

        node.id = id;
        document.body.append(node);
    }
});

describe('bootProbePage', () => {
    test('runs the probe, encodes the report with encodeUtf8 and navigates on valid LAN target', async () => {
        const navigations: string[] = [];
        const base = createFakeScope({
            CompressionStream: undefined,
            navigator: {
                hardwareConcurrency: 4,
                userAgent: 'CrKey'
            },
            requestAnimationFrame: (onFrame) => {
                onFrame(0);
                onFrame(3100);

                return 1;
            },
            setTimeout: (handler) => {
                handler();

                return 1;
            }
        });
        const scope: ProbePageScope = {
            ...base,
            location: {
                replace: (url: string): void => {
                    navigations.push(url);
                },
                search: '?device=tv&report=http%3A%2F%2F10.0.0.5%2Fresult'
            }
        };

        await bootProbePage(scope, document, '0.12.0', (text) =>
            new TextEncoder().encode(text)
        );

        expect(document.getElementById('version')?.textContent).toBe(
            'Dish Cast probe 0.12.0'
        );
        expect(navigations).toHaveLength(1);
        expect(navigations[0]).toMatch(
            /^http:\/\/10\.0\.0\.5\/result\?device=tv&f=json&d=/u
        );
    });

    test('shows a fatal status when booting the probe page throws unexpectedly', async () => {
        const base = createFakeScope();
        const scope: ProbePageScope = {
            ...base,
            location: {
                replace: () => undefined,
                get search(): string {
                    throw new Error('location unavailable');
                }
            }
        };

        await bootProbePage(scope, document, '0.12.0', (text) =>
            new TextEncoder().encode(text)
        );

        expect(document.getElementById('status')?.textContent).toBe(
            'The probe stopped: location unavailable'
        );
    });
});
