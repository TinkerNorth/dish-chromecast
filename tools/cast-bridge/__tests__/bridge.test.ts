import { randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect as connectTcp, Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    test,
    vi
} from 'vitest';
import type { OpenAppPage } from '../appHost.ts';
import {
    DEFAULT_TIMING,
    startBridge,
    type Bridge,
    type BridgeDependencies
} from '../bridge.ts';
import { createCertificate, type Certificate } from '../certificate.ts';
import { NAMESPACE } from '../deviceModel.ts';
import {
    loadDevelopmentChain,
    type DevelopmentChain
} from '../developmentChain.ts';
import { MAX_LOG_LINE_LENGTH } from '../limits.ts';
import { parseOptions } from '../options.ts';
import { protobufFields, refuseAnswer } from './authVerifier.helpers.ts';
import { connectCastClient, type CastClient } from './castClient.helpers.ts';
import { FakePage } from './fakePage.helpers.ts';
import { clientFrame } from './webSocket.helpers.ts';

const APP_ID = '504F4E7F';
const APP_NAMESPACE = 'urn:x-cast:com.example.app';
const LOOPBACK = {
    address: '127.0.0.1',
    internal: true,
    name: 'lo0',
    prefix: 8
};

let certificate: Certificate;
let chain: DevelopmentChain;
let distDir = '';
let stateDir = '';
const cleanups: (() => Promise<void>)[] = [];

beforeAll(async () => {
    certificate = await createCertificate('test-device');
    distDir = mkdtempSync(join(tmpdir(), 'cast-bridge-test-'));
    writeFileSync(join(distDir, 'index.html'), '<p>receiver</p>');
    stateDir = mkdtempSync(join(tmpdir(), 'cast-bridge-state-'));
    chain = await loadDevelopmentChain(stateDir);
}, 30_000);

