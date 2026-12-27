import { version } from '../package.json';
import { createLazyProbeRunner } from './app/lazyProbeRunner';
import { createLazyStreamEngine } from './app/lazyStreamEngine';
import { createLazyStreamHud } from './app/lazyStreamHud';
import { createReceiver, type ProbeRunner } from './app/receiver';
import { showScreen } from './app/receiverProjection';
import type { StreamHudPort } from './app/streamHud';
import type { LazyParts } from './app/streamParts';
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
import type { StreamEnginePort } from './stream/types';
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
 * Dynamically import the shared lazy bundle once for probing, streaming and HUD.
 * @returns Loaded lazyParts object.
 */
async function loadLazyParts(): Promise<LazyParts> {
    const { lazyParts } = await import('./app/streamParts');

    return lazyParts;
}

/**
 * Dynamically import the probe runner from the shared lazy bundle and bind it
 * to window and version. Kept here so Vite splits probing out of cold boot.
 * @returns Browser probe runner.
 */
async function loadProbeRunner(): Promise<ProbeRunner> {
    const parts = await loadLazyParts();

    return parts.createProbe(window, version);
}

/**
 * Dynamically import the stream bundle and bind its engine to window and
 * stage. Kept here so Vite splits streaming out of the cold-boot chunk.
 * @returns Stream engine.
 */
async function loadStreamEngine(): Promise<StreamEnginePort> {
    const parts = await loadLazyParts();

    return parts.createEngine(window, document);
}

/**
 * Dynamically import the stream bundle and build the stats HUD over the
 * stream engine. A stream only shows its HUD after it rendered, so the bundle
 * is already loaded by then.
 * @param streamEngine - Stream engine the HUD reads its metrics from.
 * @returns Stream stats HUD.
 */
async function loadStreamHud(
    streamEngine: StreamEnginePort
): Promise<StreamHudPort> {
    const parts = await loadLazyParts();

    return parts.createHud(window, document, streamEngine, timers);
}

document.documentElement.lang = words.lang;

try {
    if (typeof cast === 'undefined') {
        throw new Error('Cast receiver framework did not load');
    }

    const streamEngine = createLazyStreamEngine(loadStreamEngine);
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
        hud: createLazyStreamHud(async () => loadStreamHud(streamEngine)),
        readDisplay,
        renderer,
        runProbe: createLazyProbeRunner(loadProbeRunner),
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
