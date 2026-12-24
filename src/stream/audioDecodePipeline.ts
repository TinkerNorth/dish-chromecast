import type { ClockSyncTracker } from '../domain/dhpp';
import { DHWA_FLAG, lookupDhwaCodec, type DhwaPacket } from '../domain/dhwa';
import {
    createMonotonicTimestampAnchor,
    type MonotonicTimestampAnchor
} from '../domain/monotonicTimestamp';
import { describeError, expectDefined } from '../domain/report';
import { createSampleWindow, type SampleWindow } from '../domain/rollingStats';
import { serialDistance } from '../domain/serialNumber';
import {
    buildAudioDecoderConfig,
    defaultFrameStepUs,
    descriptionEquals,
    OPUS_DEFAULT_FRAME_STEP_US,
    resolveAudioDescription,
    type ExplicitAudioDescription
} from './audioDecoderConfig';
import type {
    StreamAudioDataLike,
    StreamAudioDecoderLike,
    StreamAudioDecoderStatic,
    StreamAudioSink,
    StreamEncodedAudioChunkCtor,
    StreamScope
} from './types';

const AUDIO_METRIC_WINDOW_SIZE = 256;
const MAX_AUDIO_ARRIVAL_AGE_MS = 120;
const MAX_IN_FLIGHT_AUDIO_DECODE = 120;
const MAX_PENDING_AUDIO_DURING_CONFIG = 2;

interface InFlightAudioMeta {
    readonly arrivalMs: number;
    readonly decodeStartMs: number;
    readonly hostCaptureMs: number;
}

interface PendingAudioPacket {
    readonly arrivalMs: number;
    readonly packet: DhwaPacket;
}

export interface AudioPipelineState {
    audioError: string | null;
    configuredChannels: number | null;
    configuredCodec: number;
    configuredCodecName: string | null;
    configuredDescription: Uint8Array | null;
    configuredSampleRate: number;
    configuring: boolean;
    decoderFailed: boolean;
    destroyed: boolean;
    explicitDescription: ExplicitAudioDescription | null;
    framesDecoded: number;
    framesDropped: number;
    lastSubmittedFrameId: number | null;
    needsKeyFrame: boolean;
    observedFrameStepUs: number;
}

export interface AudioPipelineCore {
    readonly arrivalE2eWindow: SampleWindow;
    readonly clockSync: ClockSyncTracker;
    readonly decodeWindow: SampleWindow;
    readonly inFlightDecode: Map<number, InFlightAudioMeta>;
    readonly pendingDuringConfig: PendingAudioPacket[];
    readonly scope: StreamScope;
    readonly sink: StreamAudioSink;
    readonly state: AudioPipelineState;
    readonly timestampAnchor: MonotonicTimestampAnchor;
}

export interface AudioPipelineRuntime extends AudioPipelineCore {
    readonly chunkCtor: StreamEncodedAudioChunkCtor;
    readonly decoder: StreamAudioDecoderLike;
    readonly decoderCtor: StreamAudioDecoderStatic;
}

/**
 * Create the decoder-independent part of an audio pipeline: rolling windows,
 * in-flight and pending queues, the timestamp anchor and the mutable state.
 * @param scope - Injected browser scope.
 * @param sink - Audio output sink receiving decoded AudioData.
 * @param clockSync - Shared DHPP clock sync tracker.
 * @returns AudioPipelineCore with a fresh mutable state record.
 */
export function createAudioPipelineCore(
    scope: StreamScope,
    sink: StreamAudioSink,
    clockSync: ClockSyncTracker
): AudioPipelineCore {
    return {
        arrivalE2eWindow: createSampleWindow(AUDIO_METRIC_WINDOW_SIZE),
        clockSync,
        decodeWindow: createSampleWindow(AUDIO_METRIC_WINDOW_SIZE),
        inFlightDecode: new Map<number, InFlightAudioMeta>(),
        pendingDuringConfig: [],
        scope,
        sink,
        state: {
            audioError: null,
            configuredChannels: null,
            configuredCodec: 0,
            configuredCodecName: null,
            configuredDescription: null,
            configuredSampleRate: 0,
            configuring: false,
            decoderFailed: false,
            destroyed: false,
            explicitDescription: null,
            framesDecoded: 0,
            framesDropped: 0,
            lastSubmittedFrameId: null,
            needsKeyFrame: true,
            observedFrameStepUs: OPUS_DEFAULT_FRAME_STEP_US
        },
        timestampAnchor: createMonotonicTimestampAnchor()
    };
}

