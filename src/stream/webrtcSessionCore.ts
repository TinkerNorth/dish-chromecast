import { createClockSync, type ClockSyncTracker } from '../domain/dhpp';
import { describeError } from '../domain/report';
import {
    createFpsWindow,
    createSampleWindow,
    type FpsWindow,
    type SampleWindow
} from '../domain/rollingStats';
import {
    createMetaFrameTable,
    type MetaFrameTable,
    type WebRtcStatsCursor
} from '../domain/webrtcStats';
import {
    createWebCodecsAudioPipeline,
    type WebCodecsAudioPipeline
} from './audioRenderers';
import { isMediaStreamCtor, isPeerConnectionCtor } from './guards';
import { createRafTracker, type RafTracker } from './peerControl';
import type {
    StreamDataChannelLike,
    StreamMediaStreamLike,
    StreamPeerConnectionLike,
    StreamScope,
    StreamStagePort,
    StreamStartRequest,
    StreamVideoHandle
} from './types';

const CLOCK_SYNC_WINDOW_SIZE = 24;
const METRIC_WINDOW_SIZE = 256;

export interface WebRtcSessionState {
    audioInitError: string | null;
    audioPipeline: WebCodecsAudioPipeline | null;
    pingSeq: number;
    prevStats: WebRtcStatsCursor | null;
    rendered: boolean;
    rvfcHandle: number | null;
    stopped: boolean;
    videoSyncDelayMs: number;
}

export interface WebRtcSessionCore {
    readonly channels: Set<StreamDataChannelLike>;
    readonly clockSync: ClockSyncTracker;
    readonly e2eWindow: SampleWindow;
    readonly mediaStream: StreamMediaStreamLike;
    readonly metaTable: MetaFrameTable;
    readonly pc: StreamPeerConnectionLike;
    readonly pingIntervals: number[];
    readonly pingTimeouts: number[];
    readonly presE2eWindow: SampleWindow;
    readonly rafTracker: RafTracker;
    readonly request: StreamStartRequest;
    readonly rvfcFpsWindow: FpsWindow;
    readonly rxInternalWindow: SampleWindow;
    readonly scope: StreamScope;
    readonly stage: StreamStagePort;
    readonly state: WebRtcSessionState;
    readonly useDcAudio: boolean;
    readonly video: StreamVideoHandle;
}

/**
 * Create the optional DataChannel audio pipeline, capturing initialization
 * failures as an audio error instead of failing the video session.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param request - Normalized stream start parameters.
 * @param clockSync - Shared clock sync tracker.
 * @returns Pipeline (or null) with the initialization error (or null).
 */
function createDcAudioPipeline(
    scope: StreamScope,
    stage: StreamStagePort,
    request: StreamStartRequest,
    clockSync: ClockSyncTracker
): Pick<WebRtcSessionState, 'audioInitError' | 'audioPipeline'> {
    try {
        return {
            audioInitError: null,
            audioPipeline: createWebCodecsAudioPipeline(
                request.audioRender,
                scope,
                stage,
                clockSync
            )
        };
    } catch (error) {
        return { audioInitError: describeError(error), audioPipeline: null };
    }
}

/**
 * Allocate the peer connection, media stream, video surface, rolling stats
 * windows, optional DataChannel audio pipeline and mutable session state.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param request - Normalized stream start parameters.
 * @returns Frozen WebRtcSessionCore.
 */
