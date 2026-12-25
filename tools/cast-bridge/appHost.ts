import { parseJson, type AppEvent } from './deviceModel.ts';
import { errorLines } from './logText.ts';
import type { PageMessage } from './pageLink.ts';
import { startPageServer, type PageServer } from './pageServer.ts';
import type { CountEvent } from './tally.ts';

/** What a browser needs to run the receiver. */
export interface AppPage {
    /** WebSocket address of this launch, for LINK_SCRIPT. */
    readonly linkUrl: string;
    readonly log: (text: string) => void;
    /** The window went away by itself. */
    readonly onClosed: () => void;
    readonly url: string;
}

/** Opens the receiver in a browser; resolves with what closes it again. */
export type OpenAppPage = (page: AppPage) => Promise<() => Promise<void>>;

export interface AppHostOptions {
    readonly count: CountEvent;
    readonly distDir: string;
    /** Longest wait for the receiver to start. */
    readonly launchMs: number;
    readonly log: (text: string) => void;
    /** Longest wait for the page to measure its picture and sound. */
    readonly mediaMs: number;
    readonly onEvent: (event: AppEvent) => void;
    readonly openAppPage: OpenAppPage;
}

export interface AppHost {
    readonly close: (sessionId: string) => void;
    /** Close every page and the server they came from. */
    readonly closeAll: () => Promise<void>;
    readonly markGone: PageServer['markGone'];
    /** Ask the page what it plays; null when it does not say. */
    readonly measure: (sessionId: string) => Promise<unknown>;
    readonly open: (sessionId: string) => void;
    /** The last STATUS the receiver sent, or null. */
    readonly receiverStatus: () => unknown;
    readonly send: PageServer['send'];
    readonly sendSenderList: PageServer['sendSenderList'];
}

/**
 * Pick the receiver's STATUS out of what it sends.
 * @param text - Message text.
 * @returns The STATUS message, or null for any other message.
 */
function readStatusMessage(text: string): unknown {
    const message = parseJson(text);

    return typeof message === 'object' &&
        message !== null &&
        Reflect.get(message, 'type') === 'STATUS'
        ? message
        : null;
}

/**
 * Turn what a receiver page says into a device event.
 * @param sessionId - Session of the page.
 * @param message - What it says.
 * @returns The event.
 */
function toAppEvent(
    sessionId: string,
    message: Exclude<PageMessage, { readonly type: 'media' }>
): AppEvent {
    switch (message.type) {
        case 'applicationState':
            return { sessionId, text: message.text, type: 'AppStatusChanged' };
        case 'send':
            return { ...message, sessionId, type: 'AppSent' };
        case 'started':
            return { ...message, sessionId, type: 'AppStarted' };
        case 'stop':
            return { sessionId, type: 'AppEnded' };
    }
}

/** How long one measurement answers for every request. */
const MEASURE_KEEP_MS = 1000;

interface Meter {
    readonly finish: (id: number, media: unknown) => void;
    readonly measure: (
        sessionId: string,
        ask: (id: number) => void
    ) => Promise<unknown>;
}

/**
 * Match the page's measurements to the questions they answer.
 * @param limitMs - Longest wait for an answer.
 * @returns The meter.
 */
function createMeter(limitMs: number): Meter {
    const waiting = new Map<number, (media: unknown) => void>();
    let count = 0;
    let last: {
        readonly at: number;
        readonly media: Promise<unknown>;
        readonly sessionId: string;
    } | null = null;

    const askOnce = async (ask: (id: number) => void): Promise<unknown> => {
        count += 1;

        const id = count;

        return new Promise((resolve) => {
            const finish = (media: unknown): void => {
                clearTimeout(timer);
                waiting.delete(id);
                resolve(media);
            };
            const timer = setTimeout(finish, limitMs, null);

            waiting.set(id, finish);
            ask(id);
        });
    };

    return {
        finish: (id, media): void => {
            waiting.get(id)?.(media);
        },
        measure: async (sessionId, ask): Promise<unknown> => {
            const now = performance.now();

            if (
                last?.sessionId !== sessionId ||
                now - last.at > MEASURE_KEEP_MS
            ) {
                last = { at: now, media: askOnce(ask), sessionId };
            }

            return last.media;
        }
    };
}