/**
 * Remove and return the in-flight metadata for a decoded timestamp, falling
 * back to the oldest in-flight entry when the decoder shifted the timestamp.
 * @param inFlight - In-flight decode metadata keyed by chunk timestamp.
 * @param timestamp - Decoded AudioData timestamp in microseconds.
 * @returns Matched metadata, or undefined when nothing is in flight.
 */
function takeInFlightMeta(
    inFlight: Map<number, InFlightAudioMeta>,
    timestamp: number
): InFlightAudioMeta | undefined {
    const meta = inFlight.get(timestamp);

    if (meta !== undefined) {
        inFlight.delete(timestamp);

        return meta;
    }

    const oldest = inFlight.entries().next();

    if (oldest.done === true) {
        return undefined;
    }

    const [oldestKey, oldestMeta] = oldest.value;

    inFlight.delete(oldestKey);

    return oldestMeta;
}

/**
 * Record a fatal AudioDecoder error so later packets are ignored.
 * @param core - Audio pipeline core.
 * @param error - Error reported by the decoder.
 */
export function recordAudioDecoderError(
    core: AudioPipelineCore,
    error: unknown
): void {
    core.state.decoderFailed = true;
    core.state.audioError = describeError(error);
}

/**
 * Push decode latency and arrival E2E samples for a decoded frame.
 * @param core - Audio pipeline core.
 * @param meta - In-flight metadata captured at submit time.
 * @param decodeDoneMs - Decoder output timestamp in client milliseconds.
 */
function recordDecodeTiming(
    core: AudioPipelineCore,
    meta: InFlightAudioMeta,
    decodeDoneMs: number
): void {
    core.decodeWindow.push(decodeDoneMs - meta.decodeStartMs);

    const expectedClientCaptureMs = core.clockSync.hostToClientMs(
        meta.hostCaptureMs
    );

    if (expectedClientCaptureMs !== null) {
        core.arrivalE2eWindow.push(meta.arrivalMs - expectedClientCaptureMs);
    }
}

/**
 * Handle one decoder output: update frame step and timing stats, hand the
 * frame to the sink and always close the AudioData.
 * @param core - Audio pipeline core.
 * @param audioData - Decoded AudioData owned by this callback.
 */
export function handleDecodedAudio(
    core: AudioPipelineCore,
    audioData: StreamAudioDataLike
): void {
    const { state } = core;
    const decodeDoneMs = core.scope.performance.now();
    const meta = takeInFlightMeta(core.inFlightDecode, audioData.timestamp);

    try {
        if (state.destroyed) {
            return;
        }

        if (Number.isFinite(audioData.duration) && audioData.duration > 0) {
            state.observedFrameStepUs = audioData.duration;
        }

        state.framesDecoded += 1;

        if (meta !== undefined) {
            recordDecodeTiming(core, meta, decodeDoneMs);
        }

        core.sink.play(audioData);
    } catch (error) {
        state.framesDropped += 1;
        state.audioError = describeError(error);
    } finally {
        audioData.close();
    }
}

/**
 * Decide whether a packet must be dropped before decode because it is a
 * duplicate/reordered frame or arrived too late to play in sync.
 * @param core - Audio pipeline core.
 * @param packet - Incoming DHWA packet.
 * @param gap - How far its id is from the last one submitted.
 * @param arrivalMs - Client arrival timestamp in milliseconds.
 * @returns True when the packet should be dropped.
 */
function shouldDropBeforeDecode(
    core: AudioPipelineCore,
    packet: DhwaPacket,
    gap: number,
    arrivalMs: number
): boolean {
    if (gap <= 0) {
        return true;
    }

    const expectedClientCaptureMs = core.clockSync.hostToClientMs(
        packet.hostCaptureMs
    );

    return (
        expectedClientCaptureMs !== null &&
        arrivalMs - expectedClientCaptureMs > MAX_AUDIO_ARRIVAL_AGE_MS
    );
}

/**
 * Record in-flight metadata for a submitted chunk, evicting the oldest entry
 * once the in-flight cap is exceeded.
 * @param core - Audio pipeline core.
 * @param timestampUs - Chunk timestamp in microseconds.
 * @param meta - Metadata to record.
 */
