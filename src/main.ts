import { version } from '../package.json';
import { createLazyProbeRunner } from './app/lazyProbeRunner';
import { createLazyStreamEngine } from './app/lazyStreamEngine';
import { createLazyStreamHud } from './app/lazyStreamHud';
import { createReceiver } from './app/receiver';
import { showScreen } from './app/receiverProjection';
import type { StreamBundle } from './app/streamBundle';
import {
    createCafRuntime,
    readCaf4kSupport,
    readCafHdrFormats,
    readCafMaxRefreshRateHz
} from './cast/cafRuntime';
import './css/dish-tokens.css';
import './css/screen.css';
import { measureDisplay } from './domain/display';
import type { DisplaySize } from './domain/protocol';
import { deriveBootFailureView } from './domain/receiverView';
import { chooseScreenWords } from './domain/words';
import { createScreenRenderer } from './ui/screen';

const renderer = createScreenRenderer(document);
const words = chooseScreenWords(window.navigator.languages);
const timers = {
    clear: (id: number): void => {
        window.clearTimeout(id);
    },
    schedule: (callback: () => void, ms: number): number =>
        window.setTimeout(callback, ms)
};

/**
 * Dynamically import the probe-free stream bundle once for streaming and HUD.
 * @returns Loaded streamBundle object.
 */
async function loadStreamBundle(): Promise<StreamBundle> {
    return (await import('./app/streamBundle')).streamBundle;
}

document.documentElement.lang = words.lang;

try {
    if (typeof cast === 'undefined') {
        throw new Error('Cast receiver framework did not load');
    }

    const streamEngine = createLazyStreamEngine(async () =>
        (await loadStreamBundle()).createEngine(window, document)
    );
    const readDisplay = (): DisplaySize | null => {
        const is4k = readCaf4kSupport(cast);

        return measureDisplay(window, is4k, false, {
            hdrFormats: readCafHdrFormats(cast),
            maxRefreshRateHz: readCafMaxRefreshRateHz(cast, is4k)
        });
    };
    const receiver = createReceiver({
        castRuntime: createCafRuntime(cast),
        display: readDisplay(),
        hud: createLazyStreamHud(async () =>
            (await loadStreamBundle()).createHud(
                window,
                document,
                streamEngine,
                timers
            )
        ),
        readDisplay,
        renderer,
        runProbe: createLazyProbeRunner(async () =>
            (await import('./probe/runProbe')).createBrowserProbeRunner(
                window,
                version
            )
        ),
        streamEngine,
        timers,
        version,
        words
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
    showScreen(renderer, null, deriveBootFailureView(words));

    // The TV says one line; the remote inspector's console gets the error.
    throw error;
}
