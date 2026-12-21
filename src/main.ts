import { version } from '../package.json';
import { createReceiver, type ProbeRunner } from './app/receiver';
import { createCafRuntime } from './cast/cafRuntime';
import './css/screen.css';
import { describeError, type CapabilityReport } from './domain/report';
import { createDomStreamStage, requireStreamStage } from './stream/stage';
import type {
    StreamEnginePort,
    StreamIceInput,
    StreamMetricsSnapshot,
    StreamOfferResult,
    StreamStagePort,
    StreamStartRequest
} from './stream/types';
import { createOverlayRenderer } from './ui/overlay';
import { createScreenRenderer } from './ui/screen';

const IDLE_STREAM_METRICS: StreamMetricsSnapshot = Object.freeze({
    metrics: null,
    mode: null,
    sessionId: null,
    state: 'idle'
});

const renderer = createScreenRenderer(document);
let probeRunner: Promise<ProbeRunner> | null = null;

/**
 * Observe a dynamic import promise so late failures never become unhandled
 * rejections and clear the cached load only when it is still current.
 * @param pending - In-flight probe runner load.
 * @returns A promise that always resolves once the load settles.
 */
async function watchProbeLoad(pending: Promise<ProbeRunner>): Promise<void> {
    try {
        await pending;
    } catch {
        if (probeRunner === pending) {
            probeRunner = null;
        }
    }
}

/**
 * Dynamically import the probe module once and bind it to window and version.
 * @returns Browser probe runner.
 */
async function loadProbeRunner(): Promise<ProbeRunner> {
    const { createBrowserProbeRunner } = await import('./probe/runProbe');

    return createBrowserProbeRunner(window, version);
}

/**
 * Return the cached probe runner load promise, creating and watching it on
 * first demand so Cast cold launch never parses the probe bundle.
 * @returns Browser probe runner promise.
 */
async function getProbeRunner(): Promise<ProbeRunner> {
    if (probeRunner !== null) {
        return probeRunner;
    }

    const pending = loadProbeRunner();

    probeRunner = pending;
    void watchProbeLoad(pending);

    return pending;
}

/**
 * Race an in-flight dynamic import against an optional cancellation signal,
 * unsubscribing the cancel listener in finally.
 * @param pending - In-flight probe runner load.
 * @param signal - Optional cancellation signal.
 * @returns The loaded ProbeRunner once ready.
 */
async function awaitWithCancel(
    pending: Promise<ProbeRunner>,
    signal?: Parameters<ProbeRunner>[1]
): Promise<ProbeRunner> {
    if (signal === undefined) {
        return pending;
    }

    const unsubscribers: (() => void)[] = [];
    const cancelled = new Promise<never>((_resolve, reject) => {
        unsubscribers.push(
            signal.onCancel(() => {
                reject(new Error('probe cancelled'));
            })
        );
    });

    try {
        return await Promise.race([pending, cancelled]);
    } finally {
        for (const unsubscribe of unsubscribers) {
            unsubscribe();
        }
    }
}

/**
 * Execute a probe by lazily loading the probe bundle on first demand and
 * cancelling cleanly if the receiver stops while the module is loading.
 * @param onSection - Progress callback for each completed section.
 * @param signal - Optional cancellation signal.
 * @returns The deeply frozen capability report.
 */
async function runLazyProbe(
    onSection: Parameters<ProbeRunner>[0],
    signal?: Parameters<ProbeRunner>[1]
): Promise<CapabilityReport> {
    if (signal?.isCancelled() === true) {
        throw new Error('probe cancelled');
    }

    const runner = await awaitWithCancel(getProbeRunner(), signal);

    return runner(onSection, signal);
}

/**
 * Create a StreamEnginePort wrapper that dynamically imports the streaming
 * bundle on the first STREAM_START so Cast cold launch parses only the core
 * receiver shell.
 * @param stage - Fullscreen stage container port.
 * @returns Frozen lazy StreamEnginePort.
 */
function createLazyStreamEngine(stage: StreamStagePort): StreamEnginePort {
    let enginePromise: Promise<StreamEnginePort> | null = null;
    let loadedEngine: StreamEnginePort | null = null;
    let startToken = 0;

    const watchEngineLoad = async (
        pending: Promise<StreamEnginePort>
    ): Promise<void> => {
        try {
            loadedEngine = await pending;
        } catch {
            if (enginePromise === pending) {
                enginePromise = null;
            }
        }
    };
    const loadEngine = async (): Promise<StreamEnginePort> => {
        const { createStreamEngine } = await import('./stream/streamEngine');

        return createStreamEngine(window, stage);
    };
    const getEngine = async (): Promise<StreamEnginePort> => {
        if (enginePromise !== null) {
            return enginePromise;
        }

        const pending = loadEngine();

        enginePromise = pending;
        void watchEngineLoad(pending);

        return pending;
    };
    const startAfterLoad = async (
        request: StreamStartRequest,
        token: number
    ): Promise<StreamOfferResult> => {
        const engine = await getEngine();

        if (token !== startToken) {
            throw new Error('stream start superseded');
        }

        return engine.start(request);
    };

    return Object.freeze({
        addIceCandidate: async (
            sessionId: string,
            candidate: StreamIceInput
        ): Promise<void> => {
            if (loadedEngine === null) {
                throw new Error('unknown or inactive stream session');
            }

            await loadedEngine.addIceCandidate(sessionId, candidate);
        },
        applyAnswer: async (sessionId: string, sdp: string): Promise<void> => {
            if (loadedEngine === null) {
                throw new Error('unknown or inactive stream session');
            }

            await loadedEngine.applyAnswer(sessionId, sdp);
        },
        getMetrics: async (): Promise<StreamMetricsSnapshot> => {
            if (loadedEngine === null) {
                return Promise.resolve(IDLE_STREAM_METRICS);
            }

            return loadedEngine.getMetrics();
        },
        setSyncDelay: (videoSyncDelayMs: number): void => {
            if (loadedEngine === null) {
                throw new Error('unknown or inactive stream session');
            }

            loadedEngine.setSyncDelay(videoSyncDelayMs);
        },
        start: async (
            request: StreamStartRequest
        ): Promise<StreamOfferResult> => {
            startToken += 1;

            if (loadedEngine !== null) {
                return loadedEngine.start(request);
            }

            return startAfterLoad(request, startToken);
        },
        stop: (): void => {
            startToken += 1;

            if (loadedEngine !== null) {
                loadedEngine.stop();
            } else {
                stage.clear();
            }
        }
    });
}

renderer.setVersion(`Dish Cast receiver ${version}`);

try {
    if (typeof cast === 'undefined') {
        throw new Error('Cast receiver framework did not load');
    }

    const streamStage = createDomStreamStage(
        document,
        requireStreamStage(document)
    );
    const receiver = createReceiver({
        castRuntime: createCafRuntime(cast),
        now: (): number => window.performance.now(),
        overlay: createOverlayRenderer(document),
        renderer,
        runProbe: runLazyProbe,
        streamEngine: createLazyStreamEngine(streamStage),
        timers: {
            clear: (id: number): void => {
                window.clearTimeout(id);
            },
            schedule: (callback: () => void, ms: number): number =>
                window.setTimeout(callback, ms)
        },
        version
    });

    receiver.start();
    window.addEventListener(
        'pagehide',
        () => {
            receiver.shutdown();
        },
        { once: true }
    );
} catch (error) {
    renderer.setStatus(`Receiver failed to start: ${describeError(error)}`);
}
