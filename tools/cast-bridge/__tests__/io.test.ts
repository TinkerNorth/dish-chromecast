import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { connect as connectTcp } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { startCastServer, type CastServer } from '../castServer.ts';
import { createCertificate, type Certificate } from '../certificate.ts';
import { NAMESPACE } from '../device.ts';
import { DNS_TYPE } from '../dns.ts';
import { encodeFrame } from '../frames.ts';
import { startMdnsResponder } from '../mdnsResponder.ts';
import {
    openMulticastSocket,
    type Endpoint,
    type MulticastSocketOptions
} from '../multicastSocket.ts';
import { findPrimaryAddress, listAddresses } from '../network.ts';
import { connectCastClient } from './castClient.helpers.ts';
import { queryPacket, SERVICE } from './dns.helpers.ts';

const LOOPBACK = '127.0.0.1';
const NEVER = { idleMs: 60_000, pingMs: 60_000 };
const GROUP = { address: '224.0.0.251', port: 5353 };

let certificate: Certificate;
const cleanups: (() => Promise<void>)[] = [];

beforeAll(async () => {
    certificate = await createCertificate('test-device');
});

afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
        await cleanup();
    }
});

/**
 * Start a CASTV2 server that records what happens.
 * @param overrides - Options to change.
 * @returns The server and its records.
 */
async function serve(
    overrides: Partial<Parameters<typeof startCastServer>[0]> = {}
): Promise<{
    readonly log: ReturnType<typeof vi.fn<(text: string) => void>>;
    readonly lost: ReturnType<typeof vi.fn<(id: string) => void>>;
    readonly onMessage: ReturnType<
        typeof vi.fn<Parameters<typeof startCastServer>[0]['onMessage']>
    >;
    readonly server: CastServer;
}> {
    const log = vi.fn<(text: string) => void>();
    const lost = vi.fn<(id: string) => void>();
    const onMessage =
        vi.fn<Parameters<typeof startCastServer>[0]['onMessage']>();
    const server = await startCastServer({
        addresses: [LOOPBACK],
        certificate,
        heartbeat: NEVER,
        log,
        onLost: lost,
        onMessage,
        port: 0,
        ...overrides
    });

    cleanups.push(server.close);

    return { log, lost, onMessage, server };
}

describe('certificate', () => {
    test('is a key and a certificate, and a missing openssl says so', async () => {
        expect(certificate.key).toContain('PRIVATE KEY');
        expect(certificate.cert).toContain('BEGIN CERTIFICATE');
        await expect(
            createCertificate('x', [], 'no-such-openssl')
        ).rejects.toThrow('no-such-openssl');
    });

    test('names loopback always, and each address it listens on once', async () => {
        const local = new X509Certificate(certificate.cert);
        const { cert } = await createCertificate('lan', [
            LOOPBACK,
            '192.0.2.7'
        ]);
        const lan = new X509Certificate(cert);

        expect(local.subjectAltName).toBe(
            'DNS:localhost, IP Address:127.0.0.1'
        );
        expect(local.checkIP('192.0.2.7')).toBeUndefined();
        expect(lan.subjectAltName).toBe(
            'DNS:localhost, IP Address:127.0.0.1, IP Address:192.0.2.7'
        );
    });
});

