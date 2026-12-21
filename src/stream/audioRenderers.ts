import type { ClockSyncTracker } from '../domain/dhpp';
import {
    buildAacLcAudioSpecificConfig,
    DHWA_CODEC_ID,
    DHWA_FLAG,
    isAdtsFrame,
    lookupDhwaCodec,
    parseOpusTocFrameDurationUs,
    type DhwaPacket
} from '../domain/dhwa';
import { createMonotonicTimestampAnchor } from '../domain/monotonicTimestamp';
import { createSampleWindow, roundOrNull } from '../domain/rollingStats';
import { buildOpusHead, OPUS_SURROUND_5_1 } from '../domain/opusHead';
import type {
    ResolvedAudioRenderMode,
    WebCodecsAudioRenderMode
} from '../domain/protocol';
import { describeError, expectDefined } from '../domain/report';
import {
    isAudioContextCtor,
    isAudioDecoderStatic,
    isAudioMstgCtor,
    isEncodedAudioChunkCtor,
    isMediaStreamCtor
} from './guards';
import type {
    StreamAudioBufferSourceNodeLike,
    StreamAudioDataCopyOptionsLike,
    StreamAudioDataLike,
    StreamAudioDecoderConfigLike,
    StreamAudioMstgWriterLike,
    StreamAudioSink,
    StreamScope,
    StreamStagePort
} from './types';

export type { StreamAudioSink };

const AAC_SAMPLES_PER_FRAME = 1024;
const AUDIO_METRIC_WINDOW_SIZE = 256;
const MAX_AUDIO_ARRIVAL_AGE_MS = 120;
const MAX_IN_FLIGHT_AUDIO_DECODE = 120;
const MAX_MSTG_IN_FLIGHT_WRITES = 2;
const MAX_PENDING_AUDIO_DURING_CONFIG = 2;
const MSTG_MAX_LEAD_MS = 45;
const MSTG_UNDERFLOW_RESET_MS = 40;
const OPUS_DEFAULT_FRAME_STEP_US = 10_000;
const WEBAUDIO_MAX_ACTIVE_SOURCES = 16;
const WEBAUDIO_MAX_LEAD_SEC = 0.12;
const WEBAUDIO_MIN_LEAD_SEC = 0.005;
const WEBAUDIO_TARGET_LEAD_SEC = 0.025;

export interface WebCodecsAudioMetrics {
    readonly audioArrivalE2eP50Ms: number | null;
    readonly audioChannels: number | null;
    readonly audioCodec: string | null;
    readonly audioDecodeP50Ms: number | null;
    readonly audioError: string | null;
    readonly audioFramesDecoded: number;
    readonly audioFramesDropped: number;
    readonly audioOutputLatencyMs: number | null;
    readonly audioRender: ResolvedAudioRenderMode | null;
}

export interface WebCodecsAudioPipeline {
    readonly destroy: () => void;
    readonly getMetrics: () => WebCodecsAudioMetrics;
    readonly pushPacket: (packet: DhwaPacket, arrivalMs: number) => void;
}

interface InFlightAudioMeta {
    readonly arrivalMs: number;
    readonly decodeStartMs: number;
    readonly hostCaptureMs: number;
}

interface PendingAudioPacket {
    readonly arrivalMs: number;
    readonly packet: DhwaPacket;
}

/**
 * Compare an optional configured description against an incoming description.
 * @param configured - Currently configured description bytes, or null.
 * @param incoming - Newly received description bytes.
 * @returns True when configured is non-null and byte-identical to incoming.
 */
function descriptionEquals(
    configured: Uint8Array | null,
    incoming: Uint8Array
): boolean {
    if (configured?.byteLength !== incoming.byteLength) {
        return false;
    }

    for (let index = 0; index < configured.byteLength; index += 1) {
        if (configured[index] !== incoming[index]) {
            return false;
        }
    }

    return true;
}

/**
 * Close an audio MSTG writer cleanly, swallowing close races during teardown.
 * @param writer - MediaStreamTrackGenerator writable stream writer.
 */
