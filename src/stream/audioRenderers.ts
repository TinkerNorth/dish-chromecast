import type { ClockSyncTracker } from '../domain/dhpp';
import { decodeDhwaPacket, type DhwaPacket } from '../domain/dhwa';
import type {
    ResolvedAudioRenderMode,
    WebCodecsAudioRenderMode
} from '../domain/protocol';
import { describeError } from '../domain/report';
import {
    createAudioPipelineRuntime,
    destroyAudioPipeline,
    pushAudioPacket
} from './audioDecodePipeline';
import { createAudioSink } from './audioSinks';
import {
    isAudioDecoderStatic,
    isEncodedAudioChunkCtor,
    toBinaryBytes
} from './guards';
import type {
    StreamAudioSink,
    StreamDataChannelLike,
    StreamScope,
    StreamStagePort
} from './types';

export type { StreamAudioSink };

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

    const sink = createAudioSink(requestedRender, scope, stage);
    const rt = createAudioPipelineRuntime(
        scope,
        sink,
        clockSync,
        scope.AudioDecoder,
        scope.EncodedAudioChunk
    );

    return Object.freeze({
        destroy: (): void => {
            destroyAudioPipeline(rt);
        },
        getMetrics: (): WebCodecsAudioMetrics => {
            const { sink: activeSink, state } = rt;

            return Object.freeze({
                audioArrivalE2eP50Ms: rt.arrivalE2eWindow.percentiles().p50,
                audioChannels: state.configuredChannels,
                audioCodec: state.configuredCodecName,
                audioDecodeP50Ms: rt.decodeWindow.percentiles().p50,
                audioError: state.audioError,
                audioFramesDecoded: state.framesDecoded,
                audioFramesDropped:
                    state.framesDropped + activeSink.droppedCount(),
                audioOutputLatencyMs: activeSink.outputLatencyMs(),
                audioRender: activeSink.mode
            });
        },
        pushPacket: (packet: DhwaPacket, arrivalMs: number): void => {
            pushAudioPacket(rt, packet, arrivalMs);
        }
    });
}

export interface OptionalAudioPipeline {
    readonly initError: string | null;
    readonly pipeline: WebCodecsAudioPipeline | null;
}

/**
 * Start the optional WebCodecs DataChannel audio pipeline; an initialization
 * failure keeps video alive and is captured as initError for telemetry.
 * @param enabled - Whether DataChannel audio is enabled for the session.
 * @param requestedRender - Requested audio output backend.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param clockSync - Shared clock sync tracker.
 * @returns Pipeline handle (or null) and initialization error (or null).
 */
export function startOptionalAudioPipeline(
    enabled: boolean,
    requestedRender: WebCodecsAudioRenderMode,
    scope: StreamScope,
    stage: StreamStagePort,
    clockSync: ClockSyncTracker
): OptionalAudioPipeline {
    if (!enabled) {
        return { initError: null, pipeline: null };
    }

    try {
        return {
            initError: null,
            pipeline: createWebCodecsAudioPipeline(
                requestedRender,
                scope,
                stage,
                clockSync
            )
        };
    } catch (error) {
        return { initError: describeError(error), pipeline: null };
    }
}

interface MonotonicClock {
    readonly now: () => number;
}

/**
 * Decode a binary DataChannel payload as a DHWA packet and forward it to an
 * active audio pipeline when the session is still live.
 * @param stopped - Whether the owning session has stopped.
 * @param pipeline - Active audio pipeline, or null when inactive.
 * @param clock - Monotonic performance clock returning arrival time in milliseconds.
 * @param data - Raw RTCDataChannel message payload.
 */
export function dispatchDhwaAudioData(
    stopped: boolean,
    pipeline: WebCodecsAudioPipeline | null,
    clock: MonotonicClock,
    data: unknown
): void {
    if (stopped || pipeline === null) {
        return;
    }

    const arrivalMs = clock.now();
    const bytes = toBinaryBytes(data);
    const packet = bytes === null ? null : decodeDhwaPacket(bytes);

    if (packet !== null) {
        pipeline.pushPacket(packet, arrivalMs);
    }
}

/**
 * Track a binary audio DataChannel and route DHWA packets to an active audio
 * pipeline while the owning session is live.
 * @param channels - Session channel tracking set.
 * @param channel - Local or remote audio DataChannel.
 * @param isStopped - Predicate returning true once the session has stopped.
 * @param getPipeline - Accessor returning the active audio pipeline, or null.
 * @param clock - Monotonic clock returning arrival time in milliseconds.
 */
export function attachAudioDataChannel(
    channels: Set<StreamDataChannelLike>,
    channel: StreamDataChannelLike,
    isStopped: () => boolean,
    getPipeline: () => WebCodecsAudioPipeline | null,
    clock: MonotonicClock
): void {
    channels.add(channel);
    channel.binaryType = 'arraybuffer';
    channel.onmessage = (event): void => {
        dispatchDhwaAudioData(isStopped(), getPipeline(), clock, event.data);
    };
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
