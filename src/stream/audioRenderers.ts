import type { ClockSyncTracker } from '../domain/dhpp';
import type { DhwaPacket } from '../domain/dhwa';
import type {
    ResolvedAudioRenderMode,
    WebCodecsAudioRenderMode
} from '../domain/protocol';
import {
    createAudioPipelineCore,
    destroyAudioPipeline,
    handleDecodedAudio,
    pushAudioPacket,
    recordAudioDecoderError,
    type AudioPipelineCore,
    type AudioPipelineRuntime
} from './audioDecodePipeline';
import { createAudioSink } from './audioSinks';
import { isAudioDecoderStatic, isEncodedAudioChunkCtor } from './guards';
import type {
    StreamAudioDataLike,
    StreamAudioDecoderLike,
    StreamAudioDecoderStatic,
    StreamAudioSink,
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
 * Construct the AudioDecoder wired to the pipeline core, destroying the sink
 * when construction fails so no output device or audio element leaks.
 * @param decoderCtor - AudioDecoder constructor.
 * @param core - Audio pipeline core owning the sink.
 * @returns Constructed AudioDecoder.
 */
function constructAudioDecoder(
    decoderCtor: StreamAudioDecoderStatic,
    core: AudioPipelineCore
): StreamAudioDecoderLike {
    try {
        return new decoderCtor({
            error: (error: unknown): void => {
                recordAudioDecoderError(core, error);
            },
            output: (audioData: StreamAudioDataLike): void => {
                handleDecodedAudio(core, audioData);
            }
        });
    } catch (error) {
        core.sink.destroy();
        throw error;
    }
}

/**
 * Snapshot the rolling audio telemetry of a live pipeline.
 * @param rt - Audio pipeline runtime.
 * @returns Frozen WebCodecsAudioMetrics.
 */
function snapshotAudioMetrics(rt: AudioPipelineRuntime): WebCodecsAudioMetrics {
    const { sink, state } = rt;

    return Object.freeze({
        audioArrivalE2eP50Ms: rt.arrivalE2eWindow.percentiles().p50,
        audioChannels: state.configuredChannels,
        audioCodec: state.configuredCodecName,
        audioDecodeP50Ms: rt.decodeWindow.percentiles().p50,
        audioError: state.audioError,
        audioFramesDecoded: state.framesDecoded,
        audioFramesDropped: state.framesDropped + sink.droppedCount(),
        audioOutputLatencyMs: sink.outputLatencyMs(),
        audioRender: sink.mode
    });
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

    const decoderCtor = scope.AudioDecoder;
    const sink = createAudioSink(requestedRender, scope, stage);
    const core = createAudioPipelineCore(scope, sink, clockSync);
    const rt: AudioPipelineRuntime = Object.freeze({
        ...core,
        chunkCtor: scope.EncodedAudioChunk,
        decoder: constructAudioDecoder(decoderCtor, core),
        decoderCtor
    });

    return Object.freeze({
        destroy: (): void => {
            destroyAudioPipeline(rt);
        },
        getMetrics: (): WebCodecsAudioMetrics => snapshotAudioMetrics(rt),
        pushPacket: (packet: DhwaPacket, arrivalMs: number): void => {
            pushAudioPacket(rt, packet, arrivalMs);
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
