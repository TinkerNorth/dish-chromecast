import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AppPage } from '../appHost.ts';
import { startPageServer, type PageServer } from '../pageServer.ts';
import { FakePage } from './fakePage.helpers.ts';

const SESSION = 'session-1';

let distDir = '';
let page: FakePage;
let server: PageServer;
const log = vi.fn<(text: string) => void>();
const gone = vi.fn<(sessionId: string) => void>();

beforeEach(async () => {
    distDir = mkdtempSync(join(tmpdir(), 'cast-bridge-test-'));
    server = await startPageServer({
        count: () => undefined,
        distDir,
        log,
        onGone: gone,
        onMessage: () => undefined
    });

    const app: AppPage = {
        linkUrl: server.allow(SESSION),
        log: () => undefined,
        onClosed: () => undefined,
        url: server.pageUrl
    };

    page = new FakePage(app);
    expect(await page.connect()).toBe(101);
});

afterEach(async () => {
    vi.restoreAllMocks();
    gone.mockReset();
    log.mockReset();
    await server.close();
    rmSync(distDir, { force: true, recursive: true });
});

/**
 * Send the page something from a connection, or that it must hear.
 * @param payer - Connection, or null.
 * @param size - Bytes of text in it (default 60,000).
 * @param mark - Text that tells it apart.
 * @returns Connections whose messages were thrown away for it.
 */
function send(
    payer: string | null,
    size = 60_000,
    mark = ''
): readonly string[] {
    return server.send(
        SESSION,
        { data: 'x'.repeat(size), mark, type: 'message' },
        payer
    );
}

/** Stop the page and fill what the system and the socket take by themselves. */
function jam(): void {
    page.pause();
    expect(send(null, 900_000)).toEqual([]);
}

describe('the link to a page that does not read', () => {
    test('throws away what the connection with the most waiting sent, and keeps the rest', async () => {
        page.pause();

        // One small message of its own, before and after the flood.
        expect(send('honest', 10, 'first')).toEqual([]);

        let removed: readonly string[] = [];

        while (removed.length === 0) {
            removed = send('flooder', 60_000, 'flood');
        }

        expect(removed).toEqual(['flooder']);
        send('flooder', 1_000_000, 'again');
        // This one crosses the limit, but is not the one that filled it.
        expect(send('honest', 50_000, 'second')).toEqual(['flooder']);

        page.resume();
        await vi.waitFor(() => {
            expect(page.heard()).toContain('"mark":"second"');
        });
        expect(page.heard()).toContain('"mark":"first"');
        expect(page.heard()).not.toContain('"mark":"again"');
        expect(gone).not.toHaveBeenCalled();
    });

    test('throws away what a connection that is gone left behind first', () => {
        jam();
        send('gone', 300_000);
        send('there', 700_000);
        server.markGone(SESSION, 'gone');
        server.markGone(SESSION, 'never seen');
        expect(send('there', 100_000)).toEqual(['gone']);
    });

    test('still takes what the page must hear when senders have filled their share', async () => {
        jam();

        for (let index = 0; index < 10; index += 1) {
            send(`c${index}`, 104_000);
        }

        expect(send(null, 20_000, 'must hear')).toEqual([]);
        page.resume();
        await vi.waitFor(() => {
            expect(page.heard()).toContain('"mark":"must hear"');
        });
        expect(gone).not.toHaveBeenCalled();
    });

    test('holds one list of the senders that are left, the last one', async () => {
        jam();
        send('filler', 10);

        for (let index = 0; index < 10_000; index += 1) {
            server.sendSenderList(SESSION, {
                senders: ['x'.repeat(1000), index]
            });
        }

        page.resume();
        await vi.waitFor(() => {
            expect(page.heard()).toContain('9999]');
        });
        expect(page.heard().match(/"senders"/gu)).toHaveLength(1);
        expect(gone).not.toHaveBeenCalled();
    });

    test('is closed once it does not even take what the page must hear, and says so once', async () => {
        page.pause();

        for (let index = 0; index < 60; index += 1) {
            send(null);
        }

        expect(log.mock.calls).toEqual([
            ['The page does not read what it is sent']
        ]);
        await vi.waitFor(() => {
            expect(gone).toHaveBeenCalledWith(SESSION);
        });
    });

    test('is asked nothing while something waits for it', () => {
        jam();
        server.ask(SESSION, { mark: 'question' });
        page.resume();
        expect(page.heard()).not.toContain('question');
    });

    test('hears what waits before it is told to go', async () => {
        jam();
        send('filler', 10, 'last');
        server.forget(SESSION);
        page.resume();
        await vi.waitFor(() => {
            expect(page.heard()).toContain('"mark":"last"');
        });
    });

    test('nothing is thrown away for a page that is not there', () => {
        expect(server.send('other', {}, 'c1')).toEqual([]);
        server.ask('other', {});
        server.markGone('other', 'c1');
        server.sendSenderList('other', {});
    });
});