describe('CASTV2 server', () => {
    test('is validated by a client that trusts its certificate', async () => {
        const { server } = await serve();
        const client = await connectCastClient(server.port, certificate.cert);

        expect(client.socket.authorized).toBe(true);
        expect(client.socket.getPeerX509Certificate()?.raw).toEqual(
            new X509Certificate(certificate.cert).raw
        );
    });

    test('is refused by a client that trusts nothing of it, or another certificate for the same names', async () => {
        const { server } = await serve();
        const other = await createCertificate('test-device');
        const stranger = connectTls({ host: LOOPBACK, port: server.port });

        await expect(once(stranger, 'secureConnect')).rejects.toMatchObject({
            code: 'DEPTH_ZERO_SELF_SIGNED_CERT'
        });
        await expect(
            connectCastClient(server.port, other.cert)
        ).rejects.toThrow('self-signed certificate');
    });

    test('is refused under an address its certificate does not name', async () => {
        const { server } = await serve();
        const socket = connectTls({
            ca: certificate.cert,
            host: LOOPBACK,
            port: server.port,
            servername: 'elsewhere.example'
        });

        await expect(once(socket, 'secureConnect')).rejects.toMatchObject({
            code: 'ERR_TLS_CERT_ALTNAME_INVALID'
        });
    });

    test('carries messages both ways and says when a sender is gone', async () => {
        const { lost, onMessage, server } = await serve();
        const client = await connectCastClient(server.port, certificate.cert);

        client.send('receiver-0', 'n', { a: 1 });
        await vi.waitFor(() => {
            expect(onMessage).toHaveBeenCalledWith('connection-1', {
                destinationId: 'receiver-0',
                namespace: 'n',
                payload: { kind: 'string', text: '{"a":1}' },
                sourceId: 'sender-0'
            });
        });
        expect(server.connections()).toEqual(['connection-1']);
        server.send('connection-1', {
            destinationId: 'sender-0',
            namespace: 'n',
            payload: { kind: 'string', text: '{"b":2}' },
            sourceId: 'receiver-0'
        });
        await client.receive(({ body }) => body['b'] === 2);
        client.close();
        await vi.waitFor(() => {
            expect(lost).toHaveBeenCalledWith('connection-1');
        });
        expect(server.connections()).toEqual([]);
    });

    test('logs a malformed message and a message too long to send, and drops a peer that is not CASTV2', async () => {
        const { log, onMessage, server } = await serve();
        const client = await connectCastClient(server.port, certificate.cert);

        client.socket.write(
            encodeFrame(Uint8Array.of(0xff)) ?? new Uint8Array()
        );
        await vi.waitFor(() => {
            expect(log).toHaveBeenCalledWith(
                'connection-1: dropped a malformed message'
            );
        });
        server.send('connection-1', {
            destinationId: 'sender-0',
            namespace: 'n',
            payload: { kind: 'string', text: 'x'.repeat(70_000) },
            sourceId: 'receiver-0'
        });
        expect(log).toHaveBeenCalledWith(
            'connection-1: a message was too long to send'
        );
        client.socket.write('GET / HTTP/1.1\r\n\r\n');
        await client.closed;
        expect(onMessage).not.toHaveBeenCalled();
    });

    test('pings, keeps a sender that answers and drops one that stays silent', async () => {
        const { log, server } = await serve({
            heartbeat: { idleMs: 400, pingMs: 50 }
        });
        const alive = await connectCastClient(server.port, certificate.cert);
        const silent = await connectCastClient(server.port, certificate.cert, {
            answersPings: false
        });

        await alive.receive(
            ({ body, namespace }) =>
                namespace === NAMESPACE.HEARTBEAT && body['type'] === 'PING'
        );
        await silent.closed;
        expect(log).toHaveBeenCalledWith('connection-2: silent for too long');
        await vi.waitFor(() => {
            expect(server.connections()).toEqual(['connection-1']);
        });
    });

    test('logs a reset connection and a peer that does not speak TLS', async () => {
        const { log, server } = await serve();
        const plain = connectTcp(server.port, LOOPBACK);

        plain.on('error', () => plain.destroy());
        plain.write('hello, this is not a TLS client hello\n');
        await vi.waitFor(() => {
            expect(log).toHaveBeenCalledWith(
                expect.stringContaining('A TLS handshake failed')
            );
        });

        const raw = connectTcp(server.port, LOOPBACK);
        const secure = connectTls({ ca: certificate.cert, socket: raw });

        secure.on('error', () => secure.destroy());
        await vi.waitFor(() => {
            expect(server.connections()).toEqual(['connection-1']);
        });
        raw.resetAndDestroy();
        await vi.waitFor(() => {
            expect(log).toHaveBeenCalledWith(
                expect.stringMatching(/^connection-1: .*ECONNRESET/u)
            );
            expect(server.connections()).toEqual([]);
        });
    });

    test('refuses a port that is taken, on any of its addresses', async () => {
        const { server } = await serve();

        await expect(serve({ port: server.port })).rejects.toThrow(
            'EADDRINUSE'
        );
    });
});

describe('network', () => {
    test('lists loopback, and finds the primary address or none', async () => {
        expect(listAddresses()).toContainEqual(
            expect.objectContaining({ address: LOOPBACK, internal: true })
        );
        expect(listAddresses({ gone: undefined })).toEqual([]);
        expect(await findPrimaryAddress(LOOPBACK)).toBe(LOOPBACK);
        expect(await findPrimaryAddress('::1')).toBeNull();

        const primary = await findPrimaryAddress();

        expect(
            primary === null ||
                listAddresses().some(({ address }) => address === primary)
        ).toBe(true);
    });
});

describe('multicast socket', () => {
    test('receives, answers and reports a datagram it cannot send', async () => {
        const onError = vi.fn<(text: string) => void>();
        const onMessage = vi.fn<(bytes: Uint8Array, from: Endpoint) => void>();
        const socket = await openMulticastSocket({
            group: GROUP.address,
            interfaceAddress: LOOPBACK,
            onError,
            onMessage,
            port: 0
        });
        const peer = createSocket('udp4');

        cleanups.push(socket.close);
        peer.bind(0, LOOPBACK);
        await once(peer, 'listening');
        peer.send('ask', socket.port, LOOPBACK);
        await vi.waitFor(() => {
            expect(onMessage).toHaveBeenCalledWith(Buffer.from('ask'), {
                address: LOOPBACK,
                port: peer.address().port
            });
        });

        const answered = once(peer, 'message');

        await socket.send(Buffer.from('answer'), {
            address: LOOPBACK,
            port: peer.address().port
        });
        expect((await answered)[0]).toEqual(Buffer.from('answer'));
        await socket.send(new Uint8Array(70_000), {
            address: LOOPBACK,
            port: peer.address().port
        });
        expect(onError).toHaveBeenCalledWith(
            expect.stringContaining('EMSGSIZE')
        );
        peer.close();
    });
});

