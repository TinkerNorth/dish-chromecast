import { expect, test } from '@playwright/test';
import { startServer, type TestServer } from './support/server';

const SECTIONS = [
    'identity',
    'screen',
    'frameRate',
    'webCodecs',
    'mediaSource',
    'decodingInfo',
    'webRtc',
    'webGl',
    'audio',
    'video',
    'apis'
];

let server: TestServer;

test.beforeAll(async () => {
    server = await startServer();
});

test.afterAll(async () => {
    await server.close();
});

test.beforeEach(() => {
    server.reports.length = 0;
});

test('delivers the report to the LAN address by navigation', async ({
    page
}) => {
    const report = encodeURIComponent(`${server.baseUrl}/result`);

    await page.goto(`${server.baseUrl}/probe.html?device=e2e&report=${report}`);

    await expect.poll(() => server.reports.length, { timeout: 25_000 }).toBe(1);
    await expect(page.locator('body')).toContainText('Report received');

    const [received] = server.reports;

    expect(received?.device).toBe('e2e');
    expect(received?.format).toBe('zlib');
    expect(received?.report).toMatchObject({
        schema: 1,
        sections: {
            identity: { ok: true, value: { secureContext: true } },
            webCodecs: { ok: true, value: { available: true } }
        }
    });

    const sections = (
        received?.report as {
            sections: Record<string, { error?: string; ok: boolean }>;
        }
    ).sections;

    expect(Object.keys(sections)).toEqual(SECTIONS);
    expect(
        Object.entries(sections)
            .filter(([, outcome]) => !outcome.ok)
            .map(([name, outcome]) => `${name}: ${String(outcome.error)}`)
    ).toEqual([]);
});

test('keeps the results on screen when the address is outside the LAN', async ({
    page
}) => {
    const report = encodeURIComponent('http://203.0.113.9/result');

    await page.goto(`${server.baseUrl}/probe.html?device=e2e&report=${report}`);

    await expect(page.locator('#status')).toHaveText(
        'Done. The report address was refused: it must be a private IPv4 address.',
        { timeout: 25_000 }
    );
    await expect(page.locator('#rows > li')).toHaveCount(11);
    expect(server.reports).toHaveLength(0);
});