export function createWebRtcSessionCore(
    scope: StreamScope,
    stage: StreamStagePort,
    request: StreamStartRequest
): WebRtcSessionCore {
    if (
        !isPeerConnectionCtor(scope.RTCPeerConnection) ||
        !isMediaStreamCtor(scope.MediaStream)
    ) {
        throw new Error('WebRTC is not supported on this device');
    }

    const pc = new scope.RTCPeerConnection({ iceServers: [] });
    const mediaStream = new scope.MediaStream();
    const useDcAudio = request.audio && request.dcAudio;
    const video = stage.mountVideo(!request.audio || useDcAudio);

    video.setSrcObject(mediaStream);

    const clockSync = createClockSync(CLOCK_SYNC_WINDOW_SIZE);
    const audio = useDcAudio
        ? createDcAudioPipeline(scope, stage, request, clockSync)
        : { audioInitError: null, audioPipeline: null };

    return Object.freeze({
        channels: new Set<StreamDataChannelLike>(),
        clockSync,
        e2eWindow: createSampleWindow(METRIC_WINDOW_SIZE),
        mediaStream,
        metaTable: createMetaFrameTable(METRIC_WINDOW_SIZE),
        pc,
        pingIntervals: [],
        pingTimeouts: [],
        presE2eWindow: createSampleWindow(METRIC_WINDOW_SIZE),
        rafTracker: createRafTracker(scope),
        request,
        rvfcFpsWindow: createFpsWindow(),
        rxInternalWindow: createSampleWindow(METRIC_WINDOW_SIZE),
        scope,
        stage,
        state: {
            ...audio,
            pingSeq: 0,
            prevStats: null,
            rendered: false,
            rvfcHandle: null,
            stopped: false,
            videoSyncDelayMs: request.videoSyncDelayMs
        },
        useDcAudio,
        video
    });
}

/**
 * Resolve the video receiver latency hint: a positive sync delay overrides
 * the requested hint.
 * @param core - WebRTC session core.
 * @returns Latency hint in milliseconds, or null for the browser default.
 */
export function effectiveVideoHintMs(core: WebRtcSessionCore): number | null {
    const { videoSyncDelayMs } = core.state;

    return videoSyncDelayMs > 0 ? videoSyncDelayMs : core.request.hintMs;
}

/**
 * Report first rendered video exactly once while the session is live.
 * @param core - WebRTC session core.
 */
export function notifyRendering(core: WebRtcSessionCore): void {
    if (core.state.stopped || core.state.rendered) {
        return;
    }

    core.state.rendered = true;
    core.request.onRendering();
}

/**
 * Detach and close a DataChannel during teardown.
 * @param channel - Session DataChannel.
 */
function closeChannel(channel: StreamDataChannelLike): void {
    channel.onopen = null;
    channel.onmessage = null;

    try {
        channel.close();
    } catch {
        // close() can throw while the channel is already closing; its
        // handlers are detached, so teardown continues with the next one.
    }
}

/**
 * Detach every peer connection handler and close the connection.
 * @param pc - Session peer connection.
 */
function closePeerConnection(pc: StreamPeerConnectionLike): void {
    pc.onicecandidate = null;
    pc.ondatachannel = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    pc.oniceconnectionstatechange = null;
    pc.close();
}

/**
 * Tear the session down once: cancel rAF, rVFC and ping timers, close
 * channels, tracks and the peer connection, destroy audio and clear the stage.
 * @param core - WebRTC session core.
 */
export function stopWebRtcSession(core: WebRtcSessionCore): void {
    const { scope, state, video } = core;

    if (state.stopped) {
        return;
    }

    state.stopped = true;
    core.rafTracker.stop();

    if (state.rvfcHandle !== null) {
        video.cancelVideoFrameCallback(state.rvfcHandle);
        state.rvfcHandle = null;
    }

    for (const id of core.pingTimeouts.splice(0)) {
        scope.clearTimeout(id);
    }

    for (const id of core.pingIntervals.splice(0)) {
        scope.clearInterval(id);
    }

    for (const channel of core.channels) {
        closeChannel(channel);
    }

    core.channels.clear();

    for (const track of core.mediaStream.getTracks()) {
        track.stop?.();
    }

    video.pause();
    video.setSrcObject(null);
    closePeerConnection(core.pc);
    state.audioPipeline?.destroy();
    core.stage.clear();
}
