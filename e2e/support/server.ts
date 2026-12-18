import { readFileSync } from 'node:fs';
import {
    createServer,
    type IncomingMessage,
    type ServerResponse
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve as resolvePath } from 'node:path';
import { inflateSync } from 'node:zlib';

export const DIST_DIR = resolvePath(process.cwd(), 'dist');

export const CAF_SDK_URL =
    'https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js';

const MIME_TYPES: Readonly<Record<string, string>> = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8'
};

export interface ReceivedReport {
    readonly device: string | null;
    readonly format: string | null;
    readonly report: unknown;
}

export interface TestServer {
    readonly baseUrl: string;
    readonly close: () => Promise<void>;
    readonly reports: ReceivedReport[];
}

/**
 * Decode the report a probe page delivered in its query.
 * @param format - zlib or json.
 * @param data - base64url text.
 * @returns The report object.
 */
function decodeReport(format: string | null, data: string): unknown {
    const bytes = Buffer.from(data, 'base64url');
    const text =
        format === 'zlib'
            ? inflateSync(bytes).toString('utf8')
            : bytes.toString('utf8');

    return JSON.parse(text);
}

/**
 * Answer one request: the built pages from dist, and the probe's report.
 * @param request - Incoming request.
 * @param response - Response to write.
 * @param reports - Where received reports are kept.
 */
function handle(
    request: IncomingMessage,
    response: ServerResponse,
    reports: ReceivedReport[]
): void {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');

    if (url.pathname === '/result') {
        reports.push({
            device: url.searchParams.get('device'),
            format: url.searchParams.get('f'),
            report: decodeReport(
                url.searchParams.get('f'),
                url.searchParams.get('d') ?? ''
            )
        });
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(
            '<!doctype html><title>Report</title><p>Report received</p>'
        );

        return;
    }

    const path = normalize(join(DIST_DIR, url.pathname));

    if (!path.startsWith(DIST_DIR)) {
        response.writeHead(403).end();

        return;
    }

    try {
        const body = readFileSync(path);

        response.writeHead(200, {
            'Content-Type':
                MIME_TYPES[extname(path)] ?? 'application/octet-stream'
        });
        response.end(body);
    } catch {
        response.writeHead(404).end();
    }
}

/**
 * Serve dist and record probe reports on a free loopback port.
 * @returns The server's address, its reports and a close function.
 */
export async function startServer(): Promise<TestServer> {
    const reports: ReceivedReport[] = [];
    const server = createServer((request, response) => {
        handle(request, response, reports);
    });

    await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
    });

    const { port } = server.address() as AddressInfo;

    return {
        baseUrl: `http://127.0.0.1:${String(port)}`,
        close: async (): Promise<void> => {
            await new Promise<void>((resolve) => {
                server.close(() => {
                    resolve();
                });
            });
        },
        reports
    };
}

/**
 * Browser-side stand-in for the Cast Application Framework. It records what
 * the receiver starts with and sends, and lets a test deliver messages and
 * system events.
 */
export const CAF_STUB = `
(() => {
    const customListeners = new Map();
    const systemListeners = new Map();
    const sent = [];
    let senders = [{ id: 'sender-1' }];
    let started = null;
    let stops = 0;
    const listenersFor = (map, key) => {
        if (!map.has(key)) {
            map.set(key, new Set());
        }
        return map.get(key);
    };
    const context = {
        addCustomMessageListener: (namespace, listener) => listenersFor(customListeners, namespace).add(listener),
        addEventListener: (type, listener) => listenersFor(systemListeners, type).add(listener),
        getSenders: () => senders.slice(),
        removeCustomMessageListener: (namespace, listener) => listenersFor(customListeners, namespace).delete(listener),
        removeEventListener: (type, listener) => listenersFor(systemListeners, type).delete(listener),
        sendCustomMessage: (namespace, senderId, message) => {
            sent.push(JSON.parse(JSON.stringify({ message, namespace, senderId })));
        },
        start: (options) => {
            started = { customNamespaces: options.customNamespaces, disableIdleTimeout: options.disableIdleTimeout };
        },
        stop: () => {
            stops += 1;
        }
    };
    class CastReceiverOptions {}
    window.cast = {
        framework: {
            CastReceiverContext: { getInstance: () => context },
            CastReceiverOptions,
            system: {
                EventType: {
                    READY: 'ready',
                    SENDER_CONNECTED: 'senderconnected',
                    SENDER_DISCONNECTED: 'senderdisconnected',
                    SHUTDOWN: 'shutdown'
                },
                MessageType: { JSON: 'JSON' }
            }
        }
    };
    window.__testCast = {
        deliver: (namespace, senderId, data) => {
            for (const listener of [...listenersFor(customListeners, namespace)]) {
                listener({ data, senderId, type: 'message' });
            }
        },
        emit: (type, fields) => {
            for (const listener of [...listenersFor(systemListeners, type)]) {
                listener(Object.assign({ type }, fields));
            }
        },
        sent: () => sent.slice(),
        setSenders: (ids) => {
            senders = ids.map((id) => ({ id }));
        },
        started: () => started,
        stops: () => stops
    };
})();
`;
