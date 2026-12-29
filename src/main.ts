import { version } from '../package.json';
import { createLazyProbeRunner } from './app/lazyProbeRunner';
import { createLazyStreamEngine } from './app/lazyStreamEngine';
import { createLazyStreamHud } from './app/lazyStreamHud';
import { createReceiver } from './app/receiver';
import { showScreen } from './app/receiverProjection';
import type { StreamBundle } from './app/streamBundle';
import { createCafRuntime, readCafDisplayHints } from './cast/cafRuntime';
import './css/dish-tokens.css';
import './css/screen.css';
import { measureDisplay } from './domain/display';
import type { DisplaySize } from './domain/protocol';
import { deriveBootFailureView } from './domain/receiverView';
import type { StreamWords } from './domain/streamWords';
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

let loadedStreamWords: StreamWords | null = null;

/**
 * Dynamically import the probe-free stream bundle once for streaming and HUD,
 * caching the localized stream-phase words before engine startup completes.
 * @returns Loaded streamBundle object.
 */
async function loadStreamBundle(): Promise<StreamBundle> {
    const bundle = (await import('./app/streamBundle')).streamBundle;

    loadedStreamWords = bundle.streamWordsFor(words.lang);

    return bundle;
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
        const hints = readCafDisplayHints(cast);

        return measureDisplay(window, hints.is4k, false, hints);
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
        readStreamWords: (): StreamWords | null => loadedStreamWords,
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

    const shutdown = (): void => {
        receiver.shutdown();
    };

    window.addEventListener('beforeunload', shutdown, { once: true });
    window.addEventListener('pagehide', shutdown, { once: true });
} catch (error) {
    showScreen(renderer, null, deriveBootFailureView(words));

    // The TV says one line; the remote inspector's console gets the error.
    throw error;
}
