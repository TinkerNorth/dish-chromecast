import type { CaptureStrategy } from '../domain/protocol';
import {
    createLazyState,
    loadLazyResource,
    type LazyLoaderState
} from './lazyStreamEngine';
import type { HudMode, StreamHudPort } from './streamHud';

export type StreamHudLoader = () => Promise<StreamHudPort>;

/**
 * Start the HUD once it has loaded, unless a later start or stop superseded
 * this request meanwhile. Concurrent starts share one in-flight load promise
 * so the HUD is never loaded twice or overwritten out of order; a failed load
 * clears pending so the next start retries.
 * @param state - Lazy HUD state.
 * @param load - HUD loader.
 * @param token - Start token taken when the request arrived.
 * @param apply - Callback invoking start on the loaded HUD.
 * @returns A promise that always resolves once the request is handled.
 */
async function startAfterLoad(
    state: LazyLoaderState<StreamHudPort>,
    load: StreamHudLoader,
    token: number,
    apply: (hud: StreamHudPort) => void
): Promise<void> {
    try {
        const hud = await loadLazyResource(state, load);

        if (token === state.startToken) {
            apply(hud);
        }
    } catch {
        // Leave pending cleared so the next start retries.
    }
}

/**
 * Create a StreamHudPort that loads the real HUD the first time one starts,
 * so Cast cold launch never parses the HUD's view model and DOM code. The
 * HUD only ever starts after a stream rendered, by which time the stream
 * bundle it ships in has loaded. Stopping before the load does nothing but
 * cancel a pending start.
 * @param load - Loader resolving the real HUD (a dynamic import).
 * @returns Frozen lazy StreamHudPort.
 */
export function createLazyStreamHud(load: StreamHudLoader): StreamHudPort {
    const state = createLazyState<StreamHudPort>();

    return Object.freeze({
        start: (
            mode: HudMode,
            readViewerCount: () => number | null,
            captureStrategy: CaptureStrategy | null = null,
            hdr10 = false
        ): void => {
            state.startToken += 1;

            if (state.loaded !== null) {
                state.loaded.start(
                    mode,
                    readViewerCount,
                    captureStrategy,
                    hdr10
                );

                return;
            }

            void startAfterLoad(state, load, state.startToken, (hud) => {
                hud.start(mode, readViewerCount, captureStrategy, hdr10);
            });
        },
        stop: (): void => {
            state.startToken += 1;

            if (state.loaded !== null) {
                state.loaded.stop();
            }
        }
    });
}
