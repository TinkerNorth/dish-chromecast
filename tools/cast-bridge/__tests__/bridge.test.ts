import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    test,
    vi
} from 'vitest';
import type { AppPage, OpenAppPage } from '../appHost.ts';
import {
    DEFAULT_TIMING,
    startBridge,
    type Bridge,
    type BridgeDependencies
} from '../bridge.ts';
import { createCertificate, type Certificate } from '../certificate.ts';
import { NAMESPACE } from '../device.ts';
import { parseOptions } from '../options.ts';
import { connectCastClient, type CastClient } from './castClient.helpers.ts';
import { clientFrame } from './webSocket.helpers.ts';

const APP_ID = '504F4E7F';
const APP_NAMESPACE = 'urn:x-cast:com.example.app';
const LOOPBACK = { address: '127.0.0.1', internal: true, name: 'lo0' };

let certificate: Certificate;
let distDir = '';
const cleanups: (() => Promise<void>)[] = [];

beforeAll(async () => {
    certificate = await createCertificate('test-device');
    distDir = mkdtempSync(join(tmpdir(), 'cast-bridge-test-'));
    writeFileSync(join(distDir, 'index.html'), '<p>receiver</p>');
});

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

afterAll(() => {
    rmSync(distDir, { force: true, recursive: true });
});

/** A receiver page without a browser: the test speaks for it. */
class FakePage {
    public readonly app: AppPage;
    public closes = 0;
    private received = Buffer.alloc(0);
    private socket: Duplex | null = null;

    public constructor(app: AppPage) {
        this.app = app;
    }

    /**
     * Connect as the link script does.
     * @param origin - Origin header (default: the page's own).
     * @param withKey - Whether to send a handshake key.
     * @returns HTTP status of the handshake.
     */
    public async connect(
        origin = new URL(this.app.url).origin,
        withKey = true
    ): Promise<number> {
        const url = /connectBridge\("ws:([^"]+)"\)/u.exec(
            this.app.linkScript
        )?.[1];
        const handshake = request(`http:${String(url)}`, {
            headers: {
                Connection: 'Upgrade',
                Origin: origin,
                Upgrade: 'websocket',
                ...(withKey ? { 'Sec-WebSocket-Key': 'a2V5' } : {})
            }
        });

        return new Promise((resolve) => {
            handshake.on('upgrade', (response, socket) => {
                this.socket = socket;
                socket.on('data', (chunk: Buffer) => {
                    this.received = Buffer.concat([this.received, chunk]);
                });
                socket.on('error', () => socket.destroy());
                resolve(response.statusCode ?? 0);
            });
            handshake.on('response', (response) => {
                response.resume();
                resolve(response.statusCode ?? 0);
            });
            handshake.end();
        });
    }

    /**
     * Send one message to the bridge.
     * @param message - JSON message.
     */
    public tell(message: unknown): void {
        this.write(clientFrame(0x1, JSON.stringify(message)));
    }

    /**
     * Send raw bytes to the bridge.
     * @param bytes - WebSocket bytes.
     */
    public write(bytes: Uint8Array): void {
        this.socket?.write(bytes);
    }

    /** Drop the connection without a word. */
    public vanish(): void {
        this.socket?.destroy();
    }

    /** Reset the connection, as a crashed browser does. */
    public reset(): void {
        if (this.socket instanceof Socket) {
            this.socket.resetAndDestroy();
        }
    }

    /**
     * Everything the bridge sent so far.
     * @returns Raw text, frame headers included.
     */
    public heard(): string {
        return this.received.toString('latin1');
    }
}

interface Setup {
    readonly bridge: Bridge;
    readonly log: ReturnType<typeof vi.fn<(text: string) => void>>;
    readonly pages: readonly FakePage[];
    readonly sender: CastClient;
}

/**
 * Start a bridge whose browser is a fake, with one sender connected to it.
 * @param overrides - Dependencies to change.
 * @param flags - More command line flags.
 * @returns The bridge, its pages and the sender.
 */
