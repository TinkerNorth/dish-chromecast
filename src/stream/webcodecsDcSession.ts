import { bytesEqual } from '../domain/bytes';
import {
    createClockSync,
    decodeClockPacket,
    DHPP_KIND_PING,
    DHPP_KIND_PONG,
    encodeClockPacket
} from '../domain/dhpp';
import { decodeDhwaPacket } from '../domain/dhwa';
import {
    decodeDhwcChunk,
    deriveDhwcCodecCandidates,
    DHWC_FLAG,
    lookupDhwcCodec,
    type DhwcFrame
} from '../domain/dhwc';
import {
    createFrameReassembler,
    createKeyframeRequestGate
} from '../domain/dhwcReassembly';
import { createMonotonicTimestampAnchor } from '../domain/monotonicTimestamp';
import { createFpsWindow, createSampleWindow } from '../domain/rollingStats';
import {
    isWebCodecsRenderRequest,
    type KeyframeReason,
    type WebCodecsDcMetrics
} from '../domain/protocol';
import { describeError, expectDefined } from '../domain/report';
import {
    createWebCodecsAudioPipeline,
    readWebCodecsAudioMetrics,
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
    StreamVideoDecoderLike,
    StreamVideoFrameLike
} from './types';
import type { StartedStreamSession } from './webrtcMediaSession';

const CLOCK_BURST_COUNT = 16;
const CLOCK_BURST_INTERVAL_MS = 25;
const CLOCK_REFRESH_INTERVAL_MS = 1000;
const FRAME_TIMESTAMP_STEP_US = 16_667;
const KEYFRAME_MIN_INTERVAL_MS = 250;
const MAX_DECODER_QUEUE_SIZE = 3;
const MAX_DECODER_RECOVERIES = 5;
const MAX_DELAYED_VIDEO_FRAMES = 32;
const MAX_IN_FLIGHT_DECODE = 120;
const MAX_PENDING_DURING_CONFIG = 4;
const METRIC_WINDOW_SIZE = 256;
const REASSEMBLER_MAX_AGE_MS = 80;
const REASSEMBLER_MAX_PENDING = 32;
const REASSEMBLER_SWEEP_INTERVAL_MS = 40;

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

interface DelayedVideoFrame {
    readonly frame: StreamVideoFrameLike;
    readonly meta: InFlightDecodeMeta | undefined;
    readonly targetPresentMs: number;
}

interface PendingRafFrame {
    readonly frame: StreamVideoFrameLike;
    readonly meta: InFlightDecodeMeta | undefined;
}