async function closeAudioMstgWriter(
    writer: StreamAudioMstgWriterLike
): Promise<void> {
    try {
        await writer.close();
    } catch {}
}

/**
 * Compute an initial frame duration estimate in microseconds for a codec,
 * sample rate and leading packet payload before AudioData.duration is observed.
 * @param codec - Wire DHWA codec id.
 * @param sampleRate - Audio sample rate in Hz.
 * @param payload - Encoded audio frame bytes (used for Opus TOC duration).
 * @returns Estimated frame duration in microseconds.
 */
function defaultFrameStepUs(
    codec: number,
    sampleRate: number,
    payload: Uint8Array
): number {
    if (codec === DHWA_CODEC_ID.AAC) {
        return Math.max(
            1,
            Math.round((AAC_SAMPLES_PER_FRAME / sampleRate) * 1_000_000)
        );
    }

    return parseOpusTocFrameDurationUs(payload) ?? OPUS_DEFAULT_FRAME_STEP_US;
}

/**
 * Create a MediaStreamTrackGenerator audio sink feeding a hidden audio element
 * so multichannel PCM bypasses AudioContext.destination.maxChannelCount.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @returns Frozen StreamAudioSink backed by MSTG.
 */
export function createMstgAudioSink(
    scope: StreamScope,
    stage: StreamStagePort
): StreamAudioSink {
    if (
        !isAudioMstgCtor(scope.MediaStreamTrackGenerator) ||
        !isMediaStreamCtor(scope.MediaStream)
    ) {
        throw new Error('Audio MediaStreamTrackGenerator unavailable');
    }

    const generator = new scope.MediaStreamTrackGenerator({ kind: 'audio' });
    const writer = generator.writable.getWriter();
    const stream = new scope.MediaStream([generator]);
    const audioEl = stage.mountAudio();

    audioEl.setSrcObject(stream);
    void audioEl.play();

    let destroyed = false;
    let dropped = 0;
    let inFlightWrites = 0;
    let playOriginMs: number | null = null;
    let writtenDurationMs = 0;

    const writeAudioData = async (
        clone: StreamAudioDataLike
    ): Promise<void> => {
        try {
            await writer.write(clone);
        } catch {
            clone.close();
            dropped += 1;
        } finally {
            inFlightWrites -= 1;
        }
    };

    return Object.freeze({
        destroy: (): void => {
            if (destroyed) {
                return;
            }

            destroyed = true;
            void closeAudioMstgWriter(writer);
            generator.stop();
            audioEl.pause();
            audioEl.setSrcObject(null);
            audioEl.unmount();
        },
        droppedCount: (): number => dropped,
        mode: 'mstg',
        outputLatencyMs: (): number | null => null,
        play: (audioData: StreamAudioDataLike): void => {
            if (destroyed) {
                return;
            }

            const desiredSize = writer.desiredSize;

            if (
                inFlightWrites >= MAX_MSTG_IN_FLIGHT_WRITES ||
                (typeof desiredSize === 'number' &&
                    Number.isFinite(desiredSize) &&
                    desiredSize <= 0)
            ) {
                dropped += 1;

                return;
            }

            const rawDurationUs = audioData.duration;
            const frameDurMs =
                Number.isFinite(rawDurationUs) && rawDurationUs > 0
                    ? rawDurationUs / 1000
                    : audioData.sampleRate > 0 && audioData.numberOfFrames > 0
                      ? (audioData.numberOfFrames / audioData.sampleRate) * 1000
                      : 0;
            const nowMs = scope.performance.now();

            if (playOriginMs === null) {
                playOriginMs = nowMs;
                writtenDurationMs = 0;
            } else {
                const elapsedMs = Math.max(0, nowMs - playOriginMs);

                if (writtenDurationMs < elapsedMs - MSTG_UNDERFLOW_RESET_MS) {
                    playOriginMs = nowMs;
                    writtenDurationMs = 0;
                } else if (
                    writtenDurationMs + frameDurMs >
                    elapsedMs + MSTG_MAX_LEAD_MS
                ) {
                    dropped += 1;

                    return;
                }
            }

            writtenDurationMs += frameDurMs;

            const clone = audioData.clone();

            inFlightWrites += 1;
            void writeAudioData(clone);
        }
    });
}