function trackInFlight(
    core: AudioPipelineCore,
    timestampUs: number,
    meta: InFlightAudioMeta
): void {
    core.inFlightDecode.set(timestampUs, meta);

    if (core.inFlightDecode.size > MAX_IN_FLIGHT_AUDIO_DECODE) {
        const oldest = expectDefined(
            core.inFlightDecode.keys().next().value,
            'oldest audio decode key'
        );

        core.inFlightDecode.delete(oldest);
    }
}

/**
 * Submit one packet to the configured decoder with a monotonic timestamp,
 * key-frame-first chunk typing and in-flight timing metadata.
 * @param rt - Audio pipeline runtime.
 * @param packet - DHWA packet matching the configured stream.
 * @param arrivalMs - Client arrival timestamp in milliseconds.
 */
export function submitAudioPacket(
    rt: AudioPipelineRuntime,
    packet: DhwaPacket,
    arrivalMs: number
): void {
    const { state } = rt;
    const gap =
        state.lastSubmittedFrameId === null
            ? 1
            : serialDistance(state.lastSubmittedFrameId, packet.frameId);

    if (shouldDropBeforeDecode(rt, packet, gap, arrivalMs)) {
        state.framesDropped += 1;

        return;
    }

    const stepUs = Math.max(1, Math.round(state.observedFrameStepUs));
    const timestampUs = rt.timestampAnchor.next(
        packet.hostCaptureMs,
        gap * stepUs
    );

    state.lastSubmittedFrameId = packet.frameId;
    trackInFlight(rt, timestampUs, {
        arrivalMs,
        decodeStartMs: rt.scope.performance.now(),
        hostCaptureMs: packet.hostCaptureMs
    });

    const chunkType: 'delta' | 'key' =
        state.needsKeyFrame || (packet.flags & DHWA_FLAG.KEY) !== 0
            ? 'key'
            : 'delta';

    try {
        const chunk = new rt.chunkCtor({
            data: packet.payload,
            timestamp: timestampUs,
            type: chunkType
        });

        rt.decoder.decode(chunk);
        state.needsKeyFrame = false;
    } catch (error) {
        rt.inFlightDecode.delete(timestampUs);
        state.framesDropped += 1;
        state.audioError = describeError(error);
    }
}

/**
 * Probe and apply a decoder configuration for a packet's codec, channel count
 * and sample rate, resolving explicit or synthesized descriptions.
 * @param rt - Audio pipeline runtime.
 * @param packet - Packet that triggers configuration.
 * @returns True when the decoder was configured and the pipeline is live.
 */
async function ensureAudioConfigured(
    rt: AudioPipelineRuntime,
    packet: DhwaPacket
): Promise<boolean> {
    const { state } = rt;
    const spec = lookupDhwaCodec(packet.codec);

    if (spec === null) {
        state.audioError = `Unsupported audio codec id: ${packet.codec}`;

        return false;
    }

    const resolved = resolveAudioDescription(state.explicitDescription, packet);

    if (!resolved.valid) {
        state.audioError = `Unsupported AAC sample rate: ${packet.sampleRate}`;

        return false;
    }

    const config = buildAudioDecoderConfig(spec, packet, resolved.description);

    try {
        const support = await rt.decoderCtor.isConfigSupported(config);

        if (state.destroyed) {
            return false;
        }

        if (support.supported !== true) {
            state.audioError = `Unsupported audio config: ${spec.name} ${packet.channels}ch ${packet.sampleRate}Hz`;

            return false;
        }

        rt.decoder.configure(support.config ?? config);
        state.configuredCodec = packet.codec;
        state.configuredCodecName = spec.name;
        state.configuredChannels = packet.channels;
        state.configuredSampleRate = packet.sampleRate;
        state.configuredDescription =
            resolved.description === null
                ? null
                : new Uint8Array(resolved.description);
        state.needsKeyFrame = true;
        state.observedFrameStepUs = defaultFrameStepUs(
            packet.codec,
            packet.sampleRate,
            packet.payload
        );
        state.audioError = null;

        return true;
    } catch (error) {
        if (!state.destroyed) {
            state.audioError = describeError(error);
        }

        return false;
    }
}

/**
 * Configure the decoder for a trigger packet, then submit or drop every packet
 * queued while configuration was in progress.
 * @param rt - Audio pipeline runtime.
 * @param triggerPacket - Packet that started configuration.
 */
