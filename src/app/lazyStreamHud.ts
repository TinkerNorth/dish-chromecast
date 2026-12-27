import type { CaptureStrategy } from '../domain/protocol';
import type { HudMode, StreamHudPort } from './streamHud';

export type StreamHudLoader = () => Promise<StreamHudPort>;

interface LazyHudState {
    loaded: StreamHudPort | null;
    pending: Promise<StreamHudPort> | null;
    startToken: number;
}

/**
 * Start the HUD once it has loaded, unless a later start or stop superseded
 * this request meanwhile. Concurrent starts share one in-flight load promise
 * so the HUD is never loaded twice or overwritten out of order; a failed load
 * clears pending so the next start retries.
 * @param state - Lazy HUD state.
 * @param load - HUD loader.
 * @param token - Start token taken when the request arrived.
 * @param mode - HUD mode.
 * @param isCurrent - Whether the stream the HUD belongs to is still active.
 * @param captureStrategy - Optional capture strategy from Satellite.
 * @returns A promise that always resolves once the request is handled.
 */
async function startAfterLoad(
    state: LazyHudState,
    load: StreamHudLoader,
    token: number,
    mode: HudMode,
    isCurrent: () => boolean,
    captureStrategy: CaptureStrategy | null
): Promise<void> {
    const pending = (state.pending ??= load());
    let hud: StreamHudPort;

    try {
        hud = await pending;
    } catch {
        if (state.pending === pending) {
            state.pending = null;
        }

        return;
    }

    state.loaded = hud;
    state.pending = null;

    if (token === state.startToken) {
        hud.start(mode, isCurrent, captureStrategy);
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
    const state: LazyHudState = { loaded: null, pending: null, startToken: 0 };

    return Object.freeze({
        start: (
            mode: HudMode,
            isCurrent: () => boolean,
            captureStrategy: CaptureStrategy | null = null
        ): void => {
            state.startToken += 1;

            if (state.loaded !== null) {
                state.loaded.start(mode, isCurrent, captureStrategy);

                return;
            }

            void startAfterLoad(
                state,
                load,
                state.startToken,
                mode,
                isCurrent,
                captureStrategy
            );
        },
        stop: (): void => {
            state.startToken += 1;
            state.loaded?.stop();
        }
    });
}
