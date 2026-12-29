import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect as connectTcp, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AppPage } from '../appHost.ts';
import { MAX_SOCKET_MESSAGE_BYTES } from '../limits.ts';
import type { PageMessage } from '../pageLink.ts';
import { startPageServer, type PageServer } from '../pageServer.ts';
import { eventually } from './eventually.helpers.ts';
import { FakePage } from './fakePage.helpers.ts';
import { clientFrame } from './webSocket.helpers.ts';

const SERVER_SOCKETS = 'net.server.socket';
const SESSION = 'session-ws';
const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_PING = 0x9;

interface RawUpgradeOptions {
    readonly hostHeader: string;
    readonly onRefusalErrorListener?: (socket: Socket) => void;
    readonly origin: string;
    readonly path: string;
    readonly port: number;
}

/**
 * Send a raw HTTP WebSocket upgrade request and capture both the response bytes
 * and the server-side TCP socket accepted for it.
 * @param options - Target port, path, headers and optional server-socket hook.
 * @returns Response text and the server-side socket.
 */
async function sendRawUpgrade(options: RawUpgradeOptions): Promise<{
    readonly response: string;
    readonly serverSocket: Socket;
}> {
    const { hostHeader, onRefusalErrorListener, origin, path, port } = options;
    const taken: Socket[] = [];
    let upgradeSent = false;
    const remember = (event: unknown): void => {
        const accepted: unknown = Reflect.get(Object(event), 'socket');

        if (accepted instanceof Socket) {
            taken.push(accepted);

            if (onRefusalErrorListener !== undefined) {
                accepted.on('newListener', (listenerEvent) => {
                    if (upgradeSent && listenerEvent === 'error') {
                        onRefusalErrorListener(accepted);
                    }
                });
            }
        }
    };

    subscribe(SERVER_SOCKETS, remember);

    const client = connectTcp(port, '127.0.0.1');
    const chunks: Buffer[] = [];

    client.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
    });
    client.on('error', () => {
        client.destroy();
    });

    try {
        await once(client, 'connect');

        const key = Buffer.alloc(16).toString('base64');

        upgradeSent = true;
        client.write(
            [
                `GET ${path} HTTP/1.1`,
                `Host: ${hostHeader}`,
                `Origin: ${origin}`,
                'Upgrade: websocket',
                'Connection: Upgrade',
                `Sec-WebSocket-Key: ${key}`,
                'Sec-WebSocket-Version: 13',
                '\r\n'
            ].join('\r\n')
        );
        await once(client, 'close');

        const serverSocket =
            taken.find((socket) => socket.remotePort === client.localPort) ??
            expect.fail('server socket was not observed');

        return {
            response: Buffer.concat(chunks).toString('utf8'),
            serverSocket
        };
    } finally {
        unsubscribe(SERVER_SOCKETS, remember);
        client.destroy();
    }
}

let distDir = '';
let page: FakePage;
let server: PageServer;
const gone = vi.fn<(sessionId: string) => void>();
const messages: {
    readonly message: PageMessage;
    readonly sessionId: string;
}[] = [];

