import { createClockSync } from '../domain/dhpp';
import { decodeDhwaPacket } from '../domain/dhwa';
import { createFpsWindow, createSampleWindow } from '../domain/rollingStats';
import type { WebRtcMediaMetrics } from '../domain/protocol';
import { describeError } from '../domain/report';
import {
    createMetaFrameTable,
    extractWebRtcStats,
    parseMetaChannelMessage,
    type WebRtcStatsCursor
} from '../domain/webrtcStats';
import {
    createWebCodecsAudioPipeline,
    readWebCodecsAudioMetrics,
    type WebCodecsAudioPipeline
} from './audioRenderers';
import {
    applyReceiverLatencyHint,
    isMediaStreamCtor,
    isPeerConnectionCtor,
    mapPeerState,
    toBinaryBytes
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
    const useDcAudio = request.audio && request.dcAudio;
    const video = stage.mountVideo(!request.audio || useDcAudio);

    video.setSrcObject(mediaStream);

    const channels = new Set<StreamDataChannelLike>();
    const clockSync = createClockSync(24);
    const e2eWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const metaTable = createMetaFrameTable(METRIC_WINDOW_SIZE);
    const pingIntervals: number[] = [];
    const pingTimeouts: number[] = [];
    const presE2eWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const rafTracker = createRafTracker(scope);
    const rvfcFpsWindow = createFpsWindow();
    const rxInternalWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    let audioInitError: string | null = null;
    let audioPipeline: WebCodecsAudioPipeline | null = null;

    if (useDcAudio) {
        try {
            audioPipeline = createWebCodecsAudioPipeline(
                request.audioRender,
                scope,
                stage,
                clockSync
            );
        } catch (error) {
            audioInitError = describeError(error);
        }
    }

    let pingSeq = 0;
    let prevStats: WebRtcStatsCursor | null = null;
    let rendered = false;
    let rvfcHandle: number | null = null;
    let stopped = false;
    let videoSyncDelayMs = request.videoSyncDelayMs;

    const effectiveVideoHintMs = (): number | null =>
        videoSyncDelayMs > 0 ? videoSyncDelayMs : request.hintMs;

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

        for (const channel of channels) {
            channel.onopen = null;
            channel.onmessage = null;

            try {
                channel.close();
            } catch {
                continue;
            }
        }

        channels.clear();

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
        audioPipeline?.destroy();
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
        } catch {}
    };
    const attachMetaChannel = (channel: StreamDataChannelLike): void => {
        channels.add(channel);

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
    const attachAudioChannel = (channel: StreamDataChannelLike): void => {
        channels.add(channel);
        channel.binaryType = 'arraybuffer';
        channel.onmessage = (event): void => {
            if (stopped || audioPipeline === null) {
                return;
            }

            const arrivalMs = scope.performance.now();
            const bytes = toBinaryBytes(event.data);

            if (bytes === null) {
                return;
            }

            const packet = decodeDhwaPacket(bytes);

            if (packet !== null) {
                audioPipeline.pushPacket(packet, arrivalMs);
            }
        };
    };

    const videoTransceiver = pc.addTransceiver('video', {
        direction: 'recvonly'
    });

    applyReceiverLatencyHint(videoTransceiver.receiver, effectiveVideoHintMs());

    const audioTransceiver =
        request.audio && !useDcAudio
            ? pc.addTransceiver('audio', { direction: 'recvonly' })
            : null;

    if (audioTransceiver !== null) {
        applyReceiverLatencyHint(audioTransceiver.receiver, 0);
    }

    const metaChannel = pc.createDataChannel('meta', {
        maxRetransmits: 0,
        ordered: false
    });

    attachMetaChannel(metaChannel);

    if (useDcAudio) {
        attachAudioChannel(
            pc.createDataChannel('audio', {
                maxRetransmits: 0,
                ordered: false
            })
        );
    }

    pc.ondatachannel = (event): void => {
        if (stopped) {
            return;
        }

        if (event.channel.label === 'meta') {
            attachMetaChannel(event.channel);
        } else if (event.channel.label === 'audio' && useDcAudio) {
            attachAudioChannel(event.channel);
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
                effectiveVideoHintMs()
            );
            notifyRendering();
        } else {
            const audioReceiver = event.receiver ?? audioTransceiver?.receiver;

            if (audioReceiver !== undefined) {
                applyReceiverLatencyHint(audioReceiver, 0);
            }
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

            rvfcFpsWindow.push(presTime);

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
                    presE2eWindow.push(presTime - clientDrawMs);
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
            applyReceiverLatencyHint(
                videoTransceiver.receiver,
                effectiveVideoHintMs()
            );

            if (audioTransceiver !== null) {
                applyReceiverLatencyHint(audioTransceiver.receiver, 0);
            }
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

            const audioMetrics = readWebCodecsAudioMetrics(
                audioPipeline,
                audioInitError
            );
            const e2eSummary = e2eWindow.percentiles();
            const playback = video.getPlaybackQuality();
            const rvfcFps = rvfcFpsWindow.fps(scope.performance.now());
            const metrics: WebRtcMediaMetrics = {
                audioArrivalE2eP50Ms: audioMetrics.audioArrivalE2eP50Ms,
                audioChannels: audioMetrics.audioChannels,
                audioCodec: audioMetrics.audioCodec,
                audioConcealedSamples: extracted.audioConcealedSamples,
                audioDecodeP50Ms: audioMetrics.audioDecodeP50Ms,
                audioError: audioMetrics.audioError,
                audioFramesDecoded: audioMetrics.audioFramesDecoded,
                audioFramesDropped: audioMetrics.audioFramesDropped,
                audioJbDelayMs: extracted.audioJbDelayMs,
                audioJbMinDelayMs: extracted.audioJbMinDelayMs,
                audioOutputLatencyMs: audioMetrics.audioOutputLatencyMs,
                audioPacketsLost: extracted.audioPacketsLost,
                audioPacketsReceived: extracted.audioPacketsReceived,
                audioPlayoutDelayMs: extracted.audioPlayoutDelayMs,
                audioRender: audioMetrics.audioRender,
                codec: extracted.codec,
                decodeMs: extracted.decodeMs,
                e2eMinMs: e2eSummary.min,
                e2eP50Ms: e2eSummary.p50,
                e2eP95Ms: e2eSummary.p95,
                fps: extracted.fps,
                frameHeight: extracted.frameHeight,
                framesDecoded: extracted.framesDecoded,
                framesDropped: extracted.framesDropped,
                framesReceived: extracted.framesReceived,
                frameWidth: extracted.frameWidth,
                jbDelayMs: extracted.jbDelayMs,
                playbackDropped: playback?.droppedVideoFrames ?? null,
                playbackTotal: playback?.totalVideoFrames ?? null,
                presE2eP50Ms: presE2eWindow.percentiles().p50,
                processingDelayMs: extracted.processingDelayMs,
                rafFps: rafTracker.fps(),
                rttMs: clockSync.summary().rttMinMs ?? extracted.rttMs,
                rvfcFps,
                rxInternalMs: rxInternalWindow.percentiles().p50
            };

            return Object.freeze({
                metrics: Object.freeze(metrics),
                mode: 'webrtc-media',
                sessionId: request.sessionId,
                state: mapPeerState(pc)
            });
        },
        sessionId: request.sessionId,
        setSyncDelay: (nextDelayMs: number): void => {
            if (stopped) {
                return;
            }

            videoSyncDelayMs = nextDelayMs;
            applyReceiverLatencyHint(
                videoTransceiver.receiver,
                effectiveVideoHintMs()
            );
        },
        stop
    });

    return Object.freeze({
        offer: Object.freeze({ sdp, sessionId: request.sessionId }),
        session
    });
}
