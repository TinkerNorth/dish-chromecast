import { version } from '../package.json';
import { createReceiver } from './app/receiver';
import { createCafRuntime } from './cast/cafRuntime';
import './css/screen.css';
import { describeError } from './domain/report';
import { createBrowserProbeRunner } from './probe/runProbe';
import { createDomStreamStage, requireStreamStage } from './stream/stage';
import { createStreamEngine } from './stream/streamEngine';
import { createOverlayRenderer } from './ui/overlay';
import { createScreenRenderer } from './ui/screen';

const renderer = createScreenRenderer(document);

renderer.setVersion(`Northern Light Cast receiver ${version}`);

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
        runProbe: createBrowserProbeRunner(window, version),
        streamEngine: createStreamEngine(window, streamStage),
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
