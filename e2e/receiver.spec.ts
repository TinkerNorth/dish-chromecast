import { expect, test, type Page } from '@playwright/test';
import { NORTHERN_LIGHT_NAMESPACE } from '../src/domain/protocol';
import { SECTION_NAMES } from '../src/domain/report';
import { SENDER_GRACE_MS } from '../src/domain/senderPresence';
import {
    attachPageGuards,
    CAF_SDK_URL,
    CAF_STUB,
    readReportSections,
    startServer,
    type PageGuards,
    type TestServer
} from './support/server';

const CAF_MAX_MESSAGE_BYTES = 65_536;

interface ExpectedCapabilities {
    readonly capabilities: SentMessage | undefined;
    readonly requestId: string;
    readonly senderId: string;
}

interface ListenerCounts {
    readonly custom: number;
    readonly system: number;
}

interface SentMessage {
    readonly message: Readonly<Record<string, unknown>>;
    readonly namespace: string;
    readonly senderId: string;
}

interface TestCast {
    readonly deliver: (
        namespace: string,
        senderId: string,
        data: unknown
    ) => void;
    readonly emit: (
        type: string,
        fields: Readonly<Record<string, unknown>>
    ) => void;
    readonly listenerAddedAfterStart: () => boolean;
    readonly listenerCounts: () => ListenerCounts;
    readonly sent: () => SentMessage[];
    readonly setSenders: (ids: string[]) => void;
    readonly started: () => unknown;
    readonly stops: () => number;
}

declare global {
    interface Window {
        __testCast?: TestCast;
    }
}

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
 * Verify that a capability report contains every expected section with ok: true.
 * @param report - Capability report from a CAPABILITIES message.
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

test.beforeAll(async () => {
    server = await startServer();
});

test.afterAll(async () => {
    if (server !== undefined) {
        await server.close();
    }
});

/**
 * Open the built receiver with the CAF stub in place of Google's script and
 * attach page guards allowing only the stubbed CAF SDK origin.
 * @param page - Playwright page.
 * @returns Page guards attached before navigation.
 */
async function openReceiver(page: Page): Promise<PageGuards> {
    const { baseUrl } = activeServer();
    const guards = attachPageGuards(page, baseUrl, [CAF_SDK_URL]);
    let cafRequested = false;

    await page.route(CAF_SDK_URL, async (route) => {
        cafRequested = true;
        expect(route.request().headers()['referer']).toBeUndefined();
        await route.fulfill({
            body: CAF_STUB,
            contentType: 'application/javascript'
        });
    });
    await page.goto(`${baseUrl}/index.html`);
    await page.waitForFunction(
        () =>
            window.__testCast !== undefined &&
            window.__testCast.started() !== null
    );
    expect(cafRequested).toBe(true);

    return guards;
}

/**
 * Read what the receiver sent so far.
 * @param page - Playwright page.
 * @returns The sent messages.
 */
async function sentMessages(page: Page): Promise<SentMessage[]> {
    return page.evaluate(() => window.__testCast?.sent() ?? []);
}

test('starts CAF on the Northern Light namespace before start, registers listeners first and shows Ready', async ({
    page
}) => {
    const guards = await openReceiver(page);
    const csp = await page
        .locator('meta[http-equiv="Content-Security-Policy"]')
        .getAttribute('content');

    expect(csp).not.toBeNull();
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self' https://www.gstatic.com");

    expect(await page.evaluate(() => window.__testCast?.started())).toEqual({
        customNamespaces: { [NORTHERN_LIGHT_NAMESPACE]: 'json' },
        disableIdleTimeout: true,
        skipPlayersLoad: true
    });
    expect(
        await page.evaluate(() => window.__testCast?.listenerAddedAfterStart())
    ).toBe(false);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 1,
        system: 4
    });

    await page.evaluate(() => {
        window.__testCast?.emit('ready', {});
    });

    await expect(page.locator('#status')).toHaveText('Ready');
    await expect(page.locator('#version')).toHaveText(
        /^Northern Light Cast receiver \d+\.\d+\.\d+/u
    );
    guards.assertClean();
});

