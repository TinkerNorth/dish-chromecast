import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AppPage } from '../appHost.ts';
import {
    MAX_PAGE_WAITING_BYTES,
    MAX_PAGE_WAITING_BYTES_IN_ALL
} from '../limits.ts';
import { startPageServer, type PageServer } from '../pageServer.ts';
import { FakePage, watchWaiting } from './fakePage.helpers.ts';

const SESSION = 'session-1';
const COMMAND = { data: 'x'.repeat(60_000), type: 'message' };

let distDir = '';
let page: FakePage;
let server: PageServer;
const gone = vi.fn<(sessionId: string) => void>();

beforeEach(async () => {
    distDir = mkdtempSync(join(tmpdir(), 'cast-bridge-test-'));
    server = await startPageServer({
        count: () => undefined,
        distDir,
        log: () => undefined,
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
    await server.close();
    rmSync(distDir, { force: true, recursive: true });
});

describe('the link to a page that does not read', () => {
    test('refuses what a sender adds past the limit, and still takes what the page must hear', async () => {
        const waiting = watchWaiting(page);
        let taken = 0;

        page.pause();

        while (server.send(SESSION, COMMAND, MAX_PAGE_WAITING_BYTES)) {
            taken += 1;
            waiting();
            await new Promise(setImmediate);
        }

        expect(taken).toBeGreaterThan(10);
        expect(waiting()).toBeLessThanOrEqual(MAX_PAGE_WAITING_BYTES);
        expect(waiting()).toBeGreaterThan(MAX_PAGE_WAITING_BYTES / 2);
        expect(server.send(SESSION, { type: 'left' })).toBe(true);
        expect(gone).not.toHaveBeenCalled();

        page.resume();
        await vi.waitFor(() => {
            expect(page.heard()).toContain('"type":"left"');
        });
        expect(page.heard().match(/"type":"message"/gu)).toHaveLength(taken);
        expect(server.send(SESSION, COMMAND, MAX_PAGE_WAITING_BYTES)).toBe(
            true
        );
    });

    test('is closed once it does not even take what the page must hear', async () => {
        const waiting = watchWaiting(page);

        page.pause();

        while (server.send(SESSION, COMMAND)) {
            waiting();
            await new Promise(setImmediate);
        }

        expect(waiting()).toBeLessThanOrEqual(MAX_PAGE_WAITING_BYTES_IN_ALL);
        await vi.waitFor(() => {
            expect(gone).toHaveBeenCalledWith(SESSION);
        });
    });

    test('nothing is refused for a page that is not there', () => {
        expect(server.send('other', COMMAND, 1)).toBe(true);
    });
});
