import { version } from '../package.json';
import { createReceiver } from './app/receiver';
import { createCafRuntime } from './cast/cafRuntime';
import './css/screen.css';
import { runProbe } from './probe/runProbe';
import { createScreenRenderer } from './ui/screen';

const receiver = createReceiver({
    castRuntime: createCafRuntime(),
    renderer: createScreenRenderer(document),
    runProbe: (onSection) =>
        runProbe(window, {
            audioResumeWaitMs: 1000,
            audioSettleMs: 500,
            frameRateMs: 3000,
            now: (): string => new Date().toISOString(),
            onSection,
            receiverVersion: version,
            sectionTimeoutMs: 10_000
        }),
    timers: {
        clear: (id: number): void => {
            window.clearTimeout(id);
        },
        schedule: (callback: () => void, ms: number): number =>
            window.setTimeout(callback, ms)
    },
    version
});

window.addEventListener(
    'pagehide',
    () => {
        receiver.shutdown();
    },
    { once: true }
);

receiver.start();
