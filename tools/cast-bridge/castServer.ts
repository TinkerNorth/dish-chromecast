import type { Socket } from 'node:net';
import { createServer, type Server, type TLSSocket } from 'node:tls';
import {
    decodeCastMessage,
    encodeCastMessage,
    type CastMessage
} from './castMessage.ts';
import type { Certificate } from './certificate.ts';
import { NAMESPACE, PLATFORM_ID } from './device.ts';
import { createFrameReader, encodeFrame } from './frames.ts';
import { closeServer, listen } from './listen.ts';

/** How often a silent connection is asked for a sign of life, and dropped. */
export interface HeartbeatTiming {
    readonly idleMs: number;
    readonly pingMs: number;
}

export interface CastServerOptions {
    readonly addresses: readonly string[];
    readonly certificate: Certificate;
    readonly heartbeat: HeartbeatTiming;
    readonly log: (text: string) => void;
    readonly onLost: (connectionId: string) => void;
    readonly onMessage: (connectionId: string, message: CastMessage) => void;
    readonly port: number;
}

export interface CastServer {
    readonly close: () => Promise<void>;
    readonly connections: () => readonly string[];
    readonly port: number;
    readonly send: (connectionId: string, message: CastMessage) => void;
}

/** Most connections at once, those still in their TLS handshake included. */
const MAX_CONNECTIONS = 32;
/** Most bytes that may wait for a sender that does not read them. */
const MAX_QUEUED_BYTES = 1_048_576;

const PING: CastMessage = {
    destinationId: '*',
    namespace: NAMESPACE.HEARTBEAT,
    payload: { kind: 'string', text: JSON.stringify({ type: 'PING' }) },
    sourceId: PLATFORM_ID
};

/**
 * Listen for Cast senders: CASTV2 messages over TLS, on the same port of
 * every chosen address.
 * @param options - Addresses, port, certificate and callbacks.
 * @returns The running server.
 */
export async function startCastServer(
    options: CastServerOptions
): Promise<CastServer> {
    const { certificate, heartbeat, log, onLost, onMessage } = options;
    const open = new Set<Socket>();
    const servers: Server[] = [];
    const sockets = new Map<string, TLSSocket>();
    let count = 0;
    let port = options.port;

    const send = (connectionId: string, message: CastMessage): void => {
        const frame = encodeFrame(encodeCastMessage(message));

        if (frame === null) {
            log(`${connectionId}: a message was too long to send`);
        } else {
            const socket = sockets.get(connectionId);

            socket?.write(frame);

            if (Number(socket?.writableLength) > MAX_QUEUED_BYTES) {
                log(`${connectionId}: does not read what it is sent`);
                socket?.destroy();
            }
        }
    };
    const accept = (socket: TLSSocket): void => {
        count += 1;

        const connectionId = `connection-${count}`;
        const reader = createFrameReader();
        const ping = setInterval(() => {
            send(connectionId, PING);
        }, heartbeat.pingMs);

        sockets.set(connectionId, socket);
        log(`${connectionId}: connected from ${String(socket.remoteAddress)}`);
        socket.setNoDelay(true);
        socket.on('data', (chunk: Buffer) => {
            const { broken, frames } = reader.push(chunk);

            for (const frame of frames) {
                const message = decodeCastMessage(frame);

                if (message === null) {
                    log(`${connectionId}: dropped a malformed message`);
                } else {
                    onMessage(connectionId, message);
                }
            }

            if (broken) {
                log(`${connectionId}: sent something that is not CASTV2`);
                socket.destroy();
            }
        });
        socket.on('error', (error) => {
            log(`${connectionId}: ${error.message}`);
        });
        socket.on('close', () => {
            clearInterval(ping);
            sockets.delete(connectionId);
            log(`${connectionId}: disconnected`);
            onLost(connectionId);
        });
        watchSilence(socket, heartbeat.idleMs, () => {
            log(`${connectionId}: silent for too long`);
            socket.destroy();
        });
    };

    for (const address of options.addresses) {
        const server = createServer(
            {
                cert: certificate.cert,
                handshakeTimeout: heartbeat.idleMs,
                key: certificate.key
            },
            accept
        );

        admit(server, open, log);
        server.on('tlsClientError', (error) => {
            log(`A TLS handshake failed: ${error.message}`);
        });
        servers.push(server);

        try {
            port = await listen(server, port, address);
        } catch (error) {
            for (const other of servers) {
                other.close();
            }

            throw error;
        }
    }

    return {
        close: async (): Promise<void> => {
            for (const socket of open) {
                socket.destroy();
            }

            await Promise.all(servers.map(closeServer));
        },
        connections: () => [...sockets.keys()],
        port,
        send
    };
}

/**
 * Keep track of a server's sockets from their first byte on: those still in
 * their handshake must not outlive close(), and they count for the limit.
 * @param server - Server.
 * @param open - The sockets of every address, together.
 * @param log - Writes a line.
 */
function admit(
    server: Server,
    open: Set<Socket>,
    log: (text: string) => void
): void {
    server.on('connection', (socket) => {
        if (open.size >= MAX_CONNECTIONS) {
            log(`Refused a connection: ${MAX_CONNECTIONS} are open already`);
            socket.destroy();

            return;
        }

        open.add(socket);
        socket.on('close', () => {
            open.delete(socket);
        });
    });
}

/**
 * Notice when a peer sends nothing for a while. Our own pings are traffic
 * too, so the socket's own timeout never fires.
 * @param socket - Socket to watch.
 * @param idleMs - Allowed silence.
 * @param onSilent - Called once when it lasted too long.
 */
function watchSilence(
    socket: TLSSocket,
    idleMs: number,
    onSilent: () => void
): void {
    let timer = setTimeout(onSilent, idleMs);

    socket.on('data', () => {
        clearTimeout(timer);
        timer = setTimeout(onSilent, idleMs);
    });
    socket.on('close', () => {
        clearTimeout(timer);
    });
}