async function configureAndDrain(
    rt: AudioPipelineRuntime,
    triggerPacket: DhwaPacket
): Promise<void> {
    const { state } = rt;

    try {
        const ok = await ensureAudioConfigured(rt, triggerPacket);

        if (ok && !state.destroyed) {
            for (const item of rt.pendingDuringConfig) {
                submitAudioPacket(rt, item.packet, item.arrivalMs);
            }
        } else if (!state.destroyed) {
            state.framesDropped += rt.pendingDuringConfig.length;
        }
    } finally {
        rt.pendingDuringConfig.length = 0;
        state.configuring = false;
    }
}

/**
 * Check whether a packet matches the currently configured stream parameters.
 * @param state - Audio pipeline state.
 * @param packet - Incoming DHWA packet.
 * @returns True when codec, channel count and sample rate all match.
 */
function matchesConfigured(
    state: AudioPipelineState,
    packet: DhwaPacket
): boolean {
    return (
        state.configuredCodec === packet.codec &&
        state.configuredChannels === packet.channels &&
        state.configuredSampleRate === packet.sampleRate
    );
}

/**
 * Cache an explicit DESC payload and force reconfiguration unless it is
 * byte-identical to the description already configured for the same stream.
 * @param state - Audio pipeline state.
 * @param packet - DHWA packet carrying the DESC flag.
 */
function recordExplicitDescription(
    state: AudioPipelineState,
    packet: DhwaPacket
): void {
    const nextDesc = new Uint8Array(packet.payload);

    state.explicitDescription = {
        channels: packet.channels,
        codec: packet.codec,
        description: nextDesc,
        sampleRate: packet.sampleRate
    };

    if (
        matchesConfigured(state, packet) &&
        descriptionEquals(state.configuredDescription, nextDesc)
    ) {
        return;
    }

    state.configuredCodec = 0;
}

/**
 * Start configuration for a packet, or queue it behind an in-progress
 * configuration keeping only the newest packets.
 * @param rt - Audio pipeline runtime.
 * @param packet - Packet that needs a (re)configured decoder.
 * @param arrivalMs - Client arrival timestamp in milliseconds.
 */
function queueForConfiguration(
    rt: AudioPipelineRuntime,
    packet: DhwaPacket,
    arrivalMs: number
): void {
    const { pendingDuringConfig, state } = rt;

    if (!state.configuring) {
        state.configuring = true;
        pendingDuringConfig.length = 0;
        pendingDuringConfig.push({ arrivalMs, packet });
        void configureAndDrain(rt, packet);

        return;
    }

    if (pendingDuringConfig.length >= MAX_PENDING_AUDIO_DURING_CONFIG) {
        pendingDuringConfig.shift();
        state.framesDropped += 1;
    }

    pendingDuringConfig.push({ arrivalMs, packet });
}

/**
 * Route one incoming DHWA packet: cache DESC payloads, (re)configure on
 * stream parameter changes and submit everything else for decode.
 * @param rt - Audio pipeline runtime.
 * @param packet - Incoming DHWA packet.
 * @param arrivalMs - Client arrival timestamp in milliseconds.
 */
export function pushAudioPacket(
    rt: AudioPipelineRuntime,
    packet: DhwaPacket,
    arrivalMs: number
): void {
    const { state } = rt;

    if (state.destroyed || state.decoderFailed) {
        return;
    }

    if ((packet.flags & DHWA_FLAG.DESC) !== 0) {
        recordExplicitDescription(state, packet);

        return;
    }

    if (
        !matchesConfigured(state, packet) ||
        rt.decoder.state !== 'configured'
    ) {
        queueForConfiguration(rt, packet, arrivalMs);

        return;
    }

    submitAudioPacket(rt, packet, arrivalMs);
}

/**
 * Tear down the pipeline once: drop queues, close the decoder and destroy
 * the sink.
 * @param rt - Audio pipeline runtime.
 */
export function destroyAudioPipeline(rt: AudioPipelineRuntime): void {
    const { state } = rt;

    if (state.destroyed) {
        return;
    }

    state.destroyed = true;
    rt.pendingDuringConfig.length = 0;
    rt.inFlightDecode.clear();

    try {
        if (rt.decoder.state !== 'closed') {
            rt.decoder.close();
        }
    } catch {
        // Ignore close races during shutdown.
    }

    rt.sink.destroy();
}
