import { expect, test, type Page } from '@playwright/test';
import { SECTION_NAMES } from '../src/domain/report';
import {
    attachPageGuards,
    readReportSections,
    startServer,
    type TestServer
} from './support/server';

const MAX_COMPRESSED_REPORT_URL_LENGTH = 4_096;

let server: TestServer | undefined;

/**
 * Return the started test server, throwing if beforeAll did not complete.
 * @returns The running test server.
 */
function activeServer(): TestServer {
    if (server === undefined) {
        throw new Error('Test server was not started');
    }

    return server;
}

/**
 * Verify that a decoded capability report contains every expected section with ok: true.
 * @param report - Decoded capability report payload.
 */
function assertAllSectionsOk(report: unknown): void {
    const sections = readReportSections(report);

    expect(sections).not.toBeNull();

    if (sections === null) {
        return;
    }

    expect(Object.keys(sections).sort()).toEqual([...SECTION_NAMES].sort());
    expect(
        Object.entries(sections)
            .filter(([, outcome]) => !outcome.ok)
            .map(([name, outcome]) => `${name}: ${String(outcome.error)}`)
    ).toEqual([]);
}

/**
 * Verify that no rendered probe row reported an error outcome.
 * @param page - Playwright page displaying probe rows.
 */
async function assertNoErrorRows(page: Page): Promise<void> {
    const rowTexts = await page.locator('#rows .rowText').allTextContents();

    expect(rowTexts.filter((text) => text.startsWith('error:'))).toEqual([]);
}

test.beforeAll(async () => {
    server = await startServer();
});

test.afterAll(async () => {
    if (server !== undefined) {
        await server.close();
    }
});

test.beforeEach(() => {
    activeServer().reports.length = 0;
});

test('delivers a zlib-compressed report to the LAN address by navigation without a referer', async ({
    page
}) => {
    const { baseUrl, reports } = activeServer();
    const guards = attachPageGuards(page, baseUrl, []);
    const report = encodeURIComponent(`${baseUrl}/result`);

    await page.goto(`${baseUrl}/probe.html?device=e2e&report=${report}`);

    await expect.poll(() => reports.length, { timeout: 25_000 }).toBe(1);
    await expect(page.locator('body')).toContainText('Report received');

    const [received] = reports;

    expect(received?.device).toBe('e2e');
    expect(received?.format).toBe('zlib');
    expect(received?.queryOrder).toEqual(['device', 'f', 'd']);
    expect(received?.referer).toBeNull();
    expect(received?.urlLength ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
        MAX_COMPRESSED_REPORT_URL_LENGTH
    );
    expect(received?.report).toMatchObject({
        schema: 1,
        sections: {
            identity: { ok: true, value: { secureContext: true } },
            webCodecs: { ok: true, value: { available: true } }
        }
    });
    assertAllSectionsOk(received?.report);
    guards.assertClean();
});

test('delivers an uncompressed json report when CompressionStream is absent', async ({
    page
}) => {
    const { baseUrl, reports } = activeServer();
    const guards = attachPageGuards(page, baseUrl, []);
    const report = encodeURIComponent(`${baseUrl}/result`);

    await page.addInitScript(() => {
        Reflect.deleteProperty(window, 'CompressionStream');
    });
    await page.goto(`${baseUrl}/probe.html?device=e2e-plain&report=${report}`);

    await expect.poll(() => reports.length, { timeout: 25_000 }).toBe(1);
    await expect(page.locator('body')).toContainText('Report received');

    const [received] = reports;

    expect(received?.device).toBe('e2e-plain');
    expect(received?.format).toBe('json');
    expect(received?.queryOrder).toEqual(['device', 'f', 'd']);
    expect(received?.referer).toBeNull();
    expect(received?.report).toMatchObject({
        schema: 1,
        sections: {
            identity: { ok: true, value: { secureContext: true } },
            webCodecs: { ok: true, value: { available: true } }
        }
    });
    assertAllSectionsOk(received?.report);
    guards.assertClean();
});

test('stays on screen without a report address and fits all rows without clipping at 1280x720', async ({
    page
}) => {
    const { baseUrl, reports } = activeServer();
    const guards = attachPageGuards(page, baseUrl, []);

    await page.goto(`${baseUrl}/probe.html?device=screen-only`);

    await expect(page.locator('#status')).toHaveText(
        'Done. No report address was given, so the results stay on this screen.',
        { timeout: 25_000 }
    );
    await expect(page.locator('#version')).toHaveText(
        /^Dish Cast probe \d+\.\d+\.\d+/u
    );
    await expect(page.locator('#rows > li')).toHaveCount(SECTION_NAMES.length);
    await assertNoErrorRows(page);

    const csp = await page
        .locator('meta[http-equiv="Content-Security-Policy"]')
        .getAttribute('content');

    expect(csp).not.toBeNull();
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("connect-src 'self'");

    const rowsMetrics = await page.locator('#rows').evaluate((element) => ({
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight
    }));

    expect(rowsMetrics.clientHeight).toBeGreaterThan(0);
    expect(rowsMetrics.scrollHeight).toBeLessThanOrEqual(
        rowsMetrics.clientHeight
    );
    expect(reports).toHaveLength(0);
    guards.assertClean();
});

test('refuses a non-LAN report address, stays on baseUrl and shows all rows', async ({
    page
}) => {
    const { baseUrl, reports } = activeServer();
    const guards = attachPageGuards(page, baseUrl, []);
    const report = encodeURIComponent('http://example.com/result');

    await page.goto(`${baseUrl}/probe.html?device=e2e&report=${report}`);

    await expect(page.locator('#status')).toHaveText(
        'Done. The report address was refused: it must be a private IPv4 address.',
        { timeout: 25_000 }
    );
    await expect(page.locator('#rows > li')).toHaveCount(SECTION_NAMES.length);
    await assertNoErrorRows(page);
    expect(page.url().startsWith(baseUrl)).toBe(true);
    expect(reports).toHaveLength(0);
    guards.assertClean();
});
