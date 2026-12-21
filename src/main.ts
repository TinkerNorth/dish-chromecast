import { version } from '../package.json';
import { createLazyProbeRunner } from './app/lazyProbeRunner';
import { createLazyStreamEngine } from './app/lazyStreamEngine';
import { createReceiver, type ProbeRunner } from './app/receiver';
import { createCafRuntime } from './cast/cafRuntime';
import './css/screen.css';
import { describeError } from './domain/report';
import { createDomStreamStage, requireStreamStage } from './stream/stage';
import type { StreamEnginePort, StreamStagePort } from './stream/types';
import { createOverlayRenderer } from './ui/overlay';
import { createScreenRenderer } from './ui/screen';

const renderer = createScreenRenderer(document);

/**
 * Dynamically import the probe module and bind it to window and version.
 * Kept here so Vite splits the probe bundle out of the cold-boot chunk.
 * @returns Browser probe runner.
 */
async function loadProbeRunner(): Promise<ProbeRunner> {
    const { createBrowserProbeRunner } = await import('./probe/runProbe');

    return createBrowserProbeRunner(window, version);
}

/**
 * Dynamically import the streaming module and bind it to window and stage.
 * Kept here so Vite splits the streaming bundle out of the cold-boot chunk.
 * @param stage - Fullscreen stage container port.
 * @returns Stream engine.
 */
async function loadStreamEngine(
    stage: StreamStagePort
): Promise<StreamEnginePort> {
    const { createStreamEngine } = await import('./stream/streamEngine');

    return createStreamEngine(window, stage);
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
        runProbe: createLazyProbeRunner(loadProbeRunner),
        streamEngine: createLazyStreamEngine(
            async () => loadStreamEngine(streamStage),
            streamStage
        ),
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