/**
 * Start a WebCodecs-over-RTCDataChannel streaming session using the 24-byte
 * DHWC video framing and 32-byte DHPP clock protocol.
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

    if (!isWebCodecsRenderRequest(request.render)) {
        throw new Error(`Unsupported WebCodecs renderer: ${request.render}`);
    }

    const renderRequest = request.render;
    const EncodedVideoChunkCtor = scope.EncodedVideoChunk;
    const PeerConnectionCtor = scope.RTCPeerConnection;
    const VideoDecoderCtor = scope.VideoDecoder;
    const probedAdapter =
        renderRequest === 'webgpu' ? null : await probeWebGpuAdapter(scope);
    const renderer = await createWebCodecsRenderer(
        renderRequest,
        scope,
        stage,
        probedAdapter
    );

    const arrivalE2eWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const channels = new Set<StreamDataChannelLike>();
    const clockSync = createClockSync(16);
    const decodeFpsWindow = createFpsWindow();
    const decodeWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const delayedFrames: DelayedVideoFrame[] = [];
    const drawWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const inFlightDecode = new Map<number, InFlightDecodeMeta>();
    const intervals: number[] = [];
    const keyframeGate = createKeyframeRequestGate(KEYFRAME_MIN_INTERVAL_MS);
    const pendingDuringConfig: PendingConfigFrame[] = [];
    const presentE2eWindow = createSampleWindow(METRIC_WINDOW_SIZE);
    const rafTracker = createRafTracker(scope);
    const reassembler = createFrameReassembler(
        REASSEMBLER_MAX_PENDING,
        REASSEMBLER_MAX_AGE_MS
    );
    const videoTimestampAnchor = createMonotonicTimestampAnchor();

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

    let configGeneration = 0;
    let configuring = false;
    let decoderConfiguredCodec = 0;
    let decoderDescription: Uint8Array | null = null;
    let decoderFailed = false;
    let decoderRecoveries = 0;
    let frameHeight: number | null = null;
    let framesDecoded = 0;
    let framesDropped = 0;
    let frameWidth: number | null = null;
    let lastSubmittedFrameId = -1;
    let pendingRafEntry: PendingRafFrame | null = null;
    let pingSeq = 0;
    let qMax = 0;
    let rendered = false;
    let stopped = false;
    let videoSyncDelayMs = request.videoSyncDelayMs;
    let waitingForKey = false;

    const notifyRendering = (): void => {
        if (stopped || rendered) {
            return;
        }

        rendered = true;
        request.onRendering();
    };
    const requestKeyframe = (
        reason: KeyframeReason,
        frameId: number | null,
        nowMs: number
    ): void => {
        if (!keyframeGate.tryAcquire(nowMs)) {
            return;
        }

        request.onKeyframeRequest(
            Object.freeze({
                frameId,
                reason,
                sessionId: request.sessionId,
                type: 'STREAM_KEYFRAME'
            })
        );
    };
    const flushReassemblerDrops = (nowMs: number): void => {
        const dropped = reassembler.drainDrops();

        if (dropped.length === 0) {
            return;
        }

        const latest = expectDefined(
            dropped[dropped.length - 1],
            'dropped frame'
        );

        requestKeyframe(latest.reason, latest.frameId, nowMs);
    };
    const sweepExpiredFrames = (): void => {
        const nowMs = scope.performance.now();

        if (reassembler.pruneExpired(nowMs) > 0) {
            flushReassemblerDrops(nowMs);
        }
    };
    const closeDecoderSafely = (target: StreamVideoDecoderLike): void => {
        try {
            if (target.state !== 'closed') {
                target.close();
            }
        } catch {
            // Ignore close races during recovery or shutdown.
        }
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
    const clearDelayedFrames = (): void => {
        for (const entry of delayedFrames.splice(0)) {
            entry.frame.close();
        }
    };
    const presentFrame = (
        frame: StreamVideoFrameLike,
        meta: InFlightDecodeMeta | undefined
    ): void => {
        if (request.present === 'immediate') {
            renderAndClose(frame, meta);
        } else {
            if (pendingRafEntry !== null) {
                pendingRafEntry.frame.close();
                framesDropped += 1;
            }

            pendingRafEntry = { frame, meta };
        }
    };
    const drainDelayedFrames = (nowMs: number): void => {
        let dueCount = 0;

        while (dueCount < delayedFrames.length) {
            const entry = expectDefined(
                delayedFrames[dueCount],
                'delayed video frame'
            );

            if (entry.targetPresentMs > nowMs) {
                break;
            }

            dueCount += 1;
        }

        if (dueCount === 0) {
            return;
        }

        const ready = delayedFrames.splice(0, dueCount);
        const latest = expectDefined(
            ready[ready.length - 1],
            'ready video frame'
        );

        for (let idx = 0; idx < ready.length - 1; idx += 1) {
            expectDefined(ready[idx], 'superseded delayed frame').frame.close();
            framesDropped += 1;
        }

        presentFrame(latest.frame, latest.meta);
    };

    let decoder: StreamVideoDecoderLike;

    const createDecoderInstance = (): StreamVideoDecoderLike => {
        const instance = new VideoDecoderCtor({
            error: (): void => {
                if (stopped || decoder !== instance) {
                    return;
                }

                recoverDecoder(scope.performance.now());
            },
            output: (frame: StreamVideoFrameLike): void => {
                const decodeDoneMs = scope.performance.now();
                const meta = inFlightDecode.get(frame.timestamp);

                inFlightDecode.delete(frame.timestamp);

                if (stopped || decoder !== instance) {
                    frame.close();

                    return;
                }

                if (frame.displayWidth > 0 && frame.displayHeight > 0) {
                    frameWidth = frame.displayWidth;
                    frameHeight = frame.displayHeight;
                }

                decodeFpsWindow.push(decodeDoneMs);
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

                if (videoSyncDelayMs > 0) {
                    const clientDrawMs =
                        meta === undefined
                            ? null
                            : clockSync.hostToClientMs(meta.hostDrawMs);
                    const targetPresentMs =
                        (clientDrawMs ?? decodeDoneMs) + videoSyncDelayMs;

                    if (targetPresentMs > decodeDoneMs) {
                        if (delayedFrames.length >= MAX_DELAYED_VIDEO_FRAMES) {
                            expectDefined(
                                delayedFrames.shift(),
                                'oldest delayed frame'
                            ).frame.close();
                            framesDropped += 1;
                        }

                        delayedFrames.push({ frame, meta, targetPresentMs });

                        return;
                    }
                }

                presentFrame(frame, meta);
            }
        });

        return instance;
    };
    const recoverDecoder = (nowMs: number): void => {
        inFlightDecode.clear();
        pendingDuringConfig.length = 0;
        configuring = false;
        configGeneration += 1;
        decoderConfiguredCodec = 0;
        videoTimestampAnchor.reset();
        waitingForKey = false;
        clearDelayedFrames();

        if (pendingRafEntry !== null) {
            pendingRafEntry.frame.close();
            pendingRafEntry = null;
        }

        closeDecoderSafely(decoder);
        decoderRecoveries += 1;
        requestKeyframe('decoder-error', null, nowMs);

        if (decoderRecoveries > MAX_DECODER_RECOVERIES) {
            decoderFailed = true;

            return;
        }

        decoder = createDecoderInstance();
    };

    decoder = createDecoderInstance();

    const pc = new PeerConnectionCtor({ iceServers: [] });

    const stop = (): void => {
        if (stopped) {
            return;
        }

        stopped = true;
        rafTracker.stop();

        for (const id of intervals.splice(0)) {
            scope.clearInterval(id);
        }

        clearDelayedFrames();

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
        closeDecoderSafely(decoder);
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

        if (
            !isKey &&
            (waitingForKey || decoder.decodeQueueSize >= MAX_DECODER_QUEUE_SIZE)
        ) {
            waitingForKey = true;
            framesDropped += 1;
            requestKeyframe('decoder-backlog', frameId, arrivalMs);

            return;
        }

        lastSubmittedFrameId = frameId;

        const timestampUs = videoTimestampAnchor.next(
            hostDrawMs,
            FRAME_TIMESTAMP_STEP_US
        );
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
            waitingForKey = false;

            if (decoder.decodeQueueSize > qMax) {
                qMax = decoder.decodeQueueSize;
            }
        } catch {
            inFlightDecode.delete(timestampUs);
            framesDropped += 1;
            requestKeyframe('decoder-error', frameId, scope.performance.now());
        }
    };

    const ensureDecoderConfigured = async (
        codecId: number,
        generation: number
    ): Promise<boolean> => {
        const spec = lookupDhwcCodec(codecId);

        if (spec === null) {
            return false;
        }

        const needsDescription =
            spec.format === 'avc' || spec.format === 'hevc';

        if (needsDescription && decoderDescription === null) {
            return false;
        }

        const description = decoderDescription;
        const candidates = deriveDhwcCodecCandidates(spec, description);

        for (const codec of candidates) {
            for (const preference of HARDWARE_PREFERENCES) {
                const config: StreamVideoDecoderConfigLike = {
                    codec,
                    hardwareAcceleration: preference,
                    optimizeForLatency: true,
                    ...(needsDescription && description !== null
                        ? { description }
                        : {})
                };

                try {
                    const support =
                        await VideoDecoderCtor.isConfigSupported(config);

                    if (stopped || generation !== configGeneration) {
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
        }

        return false;
    };

    const configureAndDrain = async (
        codecId: number,
        generation: number
    ): Promise<void> => {
        try {
            const ok = await ensureDecoderConfigured(codecId, generation);

            if (
                ok &&
                !stopped &&
                generation === configGeneration &&
                decoder.state === 'configured'
            ) {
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
            if (generation === configGeneration) {
                pendingDuringConfig.length = 0;
                configuring = false;
            }
        }
    };

    const onCompleteFrame = (frame: DhwcFrame, arrivalMs: number): void => {
        if (stopped || decoderFailed) {
            return;
        }

        if ((frame.flags & DHWC_FLAG.DESC) !== 0) {
            const nextDescription = new Uint8Array(frame.payload);

            if (
                decoderConfiguredCodec === frame.codec &&
                decoder.state === 'configured' &&
                bytesEqual(decoderDescription, nextDescription)
            ) {
                return;
            }

            decoderDescription = nextDescription;
            decoderConfiguredCodec = 0;
            configuring = false;
            configGeneration += 1;
            pendingDuringConfig.length = 0;
            inFlightDecode.clear();
            videoTimestampAnchor.reset();
            waitingForKey = false;
            clearDelayedFrames();

            if (pendingRafEntry !== null) {
                pendingRafEntry.frame.close();
                pendingRafEntry = null;
            }

            if (decoder.state === 'configured') {
                try {
                    decoder.reset();
                } catch {
                    // Ignore reset races before reconfiguration.
                }
            }

            return;
        }

        const isKey = (frame.flags & DHWC_FLAG.KEY) !== 0;

        if (
            decoderConfiguredCodec !== frame.codec ||
            decoder.state !== 'configured'
        ) {
            if (!configuring) {
                if (!isKey) {
                    framesDropped += 1;
                    requestKeyframe(
                        'missing-keyframe',
                        frame.frameId,
                        arrivalMs
                    );

                    return;
                }

                configuring = true;

                const generation = configGeneration;

                pendingDuringConfig.length = 0;
                pendingDuringConfig.push({
                    arrivalMs,
                    frameId: frame.frameId,
                    hostDrawMs: frame.hostDrawMs,
                    isKey: true,
                    payload: frame.payload
                });
                void configureAndDrain(frame.codec, generation);

                return;
            }

            if (isKey) {
                framesDropped += pendingDuringConfig.length;
                pendingDuringConfig.length = 0;
                pendingDuringConfig.push({
                    arrivalMs,
                    frameId: frame.frameId,
                    hostDrawMs: frame.hostDrawMs,
                    isKey: true,
                    payload: frame.payload
                });

                return;
            }

            if (pendingDuringConfig.length < MAX_PENDING_DURING_CONFIG) {
                pendingDuringConfig.push({
                    arrivalMs,
                    frameId: frame.frameId,
                    hostDrawMs: frame.hostDrawMs,
                    isKey: false,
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
                    kind: DHPP_KIND_PING,
                    seq: pingSeq
                })
            );
        } catch {}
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

            const chunk = decodeDhwcChunk(bytes);

            if (chunk === null) {
                return;
            }

            const complete = reassembler.push(chunk, arrivalMs);

            flushReassemblerDrops(arrivalMs);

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

            if (packet?.kind === DHPP_KIND_PONG) {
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

            intervals.push(burstId);
            intervals.push(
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

            const packet = decodeDhwaPacket(bytes);

            if (packet !== null) {
                audioPipeline.pushPacket(packet, arrivalMs);
            }
        };
    };

    attachVideoChannel(pc.createDataChannel('video', { ordered: true }));

    if (request.unorderedVideo) {
        attachVideoChannel(
            pc.createDataChannel('video-u', {
                maxRetransmits: 0,
                ordered: false
            })
        );
    }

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

        if (
            event.channel.label === 'video' ||
            event.channel.label === 'video-u'
        ) {
            attachVideoChannel(event.channel);
        } else if (event.channel.label === 'clock') {
            attachClockChannel(event.channel);
        } else if (event.channel.label === 'audio' && request.audio) {
            attachAudioChannel(event.channel);
        }
    };

    intervals.push(
        scope.setInterval(sweepExpiredFrames, REASSEMBLER_SWEEP_INTERVAL_MS)
    );

    rafTracker.start(() => {
        if (delayedFrames.length > 0) {
            drainDelayedFrames(scope.performance.now());
        }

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
        getMetrics: async (): Promise<StreamMetricsSnapshot> => {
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

            const fps = decodeFpsWindow.fps(scope.performance.now());
            const playback = renderer.getPlaybackQuality?.() ?? null;
            const decodeStats = decodeWindow.percentiles();
            const drawStats = drawWindow.percentiles();
            const presentStats = presentE2eWindow.percentiles();
            const audioMetrics = readWebCodecsAudioMetrics(
                audioPipeline,
                audioInitError
            );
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
                codec: lookupDhwcCodec(decoderConfiguredCodec)?.name ?? null,
                decodeP50Ms: decodeStats.p50,
                decodeP95Ms: decodeStats.p95,
                drawP50Ms: drawStats.p50,
                drawP95Ms: drawStats.p95,
                fps,
                frameHeight,
                framesDecoded,
                framesDropped:
                    framesDropped +
                    reassembler.droppedIncomplete() +
                    (renderer.droppedCount?.() ?? 0),
                frameWidth,
                keyframeRequests: keyframeGate.count(),
                present: request.present,
                presentE2eP50Ms: presentStats.p50,
                presentE2eP95Ms: presentStats.p95,
                qMax,
                rafFps: rafTracker.fps(),
                render: renderer.kind,
                rttMs: clockSync.summary().rttMinMs,
                unorderedVideo: request.unorderedVideo,
                videoPlaybackDropped: playback?.droppedVideoFrames ?? null,
                videoPlaybackTotal: playback?.totalVideoFrames ?? null,
                webgpuAdapter: renderer.webgpuAdapter
            };

            return Promise.resolve(
                Object.freeze({
                    metrics: Object.freeze(metrics),
                    mode: 'webcodecs-dc',
                    sessionId: request.sessionId,
                    state: decoderFailed ? 'failed' : mapPeerState(pc)
                })
            );
        },
        sessionId: request.sessionId,
        setSyncDelay: (nextDelayMs: number): void => {
            if (stopped) {
                return;
            }

            videoSyncDelayMs = nextDelayMs;

            if (nextDelayMs === 0 && delayedFrames.length > 0) {
                const latest = expectDefined(
                    delayedFrames.pop(),
                    'latest delayed frame'
                );

                for (const stale of delayedFrames.splice(0)) {
                    stale.frame.close();
                    framesDropped += 1;
                }

                presentFrame(latest.frame, latest.meta);
            }
        },
        stop
    });

    return Object.freeze({
        offer: Object.freeze({ sdp, sessionId: request.sessionId }),
        session
    });
}
