import { existsSync, readFileSync } from 'node:fs';
import {
    createServer,
    type IncomingMessage,
    type ServerResponse
} from 'node:http';
import {
    extname,
    join,
    normalize,
    resolve as resolvePath,
    sep
} from 'node:path';
import { inflateSync } from 'node:zlib';
import { expect, type Page } from '@playwright/test';
import { REPORT_PATH } from '../../src/domain/reportTarget';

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
    readonly queryOrder: readonly string[];
    readonly referer: string | null;
    readonly report: unknown;
    readonly urlLength: number;
}

export interface TestServer {
    readonly baseUrl: string;
    readonly close: () => Promise<void>;
    readonly reports: ReceivedReport[];
}

export interface PageGuardCleanOptions {
    readonly allowedConsoleErrorPrefixes?: readonly string[];
}

export interface PageGuards {
    readonly assertClean: (options?: PageGuardCleanOptions) => void;
    readonly consoleErrors: readonly string[];
    readonly failedResponses: readonly string[];
    readonly pageErrors: readonly string[];
    readonly requestedUrls: readonly string[];
    readonly unexpectedExternal: readonly string[];
}

export interface SectionRecord {
    readonly error?: unknown;
    readonly ok: boolean;
}

/**
 * Narrow an unknown value to a plain object record.
 * @param value - Value to inspect.
 * @returns True when value is a non-null, non-array object.
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Narrow an unknown value to a section outcome record with a boolean ok field.
 * @param value - Candidate section outcome.
 * @returns True when value has a boolean ok property.
 */
function isSectionRecord(value: unknown): value is SectionRecord {
    return isRecord(value) && typeof value['ok'] === 'boolean';
}

/**
 * Extract the sections record from a decoded capability report without casts.
 * @param report - Decoded report object.
 * @returns Section map when well-formed, or null otherwise.
 */
export function readReportSections(
    report: unknown
): Readonly<Record<string, SectionRecord>> | null {
    if (!isRecord(report)) {
        return null;
    }

    const sections = report['sections'];

    if (!isRecord(sections)) {
        return null;
    }

    const parsed: Record<string, SectionRecord> = {};

    for (const [name, outcome] of Object.entries(sections)) {
        if (!isSectionRecord(outcome)) {
            return null;
        }

        parsed[name] = outcome;
    }

    return parsed;
}

/**
 * Attach page-level monitors for uncaught errors, console errors, unexpected
 * external requests and HTTP >= 400 responses.
 * @param page - Playwright page to monitor.
 * @param baseUrl - Local test server origin allowed for requests.
 * @param allowedExternalUrls - Exact external URLs permitted during the test.
 * @returns Collected diagnostics and an assertClean assertion helper.
 */
export function attachPageGuards(
    page: Page,
    baseUrl: string,
    allowedExternalUrls: readonly string[] = []
): PageGuards {
    const allowedOrigin = new URL(baseUrl).origin;
    const allowedUrls = new Set(allowedExternalUrls);
    const consoleErrors: string[] = [];
    const failedResponses: string[] = [];
    const pageErrors: string[] = [];
    const requestedUrls: string[] = [];
    const unexpectedExternal: string[] = [];

    page.on('pageerror', (error) => {
        pageErrors.push(error.message);
    });
    page.on('console', (message) => {
        if (message.type() === 'error') {
            consoleErrors.push(message.text());
        }
    });
    page.on('request', (request) => {
        const url = request.url();

        requestedUrls.push(url);

        if (allowedUrls.has(url)) {
            return;
        }

        try {
            if (new URL(url).origin === allowedOrigin) {
                return;
            }
        } catch {
            unexpectedExternal.push(url);

            return;
        }

        unexpectedExternal.push(url);
    });
    page.on('response', (response) => {
        if (response.status() >= 400) {
            failedResponses.push(
                `${String(response.status())} ${response.url()}`
            );
        }
    });

    return {
        assertClean: (options?: PageGuardCleanOptions): void => {
            const allowedPrefixes = options?.allowedConsoleErrorPrefixes ?? [];
            const unexpectedConsoleErrors = consoleErrors.filter(
                (text) =>
                    !allowedPrefixes.some((prefix) => text.startsWith(prefix))
            );

            expect(pageErrors, 'unexpected page errors').toEqual([]);
            expect(
                unexpectedConsoleErrors,
                'unexpected console errors'
            ).toEqual([]);
            expect(unexpectedExternal, 'unexpected external requests').toEqual(
                []
            );
            expect(failedResponses, 'unexpected HTTP >= 400 responses').toEqual(
                []
            );
        },
        consoleErrors,
        failedResponses,
        pageErrors,
        requestedUrls,
        unexpectedExternal
    };
}

/**
 * Decode the report a probe page delivered in its query.
 * @param format - zlib or json.
 * @param data - base64url text.
 * @returns The report object.
 */
function decodeReport(format: string | null, data: string): unknown {
    const bytes = Buffer.from(data, 'base64url');
    let text: string;

    if (format === 'zlib') {
        text = inflateSync(bytes).toString('utf8');
    } else if (format === 'json') {
        text = bytes.toString('utf8');
    } else {
        throw new Error(`Unsupported report format: ${String(format)}`);
    }

    return JSON.parse(text);
}

/**
 * Verify that the built dist directory and both HTML entry points exist.
 */
