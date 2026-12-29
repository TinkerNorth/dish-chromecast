import { isNotSupportedError } from '../domain/report';
import { applyReceiverLatencyHint, startVideoPlayback } from './guards';
import { createPeerIceControl } from './peerControl';
import type {
    ActiveStreamSession,
    StreamMediaTrackLike,
    StreamMetricsSnapshot,
    StreamOfferResult,
    StreamRtpReceiverLike,
    StreamScope,
    StreamStagePort,
    StreamStartRequest,
    StreamTransceiverLike
} from './types';
import { attachSessionChannels, startFrameCheck } from './webrtcDataChannels';
import { collectWebRtcMediaMetrics } from './webrtcMediaMetrics';
import {
    createWebRtcSessionCore,
    effectiveVideoHintMs,
    notifyRendering,
    stopWebRtcSession,
    type WebRtcSessionCore
} from './webrtcSessionCore';
import { startVideoFrameLoop } from './webrtcVideoFrames';

export interface StartedStreamSession {
    readonly offer: StreamOfferResult;
    readonly session: ActiveStreamSession;
}

interface WebRtcTransceivers {
    readonly audio: StreamTransceiverLike | null;
    readonly video: StreamTransceiverLike;
}

interface WebRtcTrackEvent {
    readonly receiver?: StreamRtpReceiverLike;
    readonly track: StreamMediaTrackLike;
}

/**
 * Re-apply the video latency hint and the audio 0 ms floor to the transceivers.
 * @param core - WebRTC session core.
 * @param transceivers - Session transceivers.
 */
function reapplyLatencyHints(
    core: WebRtcSessionCore,
    transceivers: WebRtcTransceivers
): void {
    applyReceiverLatencyHint(
        transceivers.video.receiver,
        effectiveVideoHintMs(core)
    );

    if (transceivers.audio !== null) {
        applyReceiverLatencyHint(transceivers.audio.receiver, 0);
    }
}

/**
 * Add a remote track to the media stream, apply its receiver latency hint
 * and start playback.
 * @param core - WebRTC session core.
 * @param transceivers - Session transceivers (receiver fallbacks).
 * @param event - RTCTrackEvent-like payload.
 */
function handleRemoteTrack(
    core: WebRtcSessionCore,
    transceivers: WebRtcTransceivers,
    event: WebRtcTrackEvent
): void {
    if (core.state.stopped) {
        return;
    }

    core.mediaStream.addTrack(event.track);

    if (event.track.kind === 'video') {
        applyReceiverLatencyHint(
            event.receiver ?? transceivers.video.receiver,
            effectiveVideoHintMs(core)
        );
    } else {
        const audioReceiver =
            event.receiver ??
            (transceivers.audio === null
                ? undefined
                : transceivers.audio.receiver);

        if (audioReceiver !== undefined) {
            applyReceiverLatencyHint(audioReceiver, 0);
        }
    }

    void startVideoPlayback(
        core.video,
        () => core.state.stopped,
        (reason) => {
            core.health.reportFailed(
                isNotSupportedError(reason) ? 'unsupported' : 'start-failed'
            );
        }
    );
}

/**
 * Wire transceivers, connection health, DataChannels, track handling,
 * rVFC/rAF loops and ICE control, then create and apply the local SDP offer.
 * @param core - WebRTC session core.
 * @returns Initial SDP offer and active session handle.
 */
async function negotiateWebRtcSession(
    core: WebRtcSessionCore
): Promise<StartedStreamSession> {
    const { pc, request } = core;
    const video = pc.addTransceiver('video', { direction: 'recvonly' });
    const audio =
        request.audio && !core.useDcAudio
            ? pc.addTransceiver('audio', { direction: 'recvonly' })
            : null;
    const transceivers: WebRtcTransceivers = { audio, video };

    reapplyLatencyHints(core, transceivers);
    core.health.watchPeer(pc);
    attachSessionChannels(core);
    pc.ontrack = (event): void => {
        handleRemoteTrack(core, transceivers, event);
    };
    startVideoFrameLoop(core);
    core.video.onFirstPicture(() => {
        notifyRendering(core);
    });
    core.rafTracker.start();

    if (request.frameKeepalive) {
        startFrameCheck(core);
    }

    const peerControl = createPeerIceControl(
        pc,
        request.sessionId,
        request.onIceCandidate,
        () => core.state.stopped
    );
    const sdp = await peerControl.createAndSetOffer();

    return Object.freeze({
        offer: Object.freeze({ sdp, sessionId: request.sessionId }),
        session: Object.freeze({
            addIceCandidate: peerControl.addIceCandidate,
            applyAnswer: async (answerSdp: string): Promise<void> => {
                await peerControl.applyAnswer(answerSdp);
                reapplyLatencyHints(core, transceivers);
            },
            getMetrics: async (): Promise<StreamMetricsSnapshot> =>
                collectWebRtcMediaMetrics(core),
            sessionId: request.sessionId,
            setSyncDelay: (nextDelayMs: number): void => {
                if (core.state.stopped) {
                    return;
                }

                core.state.videoSyncDelayMs = nextDelayMs;
                applyReceiverLatencyHint(
                    transceivers.video.receiver,
                    effectiveVideoHintMs(core)
                );
            },
            stop: (): void => {
                stopWebRtcSession(core);
            }
        })
    });
}

/**
 * Start a WebRTC Media streaming session (recvonly video + optional audio +
 * unreliable 'meta' DataChannel for RTT and per-frame E2E latency matching).
 * Any setup or offer failure tears the partially built session down.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param request - Normalized stream start parameters.
 * @returns Initial SDP offer and active session handle.
 */
export async function startWebRtcMediaSession(
    scope: StreamScope,
    stage: StreamStagePort,
    request: StreamStartRequest
): Promise<StartedStreamSession> {
    const core = createWebRtcSessionCore(scope, stage, request);

    try {
        return await negotiateWebRtcSession(core);
    } catch (error) {
        stopWebRtcSession(core);
        throw error;
    }
}
