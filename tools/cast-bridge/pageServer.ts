import {
    createServer,
    type IncomingMessage,
    type ServerResponse
} from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { readDistFile } from '../../e2e/support/distFiles.ts';
import {
    MAX_PAGE_WAITING_BYTES_IN_ALL,
    MAX_SOCKET_MESSAGE_BYTES
} from './limits.ts';
import { closeServer, listen } from './listen.ts';
import { parsePageMessage, type PageMessage } from './pageLink.ts';
import { createPageQueue, type PageQueue, type Payer } from './pageQueue.ts';
import type { CountEvent } from './tally.ts';

const LINK_PATH = '/link/';
const LOOPBACK = '127.0.0.1';

interface Link {
    readonly queue: PageQueue;
    readonly socket: Duplex;
    readonly ws: WebSocket;
}

export interface PageServerOptions {
    readonly count: CountEvent;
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
    /** Ask the page something, unless it is still busy with what it was sent. */
    readonly ask: (sessionId: string, command: unknown) => void;
    /** Remember that a connection is gone: it goes first when too much waits. */
    readonly markGone: (sessionId: string, connectionId: string) => void;
    /**
     * Send a command to the page of a session, if it is connected. Names the
     * connections whose messages were thrown away because too much waited: the
     * page has to be told which senders are left. A page that lets even what it
     * must hear fill up is closed.
     */
    readonly send: (
        sessionId: string,
        command: unknown,
        payer: Payer
    ) => readonly string[];
    /** Tell the page which senders are left. */
    readonly sendSenderList: (sessionId: string, command: unknown) => void;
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
    const { count, distDir, log, onGone, onMessage } = options;
    const links = new Map<string, Link | null>();
    const wss = new WebSocketServer({
        maxPayload: MAX_SOCKET_MESSAGE_BYTES,
        noServer: true,
        perMessageDeflate: false
    });
    const server = createServer((request, response) => {
        servePage(distDir, request, response);
    });
    const port = await listen(server, 0, LOOPBACK);
    const host = `${LOOPBACK}:${port}`;
    const origin = `http://${host}`;

    server.on(
        'upgrade',
        (request: IncomingMessage, socket: Duplex, head: Buffer) => {
            const url = String(request.url);
            const key = request.headers['sec-websocket-key'];
            const sessionId = url.slice(LINK_PATH.length);

            if (
                request.headers.host !== host ||
                request.headers.origin !== origin ||
                !url.startsWith(LINK_PATH) ||
                key === undefined ||
                links.get(sessionId) !== null
            ) {
                count(
                    'refusedPage',
                    'Refused a WebSocket that is not the page of this launch'
                );
                refuseUpgrade(socket);

                return;
            }

            wss.handleUpgrade(request, socket, head, (ws) => {
                const queue = createPageQueue({
                    bufferedBytes: () => ws.bufferedAmount,
                    needsDrain: () => socket.writableNeedDrain,
                    onDrain: (listener) => {
                        socket.on('drain', listener);
                    },
                    send: (text) => {
                        ws.send(text);
                    }
                });

                links.set(sessionId, { queue, socket, ws });
                ws.addEventListener('message', ({ data }) => {
                    if (typeof data !== 'string') {
                        ws.terminate();

                        return;
                    }

                    const message = parsePageMessage(data);

                    if (message === null) {
                        count(
                            'unknownPageMessage',
                            'The page sent something the bridge does not know'
                        );
                    } else if (links.get(sessionId)?.ws === ws) {
                        onMessage(sessionId, message);
                    }
                });
                ws.on('error', () => {
                    ws.terminate();
                });
                ws.on('close', () => {
                    if (links.get(sessionId)?.ws === ws) {
                        links.delete(sessionId);
                        onGone(sessionId);
                    }
                });
            });
        }
    );

    return {
        allow: (sessionId): string => {
            links.set(sessionId, null);

            return `ws://${LOOPBACK}:${port}${LINK_PATH}${sessionId}`;
        },
        close: async (): Promise<void> => {
            for (const client of wss.clients) {
                client.terminate();
            }

            links.clear();
            wss.close();
            server.closeAllConnections();
            await closeServer(server);
        },
        forget: (sessionId): void => {
            const link = links.get(sessionId);

            links.delete(sessionId);
            link?.queue.flush();
            link?.socket.end();
        },
        pageUrl: `${origin}/index.html`,
        ...createSender(links, log)
    };
}

/**
 * Make what sends to the pages, through a queue for each.
 * @param links - The page of each session, or null until it connects.
 * @param log - Writes a line.
 * @returns The part of the page server that talks to pages.
 */
function createSender(
    links: ReadonlyMap<string, Link | null>,
    log: (text: string) => void
): Pick<PageServer, 'ask' | 'markGone' | 'send' | 'sendSenderList'> {
    return {
        ask: (sessionId, command): void => {
            const link = links.get(sessionId);

            if (link?.queue.bytes() === 0) {
                link.queue.add(JSON.stringify(command), null);
            }
        },
        markGone: (sessionId, connectionId): void => {
            links.get(sessionId)?.queue.markGone(connectionId);
        },
        send: (sessionId, command, payer): readonly string[] => {
            const link = links.get(sessionId);

            if (link?.ws.readyState !== WebSocket.OPEN) {
                return [];
            }

            const removed = link.queue.add(JSON.stringify(command), payer);

            if (link.queue.bytes() > MAX_PAGE_WAITING_BYTES_IN_ALL) {
                log('The page does not read what it is sent');
                link.ws.terminate();
            }

            return removed;
        },
        sendSenderList: (sessionId, command): void => {
            links.get(sessionId)?.queue.addSenderList(JSON.stringify(command));
        }
    };
}

/**
 * Reject an unauthorized WebSocket upgrade with 403 and destroy the socket once
 * the response finishes flushing or if the peer resets the connection.
 * @param socket - Raw socket from the HTTP upgrade event.
 */
function refuseUpgrade(socket: Duplex): void {
    socket.on('error', () => {
        socket.destroy();
    });
    socket.once('finish', () => {
        socket.destroy();
    });
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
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
