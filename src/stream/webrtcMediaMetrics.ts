import { extractWebRtcStats } from '../domain/webrtcStats';
import { readWebCodecsAudioMetrics } from './audioRenderers';
import { mapPeerState } from './guards';
import type { StreamMetricsSnapshot } from './types';
import type { WebRtcSessionCore } from './webrtcSessionCore';

/**
 * Poll getStats() and build a frozen WebRTC Media metrics snapshot, or a
 * closed snapshot once the session has stopped.
 * @param core - WebRTC session core.
 * @returns Frozen StreamMetricsSnapshot.
 */
export async function collectWebRtcMediaMetrics(
    core: WebRtcSessionCore
): Promise<StreamMetricsSnapshot> {
    const { pc, request, state } = core;

    if (state.stopped) {
        return Object.freeze({
            metrics: null,
            mode: 'webrtc-media',
            sessionId: request.sessionId,
            state: 'closed'
        });
    }

    const stats = await pc.getStats();
    const { cursor, ...extracted } = extractWebRtcStats(
        stats,
        state.prevStats,
        core.scope.performance.now()
    );

    state.prevStats = cursor;

    const e2eSummary = core.e2eWindow.percentiles();
    const playback = core.video.getPlaybackQuality();

    return Object.freeze({
        metrics: Object.freeze({
            ...readWebCodecsAudioMetrics(
                state.audioPipeline,
                state.audioInitError
            ),
            ...extracted,
            channelsRefused: state.channelsRefused,
            e2eMinMs: e2eSummary.min,
            e2eP50Ms: e2eSummary.p50,
            e2eP95Ms: e2eSummary.p95,
            hdr10: request.hdr10 === true,
            playbackDropped:
                playback === null ? null : playback.droppedVideoFrames,
            playbackTotal: playback === null ? null : playback.totalVideoFrames,
            presE2eP50Ms: core.presE2eWindow.percentiles().p50,
            rafFps: core.rafTracker.fps(),
            rttMs: core.clockSync.rttMinMs() ?? extracted.rttMs,
            rvfcFps: core.rvfcFpsWindow.fps(core.scope.performance.now()),
            rxInternalMs: core.rxInternalWindow.percentiles().p50
        }),
        mode: 'webrtc-media',
        sessionId: request.sessionId,
        state: mapPeerState(pc)
    });
}
