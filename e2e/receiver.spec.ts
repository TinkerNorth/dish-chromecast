import { expect, test, type Page } from '@playwright/test';
import {
    CAF_SDK_URL,
    CAF_STUB,
    startServer,
    type TestServer
} from './support/server';

const NAMESPACE = 'urn:x-cast:com.tinkernorth.satellite';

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

let server: TestServer;

test.beforeAll(async () => {
    server = await startServer();
});

test.afterAll(async () => {
    await server.close();
});

/**
 * Open the built receiver with the CAF stub in place of Google's script.
 * @param page - Playwright page.
 * @returns Requests that left the test server, other than the stubbed CAF script.
 */
async function openReceiver(page: Page): Promise<string[]> {
    const external: string[] = [];

    page.on('request', (request) => {
        const url = request.url();

        if (!url.startsWith(server.baseUrl) && url !== CAF_SDK_URL) {
            external.push(url);
        }
    });
    await page.route(CAF_SDK_URL, async (route) => {
        await route.fulfill({
            body: CAF_STUB,
            contentType: 'application/javascript'
        });
    });
    await page.goto(`${server.baseUrl}/index.html`);
    await page.waitForFunction(() => window.__testCast?.started() !== null);

    return external;
}

/**
 * Read what the receiver sent so far.
 * @param page - Playwright page.
 * @returns The sent messages.
 */
async function sentMessages(page: Page): Promise<SentMessage[]> {
    return page.evaluate(() => window.__testCast?.sent() ?? []);
}

test('starts CAF on the Satellite namespace and shows Ready', async ({
    page
}) => {
    const external = await openReceiver(page);

    expect(await page.evaluate(() => window.__testCast?.started())).toEqual({
        customNamespaces: { [NAMESPACE]: 'JSON' },
        disableIdleTimeout: true
    });

    await page.evaluate(() => {
        window.__testCast?.emit('ready', {});
    });

    await expect(page.locator('#status')).toHaveText('Ready');
    await expect(page.locator('#version')).toHaveText(
        /^Satellite Cast receiver \d+\.\d+\.\d+/u
    );
    expect(external).toEqual([]);
});

test('answers PING and PROBE over the namespace', async ({ page }) => {
    await openReceiver(page);
    await page.evaluate((namespace) => {
        window.__testCast?.emit('ready', {});
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'ping-1',
            type: 'PING'
        });
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'probe-1',
            type: 'PROBE'
        });
    }, NAMESPACE);

    await expect
        .poll(async () => (await sentMessages(page)).length, {
            timeout: 25_000
        })
        .toBe(2);

    const [status, capabilities] = await sentMessages(page);

    expect(status).toMatchObject({
        message: { phase: 'ready', requestId: 'ping-1', type: 'STATUS' },
        namespace: NAMESPACE,
        senderId: 'sender-1'
    });
    expect(capabilities?.message).toMatchObject({
        report: {
            schema: 1,
            sections: {
                identity: { ok: true, value: { secureContext: true } },
                webCodecs: { ok: true, value: { available: true } }
            }
        },
        requestId: 'probe-1',
        type: 'CAPABILITIES'
    });
    await expect(page.locator('#rows > li')).toHaveCount(11);
    await expect(page.locator('#status')).toHaveText('Ready');
});

test('refuses an unknown message and stops on STOP', async ({ page }) => {
    await openReceiver(page);
    await page.evaluate((namespace) => {
        window.__testCast?.deliver(namespace, 'sender-1', { type: 'PLAY' });
        window.__testCast?.deliver(namespace, 'sender-1', { type: 'STOP' });
    }, NAMESPACE);

    expect((await sentMessages(page)).map((sent) => sent.message)).toEqual([
        { message: 'unknown message type', requestId: null, type: 'ERROR' }
    ]);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
});

test('closes when the last sender leaves on purpose', async ({ page }) => {
    await openReceiver(page);
    await page.evaluate(() => {
        window.__testCast?.emit('ready', {});
        window.__testCast?.setSenders([]);
        window.__testCast?.emit('senderdisconnected', {
            reason: 'requested_by_sender',
            senderId: 'sender-1'
        });
    });

    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
});
