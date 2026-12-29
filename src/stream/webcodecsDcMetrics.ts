import { lookupDhwcCodec } from '../domain/dhwc';
import { roundOrNull } from '../domain/rollingStats';
import { readWebCodecsAudioMetrics } from './audioRenderers';
import { mapPeerState } from './guards';
import type { DcContext } from './webcodecsDcContext';
import type { StreamMetricsSnapshot, StreamPeerConnectionLike } from './types';

/**
 * Advance the cold-path 2 Hz video bitrate estimate from the monotonic byte
 * counter updated on incoming video chunks.
 * @param ctx - Session context.
 * @param nowMs - Current monotonic client time in milliseconds.
 * @returns Video bitrate in kbps, or null before the second poll.
 */
function sampleVideoBitrateKbps(ctx: DcContext, nowMs: number): number | null {
    const { state } = ctx;
    const bytes = state.videoBytesReceived;
    const dtMs = nowMs - state.lastBitrateMs;

    if (dtMs > 0) {
        state.lastBitrateKbps = roundOrNull(
            ((bytes - state.lastBitrateBytes) * 8) / dtMs,
            1
        );
    }

    if (dtMs > 0 || !Number.isFinite(state.lastBitrateMs)) {
        state.lastBitrateBytes = bytes;
        state.lastBitrateMs = nowMs;
    }

    return state.lastBitrateKbps;
}

/**
 * Read a frozen metrics snapshot: a closed snapshot once stopped, otherwise
 * full telemetry.
 * @param ctx - Session context.
 * @param pc - Session RTCPeerConnection.
 * @returns Frozen StreamMetricsSnapshot.
 */
export function readDcMetricsSnapshot(
    ctx: DcContext,
    pc: StreamPeerConnectionLike
): StreamMetricsSnapshot {
    const { renderer, request, state } = ctx;

    if (state.stopped) {
        return Object.freeze({
            metrics: null,
            mode: 'webcodecs-dc',
            sessionId: request.sessionId,
            state: 'closed'
        });
    }

    const nowMs = ctx.scope.performance.now();
    const playback =
        renderer.getPlaybackQuality === undefined
            ? null
            : renderer.getPlaybackQuality();
    const decodeStats = ctx.decodeWindow.percentiles();
    const drawStats = ctx.drawWindow.percentiles();
    const presentStats = ctx.presentE2eWindow.percentiles();
    const codecSpec = lookupDhwcCodec(state.decoderConfiguredCodec);
    const rendererDropped =
        renderer.droppedCount === undefined ? 0 : renderer.droppedCount();

    return Object.freeze({
        metrics: Object.freeze({
            ...readWebCodecsAudioMetrics(
                ctx.audio.pipeline,
                ctx.audio.initError
            ),
            arrivalE2eP50Ms: ctx.arrivalE2eWindow.percentiles().p50,
            bitrateKbps: sampleVideoBitrateKbps(ctx, nowMs),
            channelsRefused: state.channelsRefused,
            codec: codecSpec === null ? null : codecSpec.name,
            decodeP50Ms: decodeStats.p50,
            decodeP95Ms: decodeStats.p95,
            drawP50Ms: drawStats.p50,
            drawP95Ms: drawStats.p95,
            fps: ctx.decodeFpsWindow.fps(nowMs),
            frameHeight: state.frameHeight,
            framesDecoded: state.framesDecoded,
            framesDropped:
                state.framesDropped +
                ctx.reassembler.droppedIncomplete() +
                rendererDropped,
            frameWidth: state.frameWidth,
            hdr10: state.hdr10,
            keyframeRequests: ctx.keyframeGate.count(),
            present: request.present,
            presentE2eP50Ms: presentStats.p50,
            presentE2eP95Ms: presentStats.p95,
            qMax: state.qMax,
            rafFps: ctx.rafTracker.fps(),
            render: renderer.kind,
            rttMs: ctx.clockSync.rttMinMs(),
            unorderedVideo: request.unorderedVideo,
            videoPlaybackDropped:
                playback === null ? null : playback.droppedVideoFrames,
            videoPlaybackTotal:
                playback === null ? null : playback.totalVideoFrames
        }),
        mode: 'webcodecs-dc',
        sessionId: request.sessionId,
        state: mapPeerState(pc)
    });
}