/**
 * Create a Web Audio API AudioContext audio sink with bounded jitter
 * scheduling, f32-planar copyTo conversion and safe maxChannelCount clamping.
 * @param scope - Injected browser scope.
 * @returns Frozen StreamAudioSink backed by AudioContext.
 */
export function createWebAudioSink(scope: StreamScope): StreamAudioSink {
    if (!isAudioContextCtor(scope.AudioContext)) {
        throw new Error('AudioContext unavailable');
    }

    const ctx = new scope.AudioContext({ latencyHint: 'interactive' });
    const activeSources = new Set<StreamAudioBufferSourceNodeLike>();
    const planarCopyOptions: StreamAudioDataCopyOptionsLike[] = [];
    let configuredChannels = 0;
    let destroyed = false;
    let dropped = 0;
    let nextPlayTime = 0;

    const resumeContext = async (): Promise<void> => {
        try {
            await ctx.resume();
        } catch {}
    };
    const closeContext = async (): Promise<void> => {
        try {
            await ctx.close();
        } catch {}
    };

    return Object.freeze({
        destroy: (): void => {
            if (destroyed) {
                return;
            }

            destroyed = true;

            for (const source of [...activeSources]) {
                source.onended = null;

                try {
                    source.stop();
                } catch {
                    // Ignore stop errors for sources that already finished.
                }

                try {
                    source.disconnect();
                } catch {
                    // Ignore disconnect errors during teardown.
                }
            }

            activeSources.clear();
            void closeContext();
        },
        droppedCount: (): number => dropped,
        mode: 'webaudio',
        outputLatencyMs: (): number | null => {
            const latencySec = ctx.outputLatency;

            if (
                typeof latencySec !== 'number' ||
                !Number.isFinite(latencySec)
            ) {
                return null;
            }

            return roundOrNull(latencySec * 1000, 3);
        },
        play: (audioData: StreamAudioDataLike): void => {
            if (destroyed) {
                return;
            }

            if (ctx.state === 'suspended') {
                void resumeContext();
            }

            const channels = audioData.numberOfChannels;
            const frames = audioData.numberOfFrames;
            const sampleRate = audioData.sampleRate;

            if (channels <= 0 || frames <= 0 || sampleRate <= 0) {
                dropped += 1;

                return;
            }

            if (channels !== configuredChannels) {
                configuredChannels = channels;

                while (planarCopyOptions.length < channels) {
                    planarCopyOptions.push(
                        Object.freeze({
                            format: 'f32-planar',
                            planeIndex: planarCopyOptions.length
                        })
                    );
                }

                const targetChannels = Math.max(
                    1,
                    Math.min(channels, ctx.destination.maxChannelCount)
                );

                try {
                    ctx.destination.channelCount = targetChannels;
                } catch {
                    // Ignore destination channelCount restrictions on constrained backends.
                }
            }

            const now = ctx.currentTime;

            if (
                activeSources.size >= WEBAUDIO_MAX_ACTIVE_SOURCES ||
                nextPlayTime > now + WEBAUDIO_MAX_LEAD_SEC
            ) {
                dropped += 1;
                nextPlayTime = now + WEBAUDIO_TARGET_LEAD_SEC;

                return;
            }

            if (nextPlayTime < now + WEBAUDIO_MIN_LEAD_SEC) {
                nextPlayTime = now + WEBAUDIO_TARGET_LEAD_SEC;
            }

            const buffer = ctx.createBuffer(channels, frames, sampleRate);

            for (let ch = 0; ch < channels; ch += 1) {
                audioData.copyTo(
                    buffer.getChannelData(ch),
                    expectDefined(planarCopyOptions[ch], 'planar copy options')
                );
            }

            const source = ctx.createBufferSource();

            source.buffer = buffer;
            source.connect(ctx.destination);
            activeSources.add(source);
            source.onended = (): void => {
                activeSources.delete(source);
                source.onended = null;

                try {
                    source.disconnect();
                } catch {
                    // Ignore disconnect races after teardown.
                }
            };

            const playAt = nextPlayTime;

            source.start(playAt);
            nextPlayTime = playAt + buffer.duration;
        }
    });
}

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