describe('mDNS responder', () => {
    const identity = {
        id: '0123456789abcdef0123456789abcdef',
        model: 'Chromecast',
        name: 'Test TV'
    };

    /**
     * Start a responder on in-memory sockets.
     * @param addresses - Interface addresses; 192.0.2.99 cannot be opened.
     * @returns The responder, what it sent and a way to ask it.
     */
    async function respond(addresses: readonly string[]): Promise<{
        readonly ask: (
            address: string,
            bytes: Uint8Array,
            from: Endpoint
        ) => void;
        readonly close: () => Promise<void>;
        readonly closed: string[];
        readonly log: ReturnType<typeof vi.fn<(text: string) => void>>;
        readonly sent: {
            readonly from: string;
            readonly text: string;
            readonly to: Endpoint;
        }[];
        readonly sockets: Map<string, MulticastSocketOptions>;
        readonly update: (text: string | null) => void;
    }> {
        const closed: string[] = [];
        const log = vi.fn<(text: string) => void>();
        const sent: { from: string; text: string; to: Endpoint }[] = [];
        const sockets = new Map<string, MulticastSocketOptions>();
        const responder = await startMdnsResponder({
            addresses,
            castPort: 8009,
            identity,
            log,
            openSocket: async (options) => {
                const from = options.interfaceAddress;

                if (from === '192.0.2.99') {
                    throw new Error('no multicast here');
                }

                sockets.set(from, options);

                return Promise.resolve({
                    close: async () => {
                        closed.push(from);

                        return Promise.resolve();
                    },
                    port: options.port,
                    send: async (bytes, to) => {
                        sent.push({
                            from,
                            text: Buffer.from(bytes).toString('latin1'),
                            to
                        });

                        return Promise.resolve();
                    }
                });
            },
            repeatMs: 20
        });

        return {
            ...responder,
            ask: (address, bytes, from) =>
                sockets.get(address)?.onMessage(bytes, from),
            closed,
            log,
            sent,
            sockets
        };
    }

    test('announces twice on each interface, again when the app changes, and says goodbye', async () => {
        const { close, closed, sent, update } = await respond([
            LOOPBACK,
            '192.0.2.7'
        ]);

        expect(sent.map(({ from, to }) => [from, to])).toEqual([
            [LOOPBACK, GROUP],
            ['192.0.2.7', GROUP]
        ]);
        await vi.waitFor(() => {
            expect(sent).toHaveLength(4);
        });
        update(null);
        expect(sent).toHaveLength(4);
        update('Ready');
        expect(sent).toHaveLength(6);
        expect(sent[4]?.text).toContain('rs=Ready');
        await close();
        expect(sent).toHaveLength(8);
        expect(closed).toEqual([LOOPBACK, '192.0.2.7']);
    });

    test('answers directly or to the group, and only on the interface that was asked', async () => {
        const { ask, close, log, sent, sockets } = await respond([
            LOOPBACK,
            '192.0.2.7'
        ]);
        const query = queryPacket(SERVICE, DNS_TYPE.PTR);
        const direct = queryPacket(SERVICE, DNS_TYPE.PTR, { unicast: true });
        const neighbour = { address: '192.0.2.8', port: 5353 };
        const resolver = { address: '192.0.2.8', port: 50_000 };

        sent.length = 0;
        ask('192.0.2.7', query, neighbour);
        ask('192.0.2.7', direct, neighbour);
        ask('192.0.2.7', query, resolver);
        ask(LOOPBACK, query, neighbour);
        ask('192.0.2.7', query, { address: LOOPBACK, port: 5353 });
        ask('192.0.2.7', queryPacket(['x'], 1), neighbour);
        ask('192.0.2.7', Uint8Array.of(1), neighbour);
        expect(sent.map(({ to }) => to)).toEqual([GROUP, neighbour, resolver]);
        sockets.get(LOOPBACK)?.onError('it broke');
        expect(log).toHaveBeenCalledWith('mDNS on 127.0.0.1: it broke');
        await close();
    });

    test('goes on without an interface that has no multicast', async () => {
        const { close, log, sent } = await respond(['192.0.2.99', LOOPBACK]);

        expect(log).toHaveBeenCalledWith(
            'No mDNS on 192.0.2.99: Error: no multicast here'
        );
        expect(sent).toHaveLength(1);
        await close();
    });
});