function assertBuiltDistExists(): void {
    const requiredPaths = [
        DIST_DIR,
        join(DIST_DIR, 'index.html'),
        join(DIST_DIR, 'probe.html')
    ];

    for (const requiredPath of requiredPaths) {
        if (!existsSync(requiredPath)) {
            throw new Error(
                `Built artifact missing at ${requiredPath}; run "npm run build" before E2E tests.`
            );
        }
    }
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

    if (url.pathname === REPORT_PATH) {
        const data = url.searchParams.get('d');
        const format = url.searchParams.get('f');
        let report: unknown;

        try {
            if (data === null || data.length === 0) {
                throw new Error('Missing report data');
            }

            report = decodeReport(format, data);
        } catch {
            response.writeHead(400, {
                'Content-Type': 'text/plain; charset=utf-8'
            });
            response.end('Invalid report payload');

            return;
        }

        const fullUrl = new URL(
            request.url ?? '/',
            `http://${request.headers.host ?? '127.0.0.1'}`
        ).href;

        reports.push({
            device: url.searchParams.get('device'),
            format,
            queryOrder: [...url.searchParams.keys()],
            referer: request.headers.referer ?? null,
            report,
            urlLength: fullUrl.length
        });
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(
            '<!doctype html><link rel="icon" href="data:," /><title>Report</title><p>Report received</p>'
        );

        return;
    }

    const path = normalize(join(DIST_DIR, url.pathname));

    if (path !== DIST_DIR && !path.startsWith(`${DIST_DIR}${sep}`)) {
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
    assertBuiltDistExists();

    const reports: ReceivedReport[] = [];
    const server = createServer((request, response) => {
        handle(request, response, reports);
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
        });
    });

    const address = server.address();

    if (address === null || typeof address === 'string') {
        server.closeAllConnections();
        server.close();
        throw new Error('Test server did not bind to a TCP port');
    }

    let closed = false;

    return {
        baseUrl: `http://127.0.0.1:${String(address.port)}`,
        close: async (): Promise<void> => {
            if (closed) {
                return;
            }

            closed = true;
            await new Promise<void>((resolve, reject) => {
                server.close((error) => {
                    if (error !== undefined) {
                        reject(error);

                        return;
                    }

                    resolve();
                });
                server.closeAllConnections();
            });
        },
        reports
    };
}

/**
 * Browser-side stand-in for the Cast Application Framework. It records what
 * the receiver starts with and sends (replies to one sender apart from
 * broadcasts to all, plus every application state text), enforces
 * registration before start and the 64 KB custom message payload limit,
 * tracks active listeners, and lets tests deliver messages and system events.
 */
export const CAF_STUB = `
(() => {
    const applicationStates = [];
    const broadcasts = [];
    const customListeners = new Map();
    const systemListeners = new Map();
    const sent = [];
    let listenerAddedAfterStart = false;
    let senders = [{ id: 'sender-1' }];
    let started = null;
    let stops = 0;
    const listenersFor = (map, key) => {
        if (!map.has(key)) {
            map.set(key, new Set());
        }
        return map.get(key);
    };
    const countListeners = (map) => {
        let total = 0;
        for (const set of map.values()) {
            total += set.size;
        }
        return total;
    };
    const context = {
        addCustomMessageListener: (namespace, listener) => {
            if (started !== null) {
                listenerAddedAfterStart = true;
            }
            listenersFor(customListeners, namespace).add(listener);
        },
        addEventListener: (type, listener) => {
            if (started !== null) {
                listenerAddedAfterStart = true;
            }
            listenersFor(systemListeners, type).add(listener);
        },
        getSenders: () => senders.slice(),
        removeCustomMessageListener: (namespace, listener) => {
            listenersFor(customListeners, namespace).delete(listener);
        },
        removeEventListener: (type, listener) => {
            listenersFor(systemListeners, type).delete(listener);
        },
        sendCustomMessage: (namespace, senderId, message) => {
            const payload =
                typeof message === 'string'
                    ? message
                    : JSON.stringify(message);
            if (new TextEncoder().encode(payload).byteLength > 65536) {
                throw new Error('CAF custom message exceeds 65536 bytes');
            }
            if (senderId === undefined) {
                broadcasts.push(
                    JSON.parse(JSON.stringify({ message, namespace }))
                );
                return;
            }
            sent.push(
                JSON.parse(JSON.stringify({ message, namespace, senderId }))
            );
        },
        setApplicationState: (statusText) => {
            applicationStates.push(statusText);
        },
        start: (options) => {
            started = {
                customNamespaces: options.customNamespaces,
                disableIdleTimeout: options.disableIdleTimeout,
                skipPlayersLoad: options.skipPlayersLoad
            };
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
                DisconnectReason: {
                    REQUESTED_BY_SENDER: 'requested_by_sender'
                },
                EventType: {
                    READY: 'ready',
                    SENDER_CONNECTED: 'senderconnected',
                    SENDER_DISCONNECTED: 'senderdisconnected',
                    SHUTDOWN: 'shutdown'
                },
                MessageType: {
                    JSON: 'json',
                    STRING: 'string'
                }
            }
        }
    };
    window.__testCast = {
        applicationStates: () => applicationStates.slice(),
        broadcasts: () => broadcasts.slice(),
        deliver: (namespace, senderId, data) => {
            for (const listener of [
                ...listenersFor(customListeners, namespace)
            ]) {
                listener({ data, senderId, type: 'message' });
            }
        },
        emit: (type, fields) => {
            for (const listener of [...listenersFor(systemListeners, type)]) {
                listener(Object.assign({ type }, fields));
            }
        },
        listenerAddedAfterStart: () => listenerAddedAfterStart,
        listenerCounts: () => ({
            custom: countListeners(customListeners),
            system: countListeners(systemListeners)
        }),
        sent: () => sent.slice(),
        setSenders: (ids) => {
            senders = ids.map((id) => ({ id }));
        },
        started: () => started,
        stops: () => stops
    };
})();
`;