/**
 * Close a page and the browser it is in.
 * @param pageServer - Server of the page.
 * @param sessionId - Its session.
 * @param opening - Resolves with what closes the browser.
 * @param say - Writes a line.
 */
async function closePage(
    pageServer: PageServer,
    sessionId: string,
    opening: Promise<() => Promise<void>> | undefined,
    say: (text: string) => void
): Promise<void> {
    pageServer.send(sessionId, { type: 'shutdown' }, null);
    pageServer.forget(sessionId);

    try {
        const closeBrowser = await opening;

        await closeBrowser?.();
    } catch (error) {
        const [why] = errorLines(error);

        say(`The receiver page is gone already: ${String(why)}`);
    }
}

/**
 * Run the receiver pages: serve the built files, open a page per session,
 * turn what it says into device events and close it again.
 * @param options - Built files, browser, limits and callbacks.
 * @returns The running host.
 */
export async function startAppHost(options: AppHostOptions): Promise<AppHost> {
    const { count, launchMs, log, mediaMs, onEvent, openAppPage } = options;
    const closing = new Set<Promise<void>>();
    const meter = createMeter(mediaMs);
    const pages = new Map<string, Promise<() => Promise<void>>>();
    let launchTimer: NodeJS.Timeout | undefined;
    let receiverStatus: unknown = null;
    const say = (text: string): void => {
        count('app', text);
    };

    const onMessage = (sessionId: string, message: PageMessage): void => {
        if (message.type === 'media') {
            meter.finish(message.id, message.media);

            return;
        }

        if (message.type === 'started') {
            clearTimeout(launchTimer);
        } else if (message.type === 'send') {
            receiverStatus = readStatusMessage(message.text) ?? receiverStatus;
        } else if (message.type === 'stop') {
            say('The receiver closed itself');
        }

        onEvent(toAppEvent(sessionId, message));
    };
    const pageServer = await startPageServer({
        count,
        distDir: options.distDir,
        log,
        onGone: (sessionId) => {
            onEvent({ sessionId, type: 'AppEnded' });
        },
        onMessage
    });
    const watchOpening = async (
        sessionId: string,
        opening: Promise<unknown>
    ): Promise<void> => {
        try {
            await opening;
        } catch (error) {
            say('Could not open the receiver');
            errorLines(error).forEach(say);
            onEvent({ sessionId, type: 'AppEnded' });
        }
    };
    const close = (sessionId: string): void => {
        const closed = closePage(
            pageServer,
            sessionId,
            pages.get(sessionId),
            say
        );

        pages.delete(sessionId);

        say('Closing the receiver');
        clearTimeout(launchTimer);
        receiverStatus = null;
        closing.add(closed);
        void (async (): Promise<void> => {
            await closed;
            closing.delete(closed);
        })();
    };

    return {
        close,
        closeAll: async (): Promise<void> => {
            for (const sessionId of [...pages.keys()]) {
                close(sessionId);
            }

            await Promise.all(closing);
            await pageServer.close();
        },
        markGone: pageServer.markGone,
        measure: async (sessionId): Promise<unknown> =>
            meter.measure(sessionId, (id) => {
                pageServer.ask(sessionId, { id, type: 'media' });
            }),
        open: (sessionId): void => {
            const opening = openAppPage({
                linkUrl: pageServer.allow(sessionId),
                log: (text) => {
                    count('page', text);
                },
                onClosed: () => {
                    onEvent({ sessionId, type: 'AppEnded' });
                },
                url: pageServer.pageUrl
            });

            say('Opening the receiver');
            pages.set(sessionId, opening);
            launchTimer = setTimeout(() => {
                say('The receiver did not start in time');
                onEvent({ sessionId, type: 'AppEnded' });
            }, launchMs);
            void watchOpening(sessionId, opening);
        },
        receiverStatus: () => receiverStatus,
        send: pageServer.send,
        sendSenderList: pageServer.sendSenderList
    };
}
