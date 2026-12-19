import {
    createClockSync,
    createFrameReassembler,
    createSampleWindow,
    decodeClockPacket,
    decodeNlwaPacket,
    decodeNlwcChunk,
    encodeClockPacket,
    lookupNlwcCodec,
    NLPP_KIND_PING,
    NLPP_KIND_PONG,
    NLWC_FLAG,
    roundOrNull,
    type NlwcFrame
} from '../domain/nlwc';
import {
    isWebCodecsRenderMode,
    type WebCodecsDcMetrics
} from '../domain/protocol';
import { deepFreeze, describeError, expectDefined } from '../domain/report';
import {
    createWebCodecsAudioPipeline,
    type WebCodecsAudioPipeline
} from './audioRenderers';
import {
    isEncodedVideoChunkCtor,
    isPeerConnectionCtor,
    isVideoDecoderStatic,
    mapPeerState,
    probeWebGpuAdapter,
    toBinaryBytes
} from './guards';
import { createPeerIceControl, createRafTracker } from './peerControl';
import { createWebCodecsRenderer } from './renderers';
import type {
    ActiveStreamSession,
    StreamDataChannelLike,
    StreamIceInput,
    StreamMetricsSnapshot,
    StreamScope,
    StreamStagePort,
    StreamStartRequest,
    StreamVideoDecoderConfigLike,
    StreamVideoFrameLike
} from './types';
import type { StartedStreamSession } from './webrtcMediaSession';

const CLOCK_BURST_COUNT = 16;
const CLOCK_BURST_INTERVAL_MS = 25;
const CLOCK_REFRESH_INTERVAL_MS = 1000;
const FRAME_TIMESTAMP_STEP_US = 16_667;
const MAX_IN_FLIGHT_DECODE = 120;
const MAX_PENDING_DURING_CONFIG = 16;
const METRIC_WINDOW_SIZE = 256;
const REASSEMBLER_MAX_PENDING = 32;

const HARDWARE_PREFERENCES = Object.freeze([
    'prefer-hardware',
    'no-preference',
    'prefer-software'
] as const);

interface InFlightDecodeMeta {
    readonly arrivalMs: number;
    readonly decodeStartMs: number;
    readonly hostDrawMs: number;
}

interface PendingConfigFrame {
    readonly arrivalMs: number;
    readonly frameId: number;
    readonly hostDrawMs: number;
    readonly isKey: boolean;
    readonly payload: Uint8Array;
}

interface PendingRafFrame {
    readonly frame: StreamVideoFrameLike;
    readonly meta: InFlightDecodeMeta | undefined;
}

/**
 * Start a WebCodecs-over-RTCDataChannel streaming session using the 24-byte
 * NLWC video framing and 32-byte NLPP clock protocol.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param request - Normalized stream start parameters.
 * @returns Initial SDP offer and active session handle.
 */