async function setUp(
    overrides: Partial<BridgeDependencies> = {},
    flags: readonly string[] = ['--no-mdns']
): Promise<Setup> {
    const pages: FakePage[] = [];
    const log = vi.fn<(text: string) => void>();
    const openAppPage: OpenAppPage = async (app) => {
        const page = new FakePage(app);

        pages.push(page);

        const close = async (): Promise<void> => {
            page.closes += 1;

            return Promise.resolve();
        };

        return Promise.resolve(close);
    };
    const bridge = await startBridge(
        parseOptions(['--port=0', '--status-port=0', ...flags], 'test-host'),
        {
            appId: APP_ID,
            certificate,
            distDir,
            interfaces: [LOOPBACK],
            log,
            openAppPage,
            openSocket: async () => Promise.reject(new Error('unused')),
            timing: { ...DEFAULT_TIMING, mediaMs: 100 },
            ...overrides
        }
    );

    cleanups.push(bridge.close);

    const sender = await connectCastClient(bridge.castPort);

    sender.send('receiver-0', NAMESPACE.CONNECTION, { type: 'CONNECT' });

    return { bridge, log, pages, sender };
}

/**
 * Read the status page.
 * @param bridge - Running bridge.
 * @returns Parsed status.
 */
async function status(bridge: Bridge): Promise<unknown> {
    const response = await fetch(bridge.statusUrl);

    return response.json();
}

/**
 * Launch the app and let its page start.
 * @param setup - Running bridge.
 * @returns The page and its session id.
 */
async function launch(
    setup: Setup
): Promise<{ readonly page: FakePage; readonly sessionId: string }> {
    const { pages, sender } = setup;
    const before = pages.length;

    sender.send('receiver-0', NAMESPACE.RECEIVER, {
        appId: APP_ID,
        requestId: 1,
        type: 'LAUNCH'
    });
    await vi.waitFor(() => {
        expect(pages).toHaveLength(before + 1);
    });

    const page = pages[before] ?? expect.fail('no page was opened');

    expect(await page.connect()).toBe(101);
    page.tell({ namespaces: [APP_NAMESPACE], type: 'started' });

    const { body } = await sender.receive(
        (message) =>
            message.body['type'] === 'RECEIVER_STATUS' &&
            message.body['requestId'] === 1
    );
    const sessionId = /"sessionId":"([^"]+)"/u.exec(JSON.stringify(body))?.[1];

    return { page, sessionId: sessionId ?? expect.fail('no session id') };
}