/**
 * Create the WebCodecs AudioDecoder pipeline consuming 24-byte DHWA packets,
 * synthesizing fallback OpusHead or AAC-LC AudioSpecificConfig when DESC is
 * lost, guaranteeing AudioData.close() in finally and reporting rolling stats.
 * @param requestedRender - Requested audio output backend.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param clockSync - Shared DHPP clock sync tracker.
 * @returns Frozen WebCodecsAudioPipeline.
 */
export function createWebCodecsAudioPipeline(
    requestedRender: WebCodecsAudioRenderMode,
    scope: StreamScope,
    stage: StreamStagePort,
    clockSync: ClockSyncTracker
): WebCodecsAudioPipeline {
    if (
        !isAudioDecoderStatic(scope.AudioDecoder) ||
        !isEncodedAudioChunkCtor(scope.EncodedAudioChunk)
    ) {
        throw new Error('AudioDecoder is not supported on this device');
    }

    const AudioDecoderCtor = scope.AudioDecoder;
    const EncodedAudioChunkCtor = scope.EncodedAudioChunk;
    const sink = createAudioSink(requestedRender, scope, stage);
    const arrivalE2eWindow = createSampleWindow(AUDIO_METRIC_WINDOW_SIZE);
    const decodeWindow = createSampleWindow(AUDIO_METRIC_WINDOW_SIZE);
    const inFlightDecode = new Map<number, InFlightAudioMeta>();
    const pendingDuringConfig: PendingAudioPacket[] = [];
    const timestampAnchor = createMonotonicTimestampAnchor();

    let audioError: string | null = null;
    let configuredChannels: number | null = null;
    let configuredCodec = 0;
    let configuredCodecName: string | null = null;
    let configuredDescription: Uint8Array | null = null;
    let configuredSampleRate = 0;
    let configuring = false;
    let decoderFailed = false;
    let destroyed = false;
    let explicitDescChannels = 0;
    let explicitDescCodec = 0;
    let explicitDescription: Uint8Array | null = null;
    let explicitDescSampleRate = 0;
    let framesDecoded = 0;
    let framesDropped = 0;
    let lastSubmittedFrameId = -1;
    let needsKeyFrame = true;
    let observedFrameStepUs = OPUS_DEFAULT_FRAME_STEP_US;

    const decoder = new AudioDecoderCtor({
        error: (error: unknown): void => {
            decoderFailed = true;
            audioError = describeError(error);
        },
        output: (audioData: StreamAudioDataLike): void => {
            const decodeDoneMs = scope.performance.now();
            let meta = inFlightDecode.get(audioData.timestamp);

            if (meta !== undefined) {
                inFlightDecode.delete(audioData.timestamp);
            } else {
                const oldest = inFlightDecode.entries().next();

                if (!oldest.done) {
                    const [oldestKey, oldestMeta] = oldest.value;

                    inFlightDecode.delete(oldestKey);
                    meta = oldestMeta;
                }
            }

            try {
                if (destroyed) {
                    return;
                }

                if (
                    Number.isFinite(audioData.duration) &&
                    audioData.duration > 0
                ) {
                    observedFrameStepUs = audioData.duration;
                }

                framesDecoded += 1;

                if (meta !== undefined) {
                    decodeWindow.push(decodeDoneMs - meta.decodeStartMs);

                    const expectedClientCaptureMs = clockSync.hostToClientMs(
                        meta.hostCaptureMs
                    );

                    if (expectedClientCaptureMs !== null) {
                        arrivalE2eWindow.push(
                            meta.arrivalMs - expectedClientCaptureMs
                        );
                    }
                }

                sink.play(audioData);
            } catch (error) {
                framesDropped += 1;
                audioError = describeError(error);
            } finally {
                audioData.close();
            }
        }
    });

    const matchesConfigured = (packet: DhwaPacket): boolean =>
        configuredCodec === packet.codec &&
        configuredChannels === packet.channels &&
        configuredSampleRate === packet.sampleRate;

    const resolveDescription = (
        packet: DhwaPacket
    ): { readonly description: Uint8Array | null; readonly valid: boolean } => {
        if (
            explicitDescription !== null &&
            explicitDescCodec === packet.codec &&
            explicitDescChannels === packet.channels &&
            explicitDescSampleRate === packet.sampleRate
        ) {
            return { description: explicitDescription, valid: true };
        }

        if (packet.codec === DHWA_CODEC_ID.OPUS) {
            return {
                description:
                    packet.channels === 6
                        ? buildOpusHead(OPUS_SURROUND_5_1, packet.sampleRate)
                        : null,
                valid: true
            };
        }

        if (isAdtsFrame(packet.payload)) {
            return { description: null, valid: true };
        }

        const asc = buildAacLcAudioSpecificConfig(
            packet.sampleRate,
            packet.channels
        );

        if (asc === null) {
            return { description: null, valid: false };
        }

        return { description: asc, valid: true };
    };

    const submitPacket = (packet: DhwaPacket, arrivalMs: number): void => {
        if (packet.frameId <= lastSubmittedFrameId) {
            framesDropped += 1;

            return;
        }

        const expectedClientCaptureMs = clockSync.hostToClientMs(
            packet.hostCaptureMs
        );

        if (
            expectedClientCaptureMs !== null &&
            arrivalMs - expectedClientCaptureMs > MAX_AUDIO_ARRIVAL_AGE_MS
        ) {
            framesDropped += 1;

            return;
        }

        const stepUs = Math.max(1, Math.round(observedFrameStepUs));
        const timestampUs = timestampAnchor.next(
            packet.hostCaptureMs,
            (packet.frameId - lastSubmittedFrameId) * stepUs
        );

        lastSubmittedFrameId = packet.frameId;

        const decodeStartMs = scope.performance.now();

        inFlightDecode.set(timestampUs, {
            arrivalMs,
            decodeStartMs,
            hostCaptureMs: packet.hostCaptureMs
        });

        if (inFlightDecode.size > MAX_IN_FLIGHT_AUDIO_DECODE) {
            const oldest = expectDefined(
                inFlightDecode.keys().next().value,
                'oldest audio decode key'
            );

            inFlightDecode.delete(oldest);
        }

        const chunkType: 'delta' | 'key' =
            needsKeyFrame || (packet.flags & DHWA_FLAG.KEY) !== 0
                ? 'key'
                : 'delta';

        try {
            const chunk = new EncodedAudioChunkCtor({
                data: packet.payload,
                timestamp: timestampUs,
                type: chunkType
            });

            decoder.decode(chunk);
            needsKeyFrame = false;
        } catch (error) {
            inFlightDecode.delete(timestampUs);
            framesDropped += 1;
            audioError = describeError(error);
        }
    };

    const ensureConfigured = async (packet: DhwaPacket): Promise<boolean> => {
        const spec = lookupDhwaCodec(packet.codec);

        if (spec === null) {
            audioError = `Unsupported audio codec id: ${packet.codec}`;

            return false;
        }

        const resolved = resolveDescription(packet);

        if (!resolved.valid) {
            audioError = `Unsupported AAC sample rate: ${packet.sampleRate}`;

            return false;
        }

        const config: StreamAudioDecoderConfigLike =
            resolved.description === null
                ? {
                      codec: spec.codec,
                      numberOfChannels: packet.channels,
                      sampleRate: packet.sampleRate
                  }
                : {
                      codec: spec.codec,
                      description: resolved.description,
                      numberOfChannels: packet.channels,
                      sampleRate: packet.sampleRate
                  };

        try {
            const support = await AudioDecoderCtor.isConfigSupported(config);

            if (destroyed) {
                return false;
            }

            if (support.supported !== true) {
                audioError = `Unsupported audio config: ${spec.name} ${packet.channels}ch ${packet.sampleRate}Hz`;

                return false;
            }

            decoder.configure(support.config ?? config);
            configuredCodec = packet.codec;
            configuredCodecName = spec.name;
            configuredChannels = packet.channels;
            configuredSampleRate = packet.sampleRate;
            configuredDescription =
                resolved.description === null
                    ? null
                    : new Uint8Array(resolved.description);
            needsKeyFrame = true;
            observedFrameStepUs = defaultFrameStepUs(
                packet.codec,
                packet.sampleRate,
                packet.payload
            );
            audioError = null;

            return true;
        } catch (error) {
            if (!destroyed) {
                audioError = describeError(error);
            }

            return false;
        }
    };

    const configureAndDrain = async (
        triggerPacket: DhwaPacket
    ): Promise<void> => {
        try {
            const ok = await ensureConfigured(triggerPacket);

            if (ok && !destroyed) {
                for (const item of pendingDuringConfig) {
                    submitPacket(item.packet, item.arrivalMs);
                }
            } else if (!destroyed) {
                framesDropped += pendingDuringConfig.length;
            }
        } finally {
            pendingDuringConfig.length = 0;
            configuring = false;
        }
    };

    return Object.freeze({
        destroy: (): void => {
            if (destroyed) {
                return;
            }

            destroyed = true;
            pendingDuringConfig.length = 0;
            inFlightDecode.clear();

            try {
                if (decoder.state !== 'closed') {
                    decoder.close();
                }
            } catch {
                // Ignore close races during shutdown.
            }

            sink.destroy();
        },
        getMetrics: (): WebCodecsAudioMetrics =>
            Object.freeze({
                audioArrivalE2eP50Ms: arrivalE2eWindow.percentiles().p50,
                audioChannels: configuredChannels,
                audioCodec: configuredCodecName,
                audioDecodeP50Ms: decodeWindow.percentiles().p50,
                audioError,
                audioFramesDecoded: framesDecoded,
                audioFramesDropped: framesDropped + sink.droppedCount(),
                audioOutputLatencyMs: sink.outputLatencyMs(),
                audioRender: sink.mode
            }),
        pushPacket: (packet: DhwaPacket, arrivalMs: number): void => {
            if (destroyed || decoderFailed) {
                return;
            }

            if ((packet.flags & DHWA_FLAG.DESC) !== 0) {
                const nextDesc = new Uint8Array(packet.payload);

                explicitDescription = nextDesc;
                explicitDescCodec = packet.codec;
                explicitDescChannels = packet.channels;
                explicitDescSampleRate = packet.sampleRate;

                if (
                    matchesConfigured(packet) &&
                    descriptionEquals(configuredDescription, nextDesc)
                ) {
                    return;
                }

                configuredCodec = 0;

                return;
            }

            if (!matchesConfigured(packet) || decoder.state !== 'configured') {
                if (!configuring) {
                    configuring = true;
                    pendingDuringConfig.length = 0;
                    pendingDuringConfig.push({ arrivalMs, packet });
                    void configureAndDrain(packet);

                    return;
                }

                if (
                    pendingDuringConfig.length >=
                    MAX_PENDING_AUDIO_DURING_CONFIG
                ) {
                    pendingDuringConfig.shift();
                    framesDropped += 1;
                }

                pendingDuringConfig.push({ arrivalMs, packet });

                return;
            }

            submitPacket(packet, arrivalMs);
        }
    });
}

/**
 * Read WebCodecs audio telemetry from an active pipeline, or return an empty
 * frozen fallback carrying any pipeline initialization error.
 * @param pipeline - Active audio pipeline, or null when inactive/failed.
 * @param initError - Initialization error message, or null.
 * @returns Frozen WebCodecsAudioMetrics snapshot.
 */
export function readWebCodecsAudioMetrics(
    pipeline: WebCodecsAudioPipeline | null,
    initError: string | null
): WebCodecsAudioMetrics {
    if (pipeline !== null) {
        return pipeline.getMetrics();
    }

    return Object.freeze({
        audioArrivalE2eP50Ms: null,
        audioChannels: null,
        audioCodec: null,
        audioDecodeP50Ms: null,
        audioError: initError,
        audioFramesDecoded: 0,
        audioFramesDropped: 0,
        audioOutputLatencyMs: null,
        audioRender: null
    });
}
