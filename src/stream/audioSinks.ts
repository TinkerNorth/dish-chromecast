import type { WebCodecsAudioRenderMode } from '../domain/protocol';
import { createMstgAudioSink } from './audioMstgSink';
import { isAudioMstgCtor, isMediaStreamCtor } from './guards';
import type { StreamAudioSink, StreamScope, StreamStagePort } from './types';
import { createWebAudioSink } from './webAudioSink';

/**
 * Instantiate the requested WebCodecs audio sink, preferring MSTG in auto mode
 * with automatic fallback to Web Audio when MSTG is unavailable or throws.
 * @param requested - Requested audio render backend (auto, mstg or webaudio).
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @returns Frozen StreamAudioSink.
 */
export function createAudioSink(
    requested: WebCodecsAudioRenderMode,
    scope: StreamScope,
    stage: StreamStagePort
): StreamAudioSink {
    switch (requested) {
        case 'mstg':
            return createMstgAudioSink(scope, stage);
        case 'webaudio':
            return createWebAudioSink(scope);
        case 'auto': {
            if (
                isAudioMstgCtor(scope.MediaStreamTrackGenerator) &&
                isMediaStreamCtor(scope.MediaStream)
            ) {
                try {
                    return createMstgAudioSink(scope, stage);
                } catch {
                    // Fall back to Web Audio when audio MSTG construction fails.
                }
            }

            return createWebAudioSink(scope);
        }
    }
}