describe('bridge', () => {
    test('shows an idle device on its status page, and nothing on other paths', async () => {
        const { bridge } = await setUp();

        await vi.waitFor(async () => {
            expect(await status(bridge)).toMatchObject({
                app: null,
                connections: ['connection-1'],
                device: {
                    addresses: ['127.0.0.1'],
                    appId: APP_ID,
                    name: 'Cast bridge',
                    port: bridge.castPort
                },
                media: null,
                receiver: null
            });
        });
        expect(
            (await fetch(bridge.statusUrl.replace('/status', '/'))).status
        ).toBe(404);
    });

    test('launches, relays both ways, keeps the last STATUS, measures and stops', async () => {
        const setup = await setUp();
        const { bridge, pages, sender } = setup;
        const { page, sessionId } = await launch(setup);

        sender.send(sessionId, NAMESPACE.CONNECTION, { type: 'CONNECT' });
        sender.send(sessionId, APP_NAMESPACE, { type: 'PING' });
        await vi.waitFor(() => {
            expect(page.heard()).toContain('"data":{"type":"PING"}');
        });
        page.tell({ text: 'Ready', type: 'applicationState' });
        page.tell({
            namespace: APP_NAMESPACE,
            senderId: 'connection-1:sender-0',
            text: '{"type":"STATUS","phase":"ready"}',
            type: 'send'
        });
        page.tell({
            namespace: APP_NAMESPACE,
            senderId: null,
            text: '{"type":"OTHER"}',
            type: 'send'
        });
        await sender.receive(({ body }) => body['type'] === 'OTHER');
        expect(
            await sender.receive(({ body }) => body['type'] === 'STATUS')
        ).toMatchObject({ from: sessionId, namespace: APP_NAMESPACE });

        const reading = status(bridge);

        await vi.waitFor(() => {
            expect(page.heard()).toContain('"type":"media"');
        });

        const id = /"id":(\d+),"type":"media"\}$/u.exec(page.heard())?.[1];

        page.tell({ id: Number(id), media: { video: null }, type: 'media' });
        page.tell({ id: 999, media: {}, type: 'media' });
        expect(await reading).toMatchObject({
            app: {
                senders: ['connection-1:sender-0'],
                sessionId,
                state: 'running',
                statusText: 'Ready'
            },
            media: { video: null },
            receiver: { phase: 'ready', type: 'STATUS' }
        });

        sender.send('receiver-0', NAMESPACE.RECEIVER, {
            requestId: 2,
            sessionId,
            type: 'STOP'
        });
        await sender.receive(({ body }) => body['requestId'] === 2);
        await vi.waitFor(() => {
            expect(pages[0]?.closes).toBe(1);
        });
        expect(page.heard()).toContain('{"type":"shutdown"}');
        expect(await status(bridge)).toMatchObject({
            app: null,
            media: null,
            receiver: null
        });
    });

    test('gives media as null when the page does not answer in time', async () => {
        const setup = await setUp();

        await launch(setup);
        expect(await status(setup.bridge)).toMatchObject({ media: null });
        setup.sender.send('nobody', APP_NAMESPACE, {});
        await vi.waitFor(() => {
            expect(setup.log).toHaveBeenCalledWith(
                expect.stringContaining('dropped a message from sender-0')
            );
        });
    });

    test.each([
        [
            'closes itself',
            (page: FakePage): void => {
                page.tell({ type: 'stop' });
            }
        ],
        [
            'loses its window',
            (page: FakePage): void => {
                page.app.onClosed();
            }
        ],
        [
            'loses its connection',
            (page: FakePage): void => {
                page.vanish();
            }
        ],
        [
            'crashes',
            (page: FakePage): void => {
                page.reset();
            }
        ],
        [
            'closes its WebSocket',
            (page: FakePage): void => {
                page.write(clientFrame(0x8, ''));
            }
        ]
    ])('reports the app stopped when it %s', async (_case, end) => {
        const setup = await setUp();
        const { page } = await launch(setup);

        end(page);
        await setup.sender.receive(
            ({ body }) =>
                body['type'] === 'RECEIVER_STATUS' &&
                body['requestId'] === 0 &&
                !JSON.stringify(body).includes('applications')
        );
        await vi.waitFor(() => {
            expect(page.closes).toBe(1);
        });
    });

    test('answers LAUNCH_ERROR when the browser does not open or the receiver does not start', async () => {
        const failing = await setUp({
            openAppPage: async () => Promise.reject(new Error('no browser'))
        });

        failing.sender.send('receiver-0', NAMESPACE.RECEIVER, {
            appId: APP_ID,
            requestId: 1,
            type: 'LAUNCH'
        });
        expect(
            await failing.sender.receive(
                ({ body }) => body['type'] === 'LAUNCH_ERROR'
            )
        ).toMatchObject({ body: { reason: 'SYSTEM_ERROR', requestId: 1 } });
        await vi.waitFor(() => {
            expect(failing.log).toHaveBeenCalledWith(
                'The receiver page is gone already: Error: no browser'
            );
        });

        const slow = await setUp({
            timing: { ...DEFAULT_TIMING, launchMs: 100 }
        });

        slow.sender.send('receiver-0', NAMESPACE.RECEIVER, {
            appId: APP_ID,
            requestId: 1,
            type: 'LAUNCH'
        });
        await vi.waitFor(async () => {
            expect(await status(slow.bridge)).toMatchObject({
                app: { state: 'launching' }
            });
        });
        await slow.sender.receive(
            ({ body }) => body['type'] === 'LAUNCH_ERROR'
        );
        expect(slow.log).toHaveBeenCalledWith(
            'The receiver did not start in time'
        );
    });

    test('serves the built files and lets only the launched page connect, once', async () => {
        const setup = await setUp();
        const { log, pages } = setup;
        const { page } = await launch(setup);
        const url = new URL(page.app.url);

        expect(await (await fetch(url)).text()).toBe('<p>receiver</p>');
        expect((await fetch(new URL('/none.js', url))).status).toBe(404);
        expect(await page.connect()).toBe(403);
        page.app.onClosed();
        await vi.waitFor(() => {
            expect(page.closes).toBe(1);
        });
        expect(await page.connect()).toBe(403);
        setup.sender.send('receiver-0', NAMESPACE.RECEIVER, {
            appId: APP_ID,
            requestId: 5,
            type: 'LAUNCH'
        });
        await vi.waitFor(() => {
            expect(pages).toHaveLength(2);
        });
        expect(await pages[1]?.connect('https://example.com')).toBe(403);
        expect(await pages[1]?.connect(undefined, false)).toBe(403);
        expect(log).toHaveBeenCalledWith(
            'Refused a WebSocket that is not the page of this launch'
        );
    });

    test('answers a WebSocket ping and shrugs at a message it does not know', async () => {
        const setup = await setUp();
        const { page } = await launch(setup);

        page.write(clientFrame(0x9, 'hello'));
        page.tell({ type: 'nonsense' });
        await vi.waitFor(() => {
            expect(page.heard()).toContain('\u008a\u0005hello');
            expect(setup.log).toHaveBeenCalledWith(
                'The page sent something the bridge does not know'
            );
        });
    });

    test('ignores what a page still says after its app was stopped', async () => {
        const setup = await setUp();
        const { page, sessionId } = await launch(setup);

        page.write(
            Buffer.concat([
                clientFrame(0x1, JSON.stringify({ type: 'stop' })),
                clientFrame(
                    0x1,
                    JSON.stringify({
                        namespace: APP_NAMESPACE,
                        senderId: null,
                        text: '{"type":"STATUS"}',
                        type: 'send'
                    })
                )
            ])
        );
        await vi.waitFor(() => {
            expect(page.closes).toBe(1);
        });
        expect(sessionId).not.toBe('');
        expect(await status(setup.bridge)).toMatchObject({ receiver: null });
    });

    test('closes the page, the senders and the announcement when it ends', async () => {
        const sent: string[] = [];
        const setup = await setUp(
            {
                openSocket: async (options) =>
                    Promise.resolve({
                        close: async () => Promise.resolve(),
                        port: options.port,
                        send: async (bytes) => {
                            sent.push(Buffer.from(bytes).toString('latin1'));

                            return Promise.resolve();
                        }
                    })
            },
            []
        );
        const { page } = await launch(setup);

        expect(sent[sent.length - 1]).toContain('st=1');
        await setup.bridge.close();
        expect(page.closes).toBe(1);
        await setup.sender.closed;
        await expect(status(setup.bridge)).rejects.toThrow('fetch failed');
    });

    test('says which port is taken and leaves nothing running', async () => {
        const { bridge } = await setUp();
        const statusPort = new URL(bridge.statusUrl).port;

        await expect(
            setUp({}, ['--no-mdns', `--port=${bridge.castPort}`])
        ).rejects.toThrow(String(bridge.castPort));
        await expect(
            setUp({}, ['--no-mdns', `--status-port=${statusPort}`])
        ).rejects.toThrow(statusPort);
    });
});