export async function startWebCodecsDcSession(
    scope: StreamScope,
    stage: StreamStagePort,
    request: StreamStartRequest
): Promise<StartedStreamSession> {
    if (!isPeerConnectionCtor(scope.RTCPeerConnection)) {
        throw new Error('WebRTC is not supported on this device');
    }

    if (
        !isVideoDecoderStatic(scope.VideoDecoder) ||
        !isEncodedVideoChunkCtor(scope.EncodedVideoChunk)
    ) {
        throw new Error('VideoDecoder is not supported on this device');
    }

    if (!isWebCodecsRenderMode(request.render)) {
        throw new Error(`Unsupported WebCodecs renderer: ${request.render}`);
    }

    const renderMode = request.render;
    const EncodedVideoChunkCtor = scope.EncodedVideoChunk;
    const PeerConnectionCtor = scope.RTCPeerConnection;
    const VideoDecoderCtor = scope.VideoDecoder;
    const probedAdapter =
        renderMode === 'webgpu' ? null : await probeWebGpuAdapter(scope);
    const renderer = await createWebCodecsRenderer(
        renderMode,
        scope,
        stage,
        probedAdapter
    );

    const arrivalE2eWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const channels = new Set<StreamDataChannelLike>();
    const clockIntervals: number[] = [];
    const clockSync = createClockSync(16);
    const decodeWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const drawWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const inFlightDecode = new Map<number, InFlightDecodeMeta>();
    const pendingDuringConfig: PendingConfigFrame[] = [];
    const presentE2eWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const rafTracker = createRafTracker(scope);
    const reassembler = createFrameReassembler(REASSEMBLER_MAX_PENDING);

    let audioInitError: string | null = null;
    let audioPipeline: WebCodecsAudioPipeline | null = null;

    if (request.audio) {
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

    let configuring = false;
    let decoderConfiguredCodec = 0;
    let decoderDescription: Uint8Array | null = null;
    let decoderFailed = false;
    let firstDecodeAtMs = 0;
    let framesDecoded = 0;
    let framesDropped = 0;
    let lastDecodeAtMs = 0;
    let lastSubmittedFrameId = -1;
    let pendingRafEntry: PendingRafFrame | null = null;
    let pingSeq = 0;
    let qMax = 0;
    let rendered = false;
    let stopped = false;

    const notifyRendering = (): void => {
        if (stopped || rendered) {
            return;
        }

        rendered = true;
        request.onRendering();
    };
    const renderAndClose = (
        frame: StreamVideoFrameLike,
        meta: InFlightDecodeMeta | undefined
    ): void => {
        const drawStartMs = scope.performance.now();

        try {
            renderer.render(frame);
        } finally {
            frame.close();
        }

        const drawEndMs = scope.performance.now();

        drawWindow.push(drawEndMs - drawStartMs);

        if (meta !== undefined) {
            const expectedClientDrawMs = clockSync.hostToClientMs(
                meta.hostDrawMs
            );

            if (expectedClientDrawMs !== null) {
                presentE2eWindow.push(drawEndMs - expectedClientDrawMs);
            }
        }
    };

    const decoder = new VideoDecoderCtor({
        error: (): void => {
            decoderFailed = true;
        },
        output: (frame: StreamVideoFrameLike): void => {
            const decodeDoneMs = scope.performance.now();
            const meta = inFlightDecode.get(frame.timestamp);

            inFlightDecode.delete(frame.timestamp);

            if (stopped) {
                frame.close();

                return;
            }

            if (firstDecodeAtMs === 0) {
                firstDecodeAtMs = decodeDoneMs;
            }

            lastDecodeAtMs = decodeDoneMs;
            framesDecoded += 1;
            notifyRendering();

            if (meta !== undefined) {
                decodeWindow.push(decodeDoneMs - meta.decodeStartMs);

                const expectedClientDrawMs = clockSync.hostToClientMs(
                    meta.hostDrawMs
                );

                if (expectedClientDrawMs !== null) {
                    arrivalE2eWindow.push(
                        meta.arrivalMs - expectedClientDrawMs
                    );
                }
            }

            if (request.present === 'immediate') {
                renderAndClose(frame, meta);
            } else {
                if (pendingRafEntry !== null) {
                    pendingRafEntry.frame.close();
                    framesDropped += 1;
                }

                pendingRafEntry = { frame, meta };
            }
        }
    });

    const pc = new PeerConnectionCtor({ iceServers: [] });

    const stop = (): void => {
        if (stopped) {
            return;
        }

        stopped = true;
        rafTracker.stop();

        for (const id of clockIntervals.splice(0)) {
            scope.clearInterval(id);
        }

        if (pendingRafEntry !== null) {
            pendingRafEntry.frame.close();
            pendingRafEntry = null;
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
        pc.onicecandidate = null;
        pc.ondatachannel = null;
        pc.ontrack = null;
        pc.onconnectionstatechange = null;
        pc.oniceconnectionstatechange = null;
        pc.close();

        try {
            if (decoder.state !== 'closed') {
                decoder.close();
            }
        } catch {
            // Ignore close races during shutdown.
        }

        audioPipeline?.destroy();
        renderer.destroy();
    };

    const submitChunk = (
        frameId: number,
        hostDrawMs: number,
        arrivalMs: number,
        isKey: boolean,
        payload: Uint8Array
    ): void => {
        if (!isKey && frameId <= lastSubmittedFrameId) {
            framesDropped += 1;

            return;
        }

        lastSubmittedFrameId = frameId;

        const timestampUs = frameId * FRAME_TIMESTAMP_STEP_US;
        const decodeStartMs = scope.performance.now();

        inFlightDecode.set(timestampUs, {
            arrivalMs,
            decodeStartMs,
            hostDrawMs
        });

        if (inFlightDecode.size > MAX_IN_FLIGHT_DECODE) {
            const oldest = expectDefined(
                inFlightDecode.keys().next().value,
                'oldest decode key'
            );

            inFlightDecode.delete(oldest);
        }

        try {
            const chunk = new EncodedVideoChunkCtor({
                data: payload,
                timestamp: timestampUs,
                type: isKey ? 'key' : 'delta'
            });

            decoder.decode(chunk);

            if (decoder.decodeQueueSize > qMax) {
                qMax = decoder.decodeQueueSize;
            }
        } catch {
            inFlightDecode.delete(timestampUs);
            framesDropped += 1;
        }
    };

    const ensureDecoderConfigured = async (
        codecId: number
    ): Promise<boolean> => {
        const spec = lookupNlwcCodec(codecId);

        if (spec === null) {
            return false;
        }

        const needsDescription =
            spec.format === 'avc' || spec.format === 'hevc';

        if (needsDescription && decoderDescription === null) {
            return false;
        }

        for (const preference of HARDWARE_PREFERENCES) {
            const config: StreamVideoDecoderConfigLike = {
                codec: spec.codec,
                hardwareAcceleration: preference,
                optimizeForLatency: true,
                ...(needsDescription && decoderDescription !== null
                    ? { description: decoderDescription }
                    : {})
            };

            try {
                const support =
                    await VideoDecoderCtor.isConfigSupported(config);

                if (stopped) {
                    return false;
                }

                if (support.supported === true) {
                    decoder.configure(support.config ?? config);
                    decoderConfiguredCodec = codecId;

                    return true;
                }
            } catch {
                continue;
            }
        }

        return false;
    };

    const configureAndDrain = async (codecId: number): Promise<void> => {
        try {
            const ok = await ensureDecoderConfigured(codecId);

            if (ok && !stopped && decoder.state === 'configured') {
                for (const item of pendingDuringConfig) {
                    submitChunk(
                        item.frameId,
                        item.hostDrawMs,
                        item.arrivalMs,
                        item.isKey,
                        item.payload
                    );
                }
            }
        } finally {
            pendingDuringConfig.length = 0;
            configuring = false;
        }
    };

    const onCompleteFrame = (frame: NlwcFrame, arrivalMs: number): void => {
        if (stopped || decoderFailed) {
            return;
        }

        if ((frame.flags & NLWC_FLAG.DESC) !== 0) {
            decoderDescription = new Uint8Array(frame.payload);
            decoderConfiguredCodec = 0;

            return;
        }

        const isKey = (frame.flags & NLWC_FLAG.KEY) !== 0;

        if (
            decoderConfiguredCodec !== frame.codec ||
            decoder.state !== 'configured'
        ) {
            if (!configuring) {
                if (!isKey) {
                    framesDropped += 1;

                    return;
                }

                configuring = true;
                pendingDuringConfig.length = 0;
                pendingDuringConfig.push({
                    arrivalMs,
                    frameId: frame.frameId,
                    hostDrawMs: frame.hostDrawMs,
                    isKey: true,
                    payload: frame.payload
                });
                void configureAndDrain(frame.codec);

                return;
            }

            if (pendingDuringConfig.length < MAX_PENDING_DURING_CONFIG) {
                pendingDuringConfig.push({
                    arrivalMs,
                    frameId: frame.frameId,
                    hostDrawMs: frame.hostDrawMs,
                    isKey,
                    payload: frame.payload
                });
            } else {
                framesDropped += 1;
            }

            return;
        }

        submitChunk(
            frame.frameId,
            frame.hostDrawMs,
            arrivalMs,
            isKey,
            frame.payload
        );
    };

    const sendClockPing = (channel: StreamDataChannelLike): void => {
        if (stopped || channel.readyState !== 'open') {
            return;
        }

        pingSeq += 1;

        try {
            channel.send(
                encodeClockPacket({
                    clientT0Ms: scope.performance.now(),
                    hostNowMs: 0,
                    kind: NLPP_KIND_PING,
                    seq: pingSeq
                })
            );
        } catch {
            return;
        }
    };

    const attachVideoChannel = (channel: StreamDataChannelLike): void => {
        channels.add(channel);
        channel.binaryType = 'arraybuffer';
        channel.onmessage = (event): void => {
            if (stopped) {
                return;
            }

            const arrivalMs = scope.performance.now();
            const bytes = toBinaryBytes(event.data);

            if (bytes === null) {
                return;
            }

            const chunk = decodeNlwcChunk(bytes);

            if (chunk === null) {
                return;
            }

            const complete = reassembler.push(chunk);

            if (complete !== null) {
                onCompleteFrame(complete, arrivalMs);
            }
        };
    };

    const attachClockChannel = (channel: StreamDataChannelLike): void => {
        channels.add(channel);
        channel.binaryType = 'arraybuffer';
        channel.onmessage = (event): void => {
            if (stopped) {
                return;
            }

            const clientT1Ms = scope.performance.now();
            const bytes = toBinaryBytes(event.data);

            if (bytes === null) {
                return;
            }

            const packet = decodeClockPacket(bytes);

            if (packet?.kind === NLPP_KIND_PONG) {
                clockSync.recordSample(
                    packet.clientT0Ms,
                    packet.hostNowMs,
                    clientT1Ms
                );
            }
        };

        const startClockPings = (): void => {
            if (stopped) {
                return;
            }

            let burstSent = 0;
            const burstId = scope.setInterval(() => {
                sendClockPing(channel);
                burstSent += 1;

                if (burstSent >= CLOCK_BURST_COUNT) {
                    scope.clearInterval(burstId);
                }
            }, CLOCK_BURST_INTERVAL_MS);

            clockIntervals.push(burstId);
            clockIntervals.push(
                scope.setInterval(() => {
                    sendClockPing(channel);
                }, CLOCK_REFRESH_INTERVAL_MS)
            );
        };

        if (channel.readyState === 'open') {
            startClockPings();
        } else {
            channel.onopen = startClockPings;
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

            const packet = decodeNlwaPacket(bytes);

            if (packet !== null) {
                audioPipeline.pushPacket(packet, arrivalMs);
            }
        };
    };

    attachVideoChannel(pc.createDataChannel('video', { ordered: true }));
    attachClockChannel(
        pc.createDataChannel('clock', { maxRetransmits: 0, ordered: false })
    );

    if (request.audio) {
        attachAudioChannel(
            pc.createDataChannel('audio', { maxRetransmits: 0, ordered: false })
        );
    }

    pc.ondatachannel = (event): void => {
        if (stopped) {
            return;
        }

        if (event.channel.label === 'video') {
            attachVideoChannel(event.channel);
        } else if (event.channel.label === 'clock') {
            attachClockChannel(event.channel);
        } else if (event.channel.label === 'audio' && request.audio) {
            attachAudioChannel(event.channel);
        }
    };

    rafTracker.start(() => {
        if (request.present === 'raf' && pendingRafEntry !== null) {
            const entry = pendingRafEntry;

            pendingRafEntry = null;
            renderAndClose(entry.frame, entry.meta);
        }
    });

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
        },
        getMetrics: (): Promise<StreamMetricsSnapshot> => {
            if (stopped) {
                return Promise.resolve(
                    Object.freeze({
                        metrics: null,
                        mode: 'webcodecs-dc',
                        sessionId: request.sessionId,
                        state: 'closed'
                    })
                );
            }

            const decodeSpanSec = (lastDecodeAtMs - firstDecodeAtMs) / 1000;
            const fps =
                framesDecoded > 1 && decodeSpanSec > 0
                    ? roundOrNull((framesDecoded - 1) / decodeSpanSec, 2)
                    : null;
            const decodeStats = decodeWindow.percentiles();
            const drawStats = drawWindow.percentiles();
            const presentStats = presentE2eWindow.percentiles();
            const audioMetrics = audioPipeline?.getMetrics() ?? {
                audioArrivalE2eP50Ms: null,
                audioChannels: null,
                audioCodec: null,
                audioDecodeP50Ms: null,
                audioError: audioInitError,
                audioFramesDecoded: 0,
                audioFramesDropped: 0,
                audioOutputLatencyMs: null,
                audioRender: null
            };
            const metrics: WebCodecsDcMetrics = {
                arrivalE2eP50Ms: arrivalE2eWindow.percentiles().p50,
                audioArrivalE2eP50Ms: audioMetrics.audioArrivalE2eP50Ms,
                audioChannels: audioMetrics.audioChannels,
                audioCodec: audioMetrics.audioCodec,
                audioDecodeP50Ms: audioMetrics.audioDecodeP50Ms,
                audioError: audioMetrics.audioError,
                audioFramesDecoded: audioMetrics.audioFramesDecoded,
                audioFramesDropped: audioMetrics.audioFramesDropped,
                audioOutputLatencyMs: audioMetrics.audioOutputLatencyMs,
                audioRender: audioMetrics.audioRender,
                codec: lookupNlwcCodec(decoderConfiguredCodec)?.name ?? null,
                decodeP50Ms: decodeStats.p50,
                decodeP95Ms: decodeStats.p95,
                drawP50Ms: drawStats.p50,
                drawP95Ms: drawStats.p95,
                fps,
                framesDecoded,
                framesDropped: framesDropped + reassembler.droppedIncomplete(),
                present: request.present,
                presentE2eP50Ms: presentStats.p50,
                presentE2eP95Ms: presentStats.p95,
                qMax,
                rafFps: rafTracker.fps(),
                render: renderMode,
                rttMs: clockSync.summary().rttMinMs,
                webgpuAdapter: renderer.webgpuAdapter
            };

            return Promise.resolve(
                deepFreeze({
                    metrics,
                    mode: 'webcodecs-dc',
                    sessionId: request.sessionId,
                    state: decoderFailed ? 'failed' : mapPeerState(pc)
                })
            );
        },
        sessionId: request.sessionId,
        stop
    });

    return Object.freeze({
        offer: Object.freeze({ sdp, sessionId: request.sessionId }),
        session
    });
}