afterEach(async () => {
    vi.restoreAllMocks();

    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

afterAll(() => {
    rmSync(distDir, { force: true, recursive: true });
    rmSync(stateDir, { force: true, recursive: true });
});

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
            credentials: chain.credentials,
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

    const sender = await connectCastClient(bridge.castPort, certificate.cert);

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
 * Watch every TCP server that starts from now on.
 * @returns How many of them still listen.
 */
function watchServers(): { readonly listening: () => number } {
    const listen = vi.spyOn(Server.prototype, 'listen');

    cleanups.push(async () => {
        listen.mockRestore();

        return Promise.resolve();
    });

    return {
        listening: () =>
            new Set(
                listen.mock.contexts.filter(
                    (server) => server instanceof Server && server.listening
                )
            ).size
    };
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
                mdns: null,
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

    test('answers 400 to a request target that is no address, and goes on serving', async () => {
        const setup = await setUp();
        const { page } = await launch(setup);
        const { port } = new URL(page.app.url);
        const socket = connectTcp(Number(port), '127.0.0.1');
        const answer = once(socket, 'data');

        socket.write('GET //[ HTTP/1.1\r\nHost: x\r\n\r\n');
        expect(String((await answer)[0])).toContain('HTTP/1.1 400 ');
        socket.destroy();
        expect((await fetch(page.app.url)).status).toBe(200);
    });

    test('forgets a WebSocket that is gone', async () => {
        const setup = await setUp();
        const { page } = await launch(setup);

        const destroy = vi.spyOn(Socket.prototype, 'destroy');

        page.vanish();
        await vi.waitFor(() => {
            expect(page.closes).toBe(1);
        });

        const gone = new Set(destroy.mock.contexts);

        destroy.mockClear();
        await setup.bridge.close();

        const again = destroy.mock.contexts.filter((socket) =>
            gone.has(socket)
        );

        destroy.mockRestore();
        expect(gone.size).toBeGreaterThan(0);
        expect(again).toEqual([]);
    });

    test('escapes control characters in what a sender chose before it logs it', async () => {
        const { log, sender } = await setUp();

        sender.send('app\u001b[2J', 'evil\r\nfaked line\u0007\u009b\u202e', {});
        await vi.waitFor(() => {
            expect(log).toHaveBeenCalledWith(
                'connection-1: dropped a message from sender-0 to app\\u{1b}[2J on evil\\u{d}\\u{a}faked line\\u{7}\\u{9b}\\u{202e}: an id is longer than 128 characters or not printable ASCII'
            );
        });
    });

    /**
     * Connect one more sender to the platform and the running app.
     * @param bridge - Running bridge.
     * @param sessionId - Session of the app.
     * @param ids - Ids of its virtual senders (default sender-0).
     * @returns The sender.
     */
    async function joinApp(
        bridge: Bridge,
        sessionId: string,
        ids: readonly string[] = ['sender-0']
    ): Promise<CastClient> {
        let from = '';
        const client = await connectCastClient(
            bridge.castPort,
            certificate.cert,
            { sourceId: () => from }
        );

        for (const id of ids) {
            from = id;
            client.send(sessionId, NAMESPACE.CONNECTION, { type: 'CONNECT' });
        }

        return client;
    }

    test('drops the sender that filled the queue of a page that does not read, not the one that sends next', async () => {
        const setup = await setUp();
        const { bridge, log, sender: flooder } = setup;
        const { page, sessionId } = await launch(setup);

        flooder.send(sessionId, NAMESPACE.CONNECTION, { type: 'CONNECT' });

        const owner = await joinApp(bridge, sessionId);

        await vi.waitFor(() => {
            expect(page.heard()).toContain(
                '"senderId":"connection-2:sender-0"'
            );
        });
        page.pause();

        let sent = 0;

        // The owner sends on after the queue was full, and only the flooder pays.
        for (let after = 0; after < 5;) {
            for (let count = 0; count < 20; count += 1) {
                flooder.send(sessionId, APP_NAMESPACE, {
                    text: 'x'.repeat(3000)
                });
            }

            sent += 1;
            owner.send(sessionId, APP_NAMESPACE, {
                candidate: sent,
                text: 'x'.repeat(10_000)
            });
            await new Promise(setImmediate);
            after += flooder.socket.destroyed ? 1 : 0;
        }

        expect(owner.socket.destroyed).toBe(false);
        expect(log).toHaveBeenCalledWith(
            'connection-1: dropped, as it has the most waiting for a page that does not keep up'
        );
        await vi.waitFor(async () => {
            expect(await status(bridge)).toMatchObject({
                app: { senders: ['connection-2:sender-0'], state: 'running' },
                counts: { floodedPage: 1 }
            });
        });

        page.resume();
        await vi.waitFor(() => {
            expect(page.heard()).toContain(`"candidate":${sent},`);
        });
        expect(page.heard()).toContain(
            '"reason":"unknown","senders":["connection-2:sender-0"]'
        );
        expect(page.heard().match(/"candidate"/gu)).toHaveLength(sent);
    });

    test('a sender of small messages outlives six that flood and come back', async () => {
        const setup = await setUp();
        const { bridge, sender } = setup;
        const { page, sessionId } = await launch(setup);
        let sent = 0;
        let drops = 0;

        sender.send(sessionId, NAMESPACE.CONNECTION, { type: 'CONNECT' });
        page.pause();

        const isOver = (): boolean => drops >= 10;
        const flood = async (): Promise<void> => {
            const flooder = await joinApp(bridge, sessionId);

            while (!flooder.socket.destroyed && !isOver()) {
                for (let count = 0; count < 10; count += 1) {
                    flooder.send(sessionId, APP_NAMESPACE, {
                        text: 'x'.repeat(3000 + 500 * count)
                    });
                }

                sent += 1;
                sender.send(sessionId, APP_NAMESPACE, {
                    small: sent,
                    text: 'x'.repeat(3000)
                });
                await new Promise(setImmediate);
            }

            flooder.socket.destroy();
            drops += 1;

            if (!isOver()) {
                await flood();
            }
        };

        await Promise.all(Array.from({ length: 6 }, flood));
        page.resume();
        await vi.waitFor(() => {
            expect(page.heard()).toContain(`"small":${sent},`);
        });
        expect(sender.socket.destroyed).toBe(false);
        expect(page.heard().match(/"small"/gu)).toHaveLength(sent);
    }, 30_000);

    test('senders that hang up all together do not close a page that does not read', async () => {
        const setup = await setUp();
        const { bridge, log, sender } = setup;
        const { page, sessionId } = await launch(setup);
        const crowd: CastClient[] = [];

        sender.send(sessionId, NAMESPACE.CONNECTION, { type: 'CONNECT' });

        for (let round = 0; round < 7; round += 1) {
            crowd.push(
                await joinApp(
                    bridge,
                    sessionId,
                    Array.from({ length: 7 }, (_value, index) =>
                        `${index}`.padEnd(128, '"')
                    )
                )
            );
        }

        await vi.waitFor(async () => {
            expect(await status(bridge)).toMatchObject({
                app: { senders: { length: 50 } }
            });
        });
        page.pause();

        for (let count = 0; count < 17; count += 1) {
            sender.send(sessionId, APP_NAMESPACE, { text: 'x'.repeat(58_000) });
        }

        for (const client of crowd) {
            client.socket.destroy();
        }

        await vi.waitFor(async () => {
            expect(await status(bridge)).toMatchObject({
                app: { senders: ['connection-1:sender-0'] }
            });
        });
        page.resume();
        await vi.waitFor(() => {
            expect(page.heard()).toContain(
                '"senders":["connection-1:sender-0"]'
            );
        });
        expect(log).not.toHaveBeenCalledWith(
            'The page does not read what it is sent'
        );
    });

    test('logs one line a second for authentication requests, and ten for connections that come and go', async () => {
        const { bridge, log, sender } = await setUp();

        for (let count = 0; count < 50; count += 1) {
            sender.sendBytes(
                'receiver-0',
                NAMESPACE.DEVICE_AUTH,
                Uint8Array.of(0x0a, 0)
            );
        }

        for (let count = 0; count < 60; count += 1) {
            const guest = await connectCastClient(
                bridge.castPort,
                certificate.cert
            );

            guest.send('receiver-0', NAMESPACE.HEARTBEAT, { type: 'PING' });
            await guest.receive(({ body }) => body['type'] === 'PONG');
            guest.socket.destroy();
        }

        await vi.waitFor(async () => {
            expect(await status(bridge)).toMatchObject({
                counts: {
                    authentication: 50,
                    connected: 61,
                    disconnected: 60
                }
            });
        });

        const linesWith = (text: string): number =>
            log.mock.calls.filter(([line]) => line.includes(text)).length;

        expect(linesWith('asked for device authentication')).toBeLessThan(50);
        expect(linesWith('connected from')).toBeLessThan(61);
    });

    test('counts a flood of dropped messages and connections instead of logging it', async () => {
        let index = 0;
        const { bridge, log } = await setUp();
        const flooder = await connectCastClient(
            bridge.castPort,
            certificate.cert,
            {
                sourceId: () => {
                    index += 1;

                    return `${index}-${'x'.repeat(200)}`;
                }
            }
        );

        for (let count = 0; count < 3000; count += 1) {
            flooder.send('receiver-0', NAMESPACE.CONNECTION, {
                type: 'CONNECT'
            });
        }

        await vi.waitFor(async () => {
            expect(await status(bridge)).toMatchObject({
                counts: { badId: 3000 }
            });
        });

        const lines = log.mock.calls.filter(([line]) =>
            line.includes('dropped a message')
        );

        expect(lines.length).toBeLessThan(100);
        expect(Math.max(...lines.map(([line]) => line.length))).toBeLessThan(
            400
        );
    });

    test('says on which address there is no announcement, and runs without it', async () => {
        const { bridge, log } = await setUp({}, []);

        expect(log).toHaveBeenCalledWith('No mDNS on 127.0.0.1: Error: unused');
        expect(await status(bridge)).toMatchObject({ counts: { mdns: 1 } });
    });

    test('cuts a line that is too long', async () => {
        const setup = await setUp();
        const { page } = await launch(setup);

        page.app.log(`Receiver console: ${'x'.repeat(10_000)}`);
        expect(
            Math.max(...setup.log.mock.calls.map(([line]) => line.length))
        ).toBe(MAX_LOG_LINE_LENGTH);
    });

    test('no line is longer than the limit, however many characters are written out', async () => {
        const { log, sender } = await setUp();

        sender.send('\u200b'.repeat(48), '\u200b'.repeat(48), {});
        await vi.waitFor(() => {
            expect(log).toHaveBeenCalledWith(
                expect.stringContaining('dropped a message')
            );
        });
        expect(
            Math.max(...log.mock.calls.map(([line]) => line.length))
        ).toBeLessThanOrEqual(MAX_LOG_LINE_LENGTH);
    });

    test('measures once for requests that come close together, and only for its own names', async () => {
        const setup = await setUp();
        const { bridge } = setup;
        const { page } = await launch(setup);

        await Promise.all([status(bridge), status(bridge)]);
        await status(bridge);
        expect(page.heard().match(/"type":"media"/gu)).toHaveLength(1);

        const { port } = new URL(bridge.statusUrl);
        const askAs = async (host: string): Promise<number> =>
            new Promise((resolve) => {
                request(
                    bridge.statusUrl,
                    { headers: { Host: host } },
                    (response) => {
                        response.resume();
                        resolve(response.statusCode ?? 0);
                    }
                ).end();
            });

        expect(await askAs(`localhost:${port}`)).toBe(200);
        expect(await askAs(`rebound.example:${port}`)).toBe(421);
        expect(await askAs('127.0.0.1:1')).toBe(421);
    });

    test.each([
        ['SHA-256', '1801', 1],
        ['the default of an older sender, SHA-1', '', 0]
    ])(
        'proves itself with development credentials on this connection only, with %s',
        async (_case, algorithm, hash) => {
            const { log, sender } = await setUp();
            const root = readFileSync(chain.rootPath, 'utf8');
            const nonce = randomBytes(16);
            const challenge = Buffer.concat([
                Uint8Array.of(0x12, nonce.byteLength),
                nonce,
                Buffer.from(algorithm, 'hex')
            ]);

            sender.sendBytes(
                'receiver-0',
                NAMESPACE.DEVICE_AUTH,
                Buffer.concat([
                    Uint8Array.of(0x0a, challenge.byteLength),
                    challenge
                ])
            );

            const { bytes, from } = await sender.receive(
                ({ namespace }) => namespace === NAMESPACE.DEVICE_AUTH
            );
            const answer = bytes ?? expect.fail('no bytes');
            const peer =
                sender.socket.getPeerX509Certificate()?.raw ??
                expect.fail('no certificate');
            const elsewhere = new X509Certificate(
                (await createCertificate('test-device')).cert
            ).raw;
            const fields = protobufFields(answer).get(2);

            expect(from).toBe('receiver-0');
            expect(refuseAnswer(answer, nonce, peer, root)).toBeNull();
            expect(refuseAnswer(answer, randomBytes(16), peer, root)).toBe(
                'nonce'
            );
            expect(refuseAnswer(answer, nonce, elsewhere, root)).toBe(
                'signature'
            );
            expect(refuseAnswer(answer, nonce, peer, certificate.cert)).toBe(
                'chain'
            );
            expect(
                Buffer.isBuffer(fields) &&
                    [4, 6].map((field) => protobufFields(fields).get(field))
            ).toEqual([1, hash]);
            expect(log).toHaveBeenCalledWith(
                'connection-1: asked for device authentication. Answered with the development credentials, which no genuine sender trusts.'
            );
        }
    );

    test('answers a challenge without a nonce with a signature of the certificate alone', async () => {
        const { sender } = await setUp();

        sender.sendBytes(
            'receiver-0',
            NAMESPACE.DEVICE_AUTH,
            Uint8Array.of(0x0a, 0)
        );

        const { bytes } = await sender.receive(
            ({ namespace }) => namespace === NAMESPACE.DEVICE_AUTH
        );

        expect(
            refuseAnswer(
                bytes ?? expect.fail('no bytes'),
                new Uint8Array(),
                sender.socket.getPeerX509Certificate()?.raw ??
                    expect.fail('no certificate'),
                readFileSync(chain.rootPath, 'utf8')
            )
        ).toBeNull();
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
        expect(await status(setup.bridge)).toMatchObject({
            mdns: { malformedDatagrams: 0 }
        });
        await setup.bridge.close();
        expect(page.closes).toBe(1);
        await setup.sender.closed;
        await expect(status(setup.bridge)).rejects.toThrow('fetch failed');
    });

    test('says which port is taken and leaves nothing running', async () => {
        const servers = watchServers();
        const { bridge } = await setUp();
        const statusPort = new URL(bridge.statusUrl).port;

        expect(servers.listening()).toBe(3);
        await expect(
            setUp({}, ['--no-mdns', `--port=${bridge.castPort}`])
        ).rejects.toThrow(String(bridge.castPort));
        expect(servers.listening()).toBe(3);
        await expect(
            setUp({}, ['--no-mdns', `--status-port=${statusPort}`])
        ).rejects.toThrow(statusPort);
        expect(servers.listening()).toBe(3);
    });

    test('leaves nothing running when the announcement cannot start', async () => {
        const servers = watchServers();
        const sockets = { closed: 0, opened: 0 };
        const identity = {
            id: '0'.repeat(32),
            model: '漢'.repeat(20),
            name: 'x'
        };

        await expect(
            startBridge(
                {
                    ...parseOptions(['--port=0', '--status-port=0'], 'h'),
                    identity
                },
                {
                    appId: APP_ID,
                    certificate,
                    credentials: chain.credentials,
                    distDir,
                    interfaces: [LOOPBACK],
                    log: vi.fn<(text: string) => void>(),
                    openAppPage: async () =>
                        Promise.reject(new Error('unused')),
                    openSocket: async (options) => {
                        sockets.opened += 1;

                        return Promise.resolve({
                            close: async () => {
                                sockets.closed += 1;

                                return Promise.resolve();
                            },
                            port: options.port,
                            send: async () => Promise.resolve()
                        });
                    },
                    timing: DEFAULT_TIMING
                }
            )
        ).rejects.toThrow('Not a DNS label');
        expect(servers.listening()).toBe(0);
        expect(sockets).toEqual({ closed: 1, opened: 1 });
    });
});
