import { expectDefined } from '../domain/report';
import { roundOrNull } from '../domain/rollingStats';
import { isAudioContextCtor } from './guards';
import type {
    StreamAudioBufferSourceNodeLike,
    StreamAudioContextLike,
    StreamAudioDataCopyOptionsLike,
    StreamAudioDataLike,
    StreamAudioSink,
    StreamScope
} from './types';

const WEBAUDIO_MAX_ACTIVE_SOURCES = 16;
const WEBAUDIO_MAX_LEAD_SEC = 0.12;
const WEBAUDIO_MIN_LEAD_SEC = 0.005;
const WEBAUDIO_TARGET_LEAD_SEC = 0.025;

interface WebAudioSinkState {
    readonly activeSources: Set<StreamAudioBufferSourceNodeLike>;
    configuredChannels: number;
    readonly ctx: StreamAudioContextLike;
    destroyed: boolean;
    dropped: number;
    nextPlayTime: number;
    readonly planarCopyOptions: StreamAudioDataCopyOptionsLike[];
}

/**
 * Resume a suspended AudioContext.
 * @param ctx - Web Audio context.
 */
async function resumeContext(ctx: StreamAudioContextLike): Promise<void> {
    try {
        await ctx.resume();
    } catch {
        // resume() rejects while autoplay is blocked or the context is
        // closing; play() retries on the next frame while still suspended.
    }
}

/**
 * Close an AudioContext during teardown.
 * @param ctx - Web Audio context.
 */
async function closeContext(ctx: StreamAudioContextLike): Promise<void> {
    try {
        await ctx.close();
    } catch {
        // close() rejects only when the context is already closed, in which
        // case there is nothing left to release.
    }
}

/**
 * Detach, stop and disconnect a buffer source, ignoring teardown races.
 * @param source - Scheduled AudioBufferSourceNode.
 */
function releaseSource(source: StreamAudioBufferSourceNodeLike): void {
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

/**
 * Stop every scheduled source and close the AudioContext once.
 * @param state - Web Audio sink state.
 */
function destroyWebAudioSink(state: WebAudioSinkState): void {
    if (state.destroyed) {
        return;
    }

    state.destroyed = true;

    for (const source of [...state.activeSources]) {
        releaseSource(source);
    }

    state.activeSources.clear();
    void closeContext(state.ctx);
}

/**
 * Read the AudioContext output latency in milliseconds.
 * @param ctx - Web Audio context.
 * @returns Rounded latency in milliseconds, or null when unreported.
 */
function readOutputLatencyMs(ctx: StreamAudioContextLike): number | null {
    const latencySec = ctx.outputLatency;

    if (typeof latencySec !== 'number' || !Number.isFinite(latencySec)) {
        return null;
    }

    return roundOrNull(latencySec * 1000, 3);
}

/**
 * Grow the f32-planar copy option table and clamp the destination channel
 * count when the incoming channel count changes.
 * @param state - Web Audio sink state.
 * @param channels - Incoming AudioData channel count.
 */
function configureChannels(state: WebAudioSinkState, channels: number): void {
    if (channels === state.configuredChannels) {
        return;
    }

    state.configuredChannels = channels;

    while (state.planarCopyOptions.length < channels) {
        state.planarCopyOptions.push(
            Object.freeze({
                format: 'f32-planar',
                planeIndex: state.planarCopyOptions.length
            })
        );
    }

    const targetChannels = Math.max(
        1,
        Math.min(channels, state.ctx.destination.maxChannelCount)
    );

    try {
        state.ctx.destination.channelCount = targetChannels;
    } catch {
        // Ignore destination channelCount restrictions on constrained backends.
    }
}

/**
 * Reserve the next jitter-buffered start time, or drop the frame when the
 * schedule leads too far or too many sources are active.
 * @param state - Web Audio sink state.
 * @returns Start time in context seconds, or null when the frame is dropped.
 */
function reservePlayTime(state: WebAudioSinkState): number | null {
    const now = state.ctx.currentTime;

    if (
        state.activeSources.size >= WEBAUDIO_MAX_ACTIVE_SOURCES ||
        state.nextPlayTime > now + WEBAUDIO_MAX_LEAD_SEC
    ) {
        state.dropped += 1;
        state.nextPlayTime = now + WEBAUDIO_TARGET_LEAD_SEC;

        return null;
    }

    if (state.nextPlayTime < now + WEBAUDIO_MIN_LEAD_SEC) {
        state.nextPlayTime = now + WEBAUDIO_TARGET_LEAD_SEC;
    }

    return state.nextPlayTime;
}

/**
 * Copy an AudioData frame into a buffer and schedule it at the reserved time.
 * @param state - Web Audio sink state.
 * @param audioData - Decoded AudioData with validated dimensions.
 * @param playAt - Reserved start time in context seconds.
 */
function scheduleAudioData(
    state: WebAudioSinkState,
    audioData: StreamAudioDataLike,
    playAt: number
): void {
    const { ctx } = state;
    const channels = audioData.numberOfChannels;
    const buffer = ctx.createBuffer(
        channels,
        audioData.numberOfFrames,
        audioData.sampleRate
    );

    for (let ch = 0; ch < channels; ch += 1) {
        audioData.copyTo(
            buffer.getChannelData(ch),
            expectDefined(state.planarCopyOptions[ch], 'planar copy options')
        );
    }

    const source = ctx.createBufferSource();

    source.buffer = buffer;
    source.connect(ctx.destination);
    state.activeSources.add(source);
    source.onended = (): void => {
        state.activeSources.delete(source);
        source.onended = null;

        try {
            source.disconnect();
        } catch {
            // Ignore disconnect races after teardown.
        }
    };
    source.start(playAt);
    state.nextPlayTime = playAt + buffer.duration;
}

/**
 * Play one AudioData frame through the Web Audio graph.
 * @param state - Web Audio sink state.
 * @param audioData - Decoded AudioData (owned by the caller).
 */
function playWebAudio(
    state: WebAudioSinkState,
    audioData: StreamAudioDataLike
): void {
    if (state.destroyed) {
        return;
    }

    if (state.ctx.state === 'suspended') {
        void resumeContext(state.ctx);
    }

    const channels = audioData.numberOfChannels;

    if (
        channels <= 0 ||
        audioData.numberOfFrames <= 0 ||
        audioData.sampleRate <= 0
    ) {
        state.dropped += 1;

        return;
    }

    configureChannels(state, channels);

    const playAt = reservePlayTime(state);

    if (playAt !== null) {
        scheduleAudioData(state, audioData, playAt);
    }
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

    const state: WebAudioSinkState = {
        activeSources: new Set<StreamAudioBufferSourceNodeLike>(),
        configuredChannels: 0,
        ctx: new scope.AudioContext({ latencyHint: 'interactive' }),
        destroyed: false,
        dropped: 0,
        nextPlayTime: 0,
        planarCopyOptions: []
    };

    return Object.freeze({
        destroy: (): void => {
            destroyWebAudioSink(state);
        },
        droppedCount: (): number => state.dropped,
        mode: 'webaudio',
        outputLatencyMs: (): number | null => readOutputLatencyMs(state.ctx),
        play: (audioData: StreamAudioDataLike): void => {
            playWebAudio(state, audioData);
        }
    });
}