beforeEach(async () => {
    distDir = mkdtempSync(join(tmpdir(), 'cast-bridge-ws-'));
    messages.length = 0;
    server = await startPageServer({
        count: () => undefined,
        distDir,
        log: () => undefined,
        onGone: gone,
        onMessage: (sessionId, message) => {
            messages.push({ message, sessionId });
        }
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
    gone.mockReset();
    await server.close();
    rmSync(distDir, { force: true, recursive: true });
});

describe('pageServer WebSocket handling', () => {
    test('rejects invalid UTF-8 text frames per RFC 6455 section 8.1', async () => {
        page.write(clientFrame(OPCODE_TEXT, Uint8Array.of(0xc3, 0x28)));
        await eventually(() => {
            expect(gone).toHaveBeenCalledWith(SESSION);
        });
        expect(messages).toEqual([]);
    });

    test('rejects client payloads larger than MAX_SOCKET_MESSAGE_BYTES', async () => {
        const oversized = 'a'.repeat(MAX_SOCKET_MESSAGE_BYTES + 1);

        page.write(clientFrame(OPCODE_TEXT, oversized));
        await eventually(() => {
            expect(gone).toHaveBeenCalledWith(SESSION);
        });
        expect(messages).toEqual([]);
    });

    test('rejects binary frames from the page', async () => {
        page.write(clientFrame(OPCODE_BINARY, Uint8Array.of(0x01, 0x02)));
        await eventually(() => {
            expect(gone).toHaveBeenCalledWith(SESSION);
        });
        expect(messages).toEqual([]);
    });

    test('reassembles fragmented client messages with interleaved ping/pong', async () => {
        const payload = JSON.stringify({
            text: 'Ready from fragments',
            type: 'applicationState'
        });
        const first = payload.slice(0, 12);
        const middle = payload.slice(12, 28);
        const rest = payload.slice(28);

        page.write(
            Buffer.concat([
                clientFrame(OPCODE_TEXT, first, { final: false }),
                clientFrame(OPCODE_PING, 'hb'),
                clientFrame(OPCODE_CONTINUATION, middle, { final: false }),
                clientFrame(OPCODE_CONTINUATION, rest, { final: true })
            ])
        );
        await eventually(() => {
            expect(page.heard()).toContain('\u008a\u0002hb');
            expect(messages).toEqual([
                {
                    message: {
                        text: 'Ready from fragments',
                        type: 'applicationState'
                    },
                    sessionId: SESSION
                }
            ]);
        });
    });

    test('evicts the heaviest payer under backpressure while delivering honest messages', async () => {
        page.jam();
        server.send(SESSION, { mark: 'honest-1', type: 'message' }, 'honest');

        const removed = Array.from({ length: 24 }, () =>
            server.send(
                SESSION,
                { text: 'x'.repeat(60_000), type: 'message' },
                'flooder'
            )
        );

        server.send(SESSION, { mark: 'honest-2', type: 'message' }, 'honest');
        expect(new Set(removed.flat())).toEqual(new Set(['flooder']));
        page.release();
        await eventually(() => {
            expect(page.heard()).toContain('honest-1');
            expect(page.heard()).toContain('honest-2');
        });
        expect(gone).not.toHaveBeenCalled();
    });

    test('rejects wrong path prefix and mismatched Host header, destroying refused sockets cleanly', async () => {
        const pendingSession = 'session-pending';
        const linkUrl = server.allow(pendingSession);
        const pageUrl = new URL(server.pageUrl);
        const port = Number(pageUrl.port);

        const wrongPrefix = await sendRawUpgrade({
            hostHeader: pageUrl.host,
            origin: pageUrl.origin,
            path: `/xxxx/${pendingSession}`,
            port
        });

        expect(wrongPrefix.response).toBe(
            'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'
        );
        expect(wrongPrefix.serverSocket.destroyed).toBe(true);

        const wrongHost = await sendRawUpgrade({
            hostHeader: `evil.example:${port}`,
            origin: pageUrl.origin,
            path: `/link/${pendingSession}`,
            port
        });

        expect(wrongHost.response).toBe(
            'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'
        );
        expect(wrongHost.serverSocket.destroyed).toBe(true);

        const validPage = new FakePage({
            linkUrl,
            log: (): void => undefined,
            onClosed: (): void => undefined,
            url: server.pageUrl
        });

        expect(await validPage.connect()).toBe(101);
        validPage.vanish();
    });

    test('handles socket errors on refused upgrades without throwing an uncaught exception', async () => {
        const pageUrl = new URL(server.pageUrl);
        const port = Number(pageUrl.port);
        const { serverSocket } = await sendRawUpgrade({
            hostHeader: pageUrl.host,
            onRefusalErrorListener: (socket) => {
                queueMicrotask(() => {
                    socket.emit('error', new Error('read ECONNRESET'));
                });
            },
            origin: pageUrl.origin,
            path: '/link/unknown-session',
            port
        });

        expect(serverSocket.destroyed).toBe(true);
    });
});