test('answers PING and overlapping PROBE requests from two senders within CAF payload limits', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.setSenders(['sender-1', 'sender-2']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'ping-1',
            type: 'PING'
        });
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'probe-1',
            type: 'PROBE'
        });
        window.__testCast?.deliver(namespace, 'sender-2', {
            requestId: 'probe-2',
            type: 'PROBE'
        });
    }, NORTHERN_LIGHT_NAMESPACE);

    await expect
        .poll(async () => (await sentMessages(page)).length, {
            timeout: 25_000
        })
        .toBe(3);

    const messages = await sentMessages(page);
    const [status] = messages;
    const firstCapabilities = messages.find(
        (entry) =>
            entry.senderId === 'sender-1' &&
            entry.message['type'] === 'CAPABILITIES'
    );
    const secondCapabilities = messages.find(
        (entry) =>
            entry.senderId === 'sender-2' &&
            entry.message['type'] === 'CAPABILITIES'
    );

    expect(status).toMatchObject({
        message: { phase: 'ready', requestId: 'ping-1', type: 'STATUS' },
        namespace: NORTHERN_LIGHT_NAMESPACE,
        senderId: 'sender-1'
    });
    expect(firstCapabilities).toBeDefined();
    expect(secondCapabilities).toBeDefined();
    expect(firstCapabilities?.message['report']).toEqual(
        secondCapabilities?.message['report']
    );

    const expectedCapabilities: readonly ExpectedCapabilities[] = [
        {
            capabilities: firstCapabilities,
            requestId: 'probe-1',
            senderId: 'sender-1'
        },
        {
            capabilities: secondCapabilities,
            requestId: 'probe-2',
            senderId: 'sender-2'
        }
    ];

    for (const { capabilities, requestId, senderId } of expectedCapabilities) {
        expect(capabilities).toMatchObject({
            message: {
                report: {
                    schema: 1,
                    sections: {
                        identity: { ok: true, value: { secureContext: true } },
                        webCodecs: { ok: true, value: { available: true } }
                    }
                },
                requestId,
                type: 'CAPABILITIES'
            },
            namespace: NORTHERN_LIGHT_NAMESPACE,
            senderId
        });

        if (capabilities !== undefined) {
            const payloadBytes = Buffer.byteLength(
                JSON.stringify(capabilities.message),
                'utf8'
            );

            expect(payloadBytes).toBeLessThan(CAF_MAX_MESSAGE_BYTES);
            assertAllSectionsOk(capabilities.message['report']);
        }
    }

    await expect(page.locator('#rows > li')).toHaveCount(SECTION_NAMES.length);
    await expect(page.locator('#status')).toHaveText('Ready');
    guards.assertClean();
});

test('refuses an unknown message, stops on STOP and unregisters all listeners', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.deliver(namespace, 'sender-1', { type: 'PLAY' });
        window.__testCast?.deliver(namespace, 'sender-1', { type: 'STOP' });
    }, NORTHERN_LIGHT_NAMESPACE);

    expect((await sentMessages(page)).map((sent) => sent.message)).toEqual([
        { message: 'unknown message type', requestId: null, type: 'ERROR' }
    ]);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('closes immediately when the last sender leaves on purpose even if still in getSenders', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate(() => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.emit('senderdisconnected', {
            reason: 'requested_by_sender',
            senderId: 'sender-1'
        });
    });

    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('waits the grace period on unexpected disconnect, cancels on reconnect and closes on expiry', async ({
    page
}) => {
    const initialTime = 1_700_000_000_000;

    await page.clock.install({ time: initialTime });

    const guards = await openReceiver(page);

    await page.clock.pauseAt(initialTime + 3_600_000);
    await page.evaluate(() => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.setSenders([]);
        window.__testCast?.emit('senderdisconnected', {
            reason: 'unknown',
            senderId: 'sender-1'
        });
    });

    await page.clock.runFor(SENDER_GRACE_MS - 1);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);

    await page.evaluate(() => {
        window.__testCast?.setSenders(['sender-2']);
        window.__testCast?.emit('senderconnected', { senderId: 'sender-2' });
    });

    await page.clock.runFor(SENDER_GRACE_MS * 2);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);

    await page.evaluate(() => {
        window.__testCast?.setSenders([]);
        window.__testCast?.emit('senderdisconnected', {
            reason: 'unknown',
            senderId: 'sender-2'
        });
    });

    await page.clock.runFor(SENDER_GRACE_MS - 1);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);

    await page.clock.runFor(1);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('unregisters all listeners on SHUTDOWN', async ({ page }) => {
    const guards = await openReceiver(page);

    await page.evaluate(() => {
        window.__testCast?.emit('shutdown', {});
    });

    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('unregisters all listeners on pagehide', async ({ page }) => {
    const guards = await openReceiver(page);

    await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
    });

    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('displays version and failure status without uncaught page errors when CAF SDK fails to load', async ({
    page
}) => {
    const { baseUrl } = activeServer();
    const guards = attachPageGuards(page, baseUrl, [CAF_SDK_URL]);

    await page.route(CAF_SDK_URL, async (route) => {
        await route.abort();
    });
    await page.goto(`${baseUrl}/index.html`);

    await expect(page.locator('#version')).toHaveText(
        /^Northern Light Cast receiver \d+\.\d+\.\d+/u
    );
    await expect(page.locator('#status')).toHaveText(
        'Receiver failed to start: Cast receiver framework did not load'
    );
    guards.assertClean({
        allowedConsoleErrorPrefixes: ['Failed to load resource:']
    });
});
