import {
    createClockSync,
    createSampleWindow,
    roundOrNull
} from '../domain/nlwc';
import type { WebRtcMediaMetrics } from '../domain/protocol';
import { deepFreeze } from '../domain/report';
import {
    createMetaFrameTable,
    extractWebRtcStats,
    parseMetaChannelMessage,
    type WebRtcStatsCursor
} from '../domain/webrtcStats';
import {
    applyReceiverLatencyHint,
    isMediaStreamCtor,
    isPeerConnectionCtor,
    mapPeerState
} from './guards';
import { createPeerIceControl, createRafTracker } from './peerControl';
import type {
    ActiveStreamSession,
    StreamDataChannelLike,
    StreamIceInput,
    StreamMetricsSnapshot,
    StreamOfferResult,
    StreamScope,
    StreamStagePort,
    StreamStartRequest,
    VideoFrameMetadataLike
} from './types';

const META_PING_BURST_COUNT = 5;
const META_PING_BURST_STEP_MS = 20;
const META_PING_INTERVAL_MS = 500;
const METRIC_WINDOW_SIZE = 256;

export interface StartedStreamSession {
    readonly offer: StreamOfferResult;
    readonly session: ActiveStreamSession;
}

/**
 * Start a WebRTC Media streaming session (recvonly video + optional audio +
 * unreliable 'meta' DataChannel for RTT and per-frame E2E latency matching).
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
    if (
        !isPeerConnectionCtor(scope.RTCPeerConnection) ||
        !isMediaStreamCtor(scope.MediaStream)
    ) {
        throw new Error('WebRTC is not supported on this device');
    }

    const pc = new scope.RTCPeerConnection({ iceServers: [] });
    const mediaStream = new scope.MediaStream();
    const video = stage.mountVideo(!request.audio);

    video.setSrcObject(mediaStream);

    const clockSync = createClockSync(24);
    const e2eWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const metaChannels = new Set<StreamDataChannelLike>();
    const metaTable = createMetaFrameTable(METRIC_WINDOW_SIZE);
    const pingIntervals: number[] = [];
    const pingTimeouts: number[] = [];
    const rafTracker = createRafTracker(scope);
    const rxInternalWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    let pingSeq = 0;
    let prevStats: WebRtcStatsCursor | null = null;
    let rendered = false;
    let rvfcCount = 0;
    let rvfcFirstMs = 0;
    let rvfcHandle: number | null = null;
    let rvfcLastMs = 0;
    let stopped = false;

    const notifyRendering = (): void => {
        if (stopped || rendered) {
            return;
        }

        rendered = true;
        request.onRendering();
    };
    const stop = (): void => {
        if (stopped) {
            return;
        }

        stopped = true;
        rafTracker.stop();

        if (rvfcHandle !== null) {
            video.cancelVideoFrameCallback(rvfcHandle);
            rvfcHandle = null;
        }

        for (const id of pingTimeouts.splice(0)) {
            scope.clearTimeout(id);
        }

        for (const id of pingIntervals.splice(0)) {
            scope.clearInterval(id);
        }

        for (const channel of metaChannels) {
            channel.onopen = null;
            channel.onmessage = null;

            try {
                channel.close();
            } catch {
                continue;
            }
        }

        metaChannels.clear();

        for (const track of mediaStream.getTracks()) {
            track.stop?.();
        }

        video.pause();
        video.setSrcObject(null);
        pc.onicecandidate = null;
        pc.ondatachannel = null;
        pc.ontrack = null;
        pc.onconnectionstatechange = null;
        pc.oniceconnectionstatechange = null;
        pc.close();
        stage.clear();
    };
    const sendMetaPing = (channel: StreamDataChannelLike): void => {
        if (stopped || channel.readyState !== 'open') {
            return;
        }

        pingSeq += 1;

        try {
            channel.send(
                JSON.stringify({
                    id: pingSeq,
                    t: 'ping',
                    t0: scope.performance.now()
                })
            );
        } catch {
            return;
        }
    };
    const attachMetaChannel = (channel: StreamDataChannelLike): void => {
        metaChannels.add(channel);

        const startPings = (): void => {
            if (stopped) {
                return;
            }

            for (let index = 0; index < META_PING_BURST_COUNT; index += 1) {
                pingTimeouts.push(
                    scope.setTimeout(() => {
                        sendMetaPing(channel);
                    }, index * META_PING_BURST_STEP_MS)
                );
            }

            pingIntervals.push(
                scope.setInterval(() => {
                    sendMetaPing(channel);
                }, META_PING_INTERVAL_MS)
            );
        };

        channel.onmessage = (event): void => {
            if (stopped) {
                return;
            }

            const rxNow = scope.performance.now();
            const parsed = parseMetaChannelMessage(event.data);

            if (parsed === null) {
                return;
            }

            if (parsed.t === 'pong') {
                clockSync.recordSample(parsed.t0, parsed.senderNowMs, rxNow);
            } else {
                metaTable.record(parsed.drawMs, parsed.rtpTs);
            }
        };

        if (channel.readyState === 'open') {
            startPings();
        } else {
            channel.onopen = startPings;
        }
    };

    const videoTransceiver = pc.addTransceiver('video', {
        direction: 'recvonly'
    });

    applyReceiverLatencyHint(videoTransceiver.receiver, request.hintMs);

    if (request.audio) {
        pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    const metaChannel = pc.createDataChannel('meta', {
        maxRetransmits: 0,
        ordered: false
    });

    attachMetaChannel(metaChannel);

    pc.ondatachannel = (event): void => {
        if (!stopped && event.channel.label === 'meta') {
            attachMetaChannel(event.channel);
        }
    };

    pc.ontrack = (event): void => {
        if (stopped) {
            return;
        }

        mediaStream.addTrack(event.track);

        if (event.track.kind === 'video') {
            applyReceiverLatencyHint(
                event.receiver ?? videoTransceiver.receiver,
                request.hintMs
            );
            notifyRendering();
        }

        void video.play();
    };

    if (video.hasRvfc()) {
        const onVideoFrame = (
            now: number,
            metadata: VideoFrameMetadataLike
        ): void => {
            if (stopped) {
                return;
            }

            notifyRendering();

            const presTime = metadata.presentationTime ?? now;

            if (rvfcCount === 0) {
                rvfcFirstMs = presTime;
            }

            rvfcLastMs = presTime;
            rvfcCount += 1;

            const expDisp = metadata.expectedDisplayTime;
            const recvTime = metadata.receiveTime;

            if (
                expDisp !== undefined &&
                recvTime !== undefined &&
                recvTime > 0
            ) {
                rxInternalWindow.push(expDisp - recvTime);
            }

            const matchedDrawMs = metaTable.matchDrawMs(
                metadata.rtpTimestamp ?? null
            );

            if (matchedDrawMs !== null) {
                const clientDrawMs = clockSync.hostToClientMs(matchedDrawMs);

                if (clientDrawMs !== null) {
                    const displayMs = expDisp ?? presTime;

                    e2eWindow.push(displayMs - clientDrawMs);
                }
            }

            rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
        };

        rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
    }

    rafTracker.start();

    const peerControl = createPeerIceControl(
        pc,
        request.sessionId,
        request.onIceCandidate,
        () => stopped
    );

    let sdp: string;

    try {
        sdp = await peerControl.createAndSetOffer();
    } catch (error) {
        stop();
        throw error;
    }

    const session: ActiveStreamSession = Object.freeze({
        addIceCandidate: async (input: StreamIceInput): Promise<void> => {
            await peerControl.addIceCandidate(input);
        },
        applyAnswer: async (answerSdp: string): Promise<void> => {
            await peerControl.applyAnswer(answerSdp);
            applyReceiverLatencyHint(videoTransceiver.receiver, request.hintMs);
        },
        getMetrics: async (): Promise<StreamMetricsSnapshot> => {
            if (stopped) {
                return Object.freeze({
                    metrics: null,
                    mode: 'webrtc-media',
                    sessionId: request.sessionId,
                    state: 'closed'
                });
            }

            const stats = await pc.getStats();
            const extracted = extractWebRtcStats(
                stats,
                prevStats,
                scope.performance.now()
            );

            prevStats = extracted.cursor;

            const playback = video.getPlaybackQuality();
            const rvfcSpanSec = (rvfcLastMs - rvfcFirstMs) / 1000;
            const rvfcFps =
                rvfcCount > 1 && rvfcSpanSec > 0
                    ? roundOrNull((rvfcCount - 1) / rvfcSpanSec, 2)
                    : null;
            const metrics: WebRtcMediaMetrics = {
                audioJbDelayMs: extracted.audioJbDelayMs,
                codec: extracted.codec,
                decodeMs: extracted.decodeMs,
                e2eP50Ms: e2eWindow.percentiles().p50,
                fps: extracted.fps,
                frameHeight: extracted.frameHeight,
                framesDecoded: extracted.framesDecoded,
                framesDropped: extracted.framesDropped,
                framesReceived: extracted.framesReceived,
                frameWidth: extracted.frameWidth,
                jbDelayMs: extracted.jbDelayMs,
                playbackDropped: playback?.droppedVideoFrames ?? null,
                playbackTotal: playback?.totalVideoFrames ?? null,
                processingDelayMs: extracted.processingDelayMs,
                rafFps: rafTracker.fps(),
                rttMs: clockSync.summary().rttMinMs ?? extracted.rttMs,
                rvfcFps,
                rxInternalMs: rxInternalWindow.percentiles().p50
            };

            return deepFreeze({
                metrics,
                mode: 'webrtc-media',
                sessionId: request.sessionId,
                state: mapPeerState(pc)
            });
        },
        sessionId: request.sessionId,
        stop
    });

    return Object.freeze({
        offer: Object.freeze({ sdp, sessionId: request.sessionId }),
        session
    });
}
