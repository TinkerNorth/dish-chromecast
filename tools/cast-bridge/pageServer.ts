import {
    createServer,
    type IncomingMessage,
    type ServerResponse
} from 'node:http';
import type { Duplex } from 'node:stream';
import { readDistFile } from '../../e2e/support/distFiles.ts';
import { closeServer, listen } from './listen.ts';
import { parsePageMessage, type PageMessage } from './pageLink.ts';
import {
    acceptKey,
    createSocketReader,
    encodePongFrame,
    encodeTextFrame,
    type SocketEvent
} from './webSocketFrames.ts';

const LINK_PATH = '/link/';
const LOOPBACK = '127.0.0.1';

export interface PageServerOptions {
    readonly distDir: string;
    readonly log: (text: string) => void;
    /** The page of a session went away. */
    readonly onGone: (sessionId: string) => void;
    readonly onMessage: (sessionId: string, message: PageMessage) => void;
}

export interface PageServer {
    /** Let the page of a session connect; its WebSocket address. */
    readonly allow: (sessionId: string) => string;
    readonly close: () => Promise<void>;
    /** Forget a session: its page may neither connect nor be heard. */
    readonly forget: (sessionId: string) => void;
    readonly pageUrl: string;
    /** Send a command to the page of a session, if it is connected. */
    readonly send: (sessionId: string, command: unknown) => void;
}

/**
 * Serve the built receiver to the local browser, and hold the WebSocket
 * through which the page's CAF stand-in talks to the bridge. Only this
 * computer can reach it, and only a page it served itself may connect.
 * @param options - Built files and callbacks.
 * @returns The running server.
 */
export async function startPageServer(
    options: PageServerOptions
): Promise<PageServer> {
    const { distDir, log, onGone, onMessage } = options;
    const links = new Map<string, Duplex | null>();
    // One per launch: http.Server forgets a socket once it is upgraded.
    const upgraded = new Set<Duplex>();
    const server = createServer((request, response) => {
        servePage(distDir, request, response);
    });
    const port = await listen(server, 0, LOOPBACK);
    const origin = `http://${LOOPBACK}:${port}`;

    const handle = (
        sessionId: string,
        socket: Duplex,
        event: SocketEvent
    ): void => {
        if (event.type === 'ping') {
            socket.write(encodePongFrame(event.data));
        } else if (event.type === 'text') {
            const message = parsePageMessage(event.text);

            if (message === null) {
                log('The page sent something the bridge does not know');
            } else if (links.get(sessionId) === socket) {
                onMessage(sessionId, message);
            }
        } else {
            socket.destroy();
        }
    };

    server.on('upgrade', (request: IncomingMessage, socket: Duplex) => {
        const sessionId = String(request.url).slice(LINK_PATH.length);
        const key = request.headers['sec-websocket-key'];

        upgraded.add(socket);
        socket.on('close', () => {
            upgraded.delete(socket);
        });
        socket.on('error', () => {
            socket.destroy();
        });
        // An upgraded socket stays half open after the browser hangs up.
        socket.on('end', () => {
            socket.destroy();
        });

        if (
            request.headers.origin !== origin ||
            key === undefined ||
            links.get(sessionId) !== null
        ) {
            log('Refused a WebSocket that is not the page of this launch');
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');

            return;
        }

        const reader = createSocketReader();

        links.set(sessionId, socket);
        socket.write(
            [
                'HTTP/1.1 101 Switching Protocols',
                'Upgrade: websocket',
                'Connection: Upgrade',
                `Sec-WebSocket-Accept: ${acceptKey(key)}`,
                '\r\n'
            ].join('\r\n')
        );
        socket.on('data', (chunk: Buffer) => {
            for (const event of reader.push(chunk)) {
                handle(sessionId, socket, event);
            }
        });
        socket.on('close', () => {
            if (links.get(sessionId) === socket) {
                links.delete(sessionId);
                onGone(sessionId);
            }
        });
    });

    return {
        allow: (sessionId): string => {
            links.set(sessionId, null);

            return `ws://${LOOPBACK}:${port}${LINK_PATH}${sessionId}`;
        },
        close: async (): Promise<void> => {
            for (const socket of upgraded) {
                socket.destroy();
            }

            links.clear();
            server.closeAllConnections();
            await closeServer(server);
        },
        forget: (sessionId): void => {
            const socket = links.get(sessionId);

            links.delete(sessionId);
            socket?.end();
        },
        pageUrl: `${origin}/index.html`,
        send: (sessionId, command): void => {
            links
                .get(sessionId)
                ?.write(encodeTextFrame(JSON.stringify(command)));
        }
    };
}

/**
 * Answer a request for one of the built files.
 * @param distDir - Absolute path of dist.
 * @param request - HTTP request.
 * @param response - HTTP response.
 */
function servePage(
    distDir: string,
    request: IncomingMessage,
    response: ServerResponse
): void {
    const target = String(request.url);
    const base = `http://${LOOPBACK}`;

    if (!URL.canParse(target, base)) {
        response.writeHead(400).end();

        return;
    }

    const file = readDistFile(distDir, new URL(target, base).pathname);

    if (file.status === 200) {
        response.writeHead(200, { 'Content-Type': file.contentType });
        response.end(file.body);
    } else {
        response.writeHead(file.status).end();
    }
}
