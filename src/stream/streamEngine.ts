import type {
    ActiveStreamSession,
    StreamEnginePort,
    StreamIceInput,
    StreamMetricsSnapshot,
    StreamOfferResult,
    StreamScope,
    StreamStagePort,
    StreamStartRequest
} from './types';
import { startWebCodecsDcSession } from './webcodecsDcSession';
import { startWebRtcMediaSession } from './webrtcMediaSession';

const IDLE_METRICS: StreamMetricsSnapshot = Object.freeze({
    metrics: null,
    mode: null,
    sessionId: null,
    state: 'idle'
});

/**
 * Create the browser streaming engine supporting both WebRTC Media and
 * WebCodecs-over-DataChannel sessions with single-session isolation and clean
 * cancellation across restarts or stops.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @returns Frozen StreamEnginePort.
 */
export function createStreamEngine(
    scope: StreamScope,
    stage: StreamStagePort
): StreamEnginePort {
    let active: ActiveStreamSession | null = null;
    let startToken = 0;

    const stop = (): void => {
        startToken += 1;

        const current = active;

        active = null;

        if (current !== null) {
            current.stop();
        }
    };

    const requireActive = (sessionId?: string): ActiveStreamSession => {
        if (
            active === null ||
            (sessionId !== undefined && active.sessionId !== sessionId)
        ) {
            throw new Error('inactive session');
        }

        return active;
    };

    return Object.freeze({
        addIceCandidate: async (
            sessionId: string,
            candidate: StreamIceInput
        ): Promise<void> => {
            await requireActive(sessionId).addIceCandidate(candidate);
        },
        applyAnswer: async (sessionId: string, sdp: string): Promise<void> => {
            await requireActive(sessionId).applyAnswer(sdp);
        },
        getMetrics: async (): Promise<StreamMetricsSnapshot> =>
            active === null ? IDLE_METRICS : active.getMetrics(),
        setSyncDelay: (videoSyncDelayMs: number): void => {
            requireActive().setSyncDelay(videoSyncDelayMs);
        },
        start: async (
            request: StreamStartRequest
        ): Promise<StreamOfferResult> => {
            stop();

            const token = startToken;
            const started =
                request.mode === 'webrtc-media'
                    ? await startWebRtcMediaSession(scope, stage, request)
                    : await startWebCodecsDcSession(scope, stage, request);

            if (token !== startToken) {
                started.session.stop();
                throw new Error('start superseded');
            }

            active = started.session;

            return started.offer;
        },
        stop
    });
}
