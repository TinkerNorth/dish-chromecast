import { expectDefined } from '../domain/report';
import { roundOrNull } from '../domain/rollingStats';
import { isAudioContextCtor } from './guards';
import type {
    StreamAudioBufferLike,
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
const DRIFT_MAX_ADJ = 0.005;
const DRIFT_KP = 0.1;
const DRIFT_KI = 0.02;
const DRIFT_INTEGRAL_MAX = DRIFT_MAX_ADJ / DRIFT_KI;

/**
 * Clamp a number symmetrically into [-limit, limit].
 * @param value - Input value.
 * @param limit - Non-negative symmetric bound.
 * @returns Clamped value.
 */
function clampSym(value: number, limit: number): number {
    return Math.max(-limit, Math.min(limit, value));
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
 * Read the AudioContext output latency in milliseconds.
 * @param ctx - Web Audio context.
 * @returns Rounded latency in milliseconds, or null when unreported.
 */
function readOutputLatencyMs(ctx: StreamAudioContextLike): number | null {
    const latencySec = ctx.outputLatency;

    return typeof latencySec === 'number' && Number.isFinite(latencySec)
        ? roundOrNull(latencySec * 1000, 3)
        : null;
}

/**
 * Clamp the AudioContext destination channel count and grow cached f32-planar
 * copy options for the incoming channel count.
 * @param ctx - Web Audio context.
 * @param copyOptions - Mutable f32-planar copy option table.
 * @param channels - Incoming AudioData channel count.
 */
function syncDestinationChannels(
    ctx: StreamAudioContextLike,
    copyOptions: StreamAudioDataCopyOptionsLike[],
    channels: number
): void {
    while (copyOptions.length < channels) {
        copyOptions.push({
            format: 'f32-planar',
            planeIndex: copyOptions.length
        });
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

/**
 * Resume a suspended AudioContext once, signalling completion in finally.
 * @param ctx - Web Audio context.
 * @param onDone - Callback invoked once resume() settles.
 */
async function resumeContext(
    ctx: StreamAudioContextLike,
    onDone: () => void
): Promise<void> {
    try {
        await ctx.resume();
    } catch {
        // resume() rejects while autoplay is blocked or closing; play()
        // retries on the next frame while still suspended.
    } finally {
        onDone();
    }
}

interface AudioBufferPool {
    readonly acquire: (
        channels: number,
        frames: number,
        sampleRate: number
    ) => StreamAudioBufferLike;
    readonly clear: () => void;
    readonly release: (buffer: StreamAudioBufferLike | null) => void;
}

/**
 * Create a bounded exact-format AudioBuffer free-list so steady-state Web
 * Audio playback reuses exact-length buffers without allocating per packet or
 * introducing partial-buffer batching latency.
 * @param ctx - Owning AudioContext.
 * @returns Acquire, clear and release operations.
 */
function createBufferPool(ctx: StreamAudioContextLike): AudioBufferPool {
    const free: StreamAudioBufferLike[] = [];
    let poolChannels = 0;
    let poolFrames = 0;
    let poolRate = 0;

    return {
        acquire: (
            channels: number,
            frames: number,
            sampleRate: number
        ): StreamAudioBufferLike => {
            if (
                poolChannels !== channels ||
                poolFrames !== frames ||
                poolRate !== sampleRate
            ) {
                free.length = 0;
                poolChannels = channels;
                poolFrames = frames;
                poolRate = sampleRate;
            }

            return free.pop() ?? ctx.createBuffer(channels, frames, sampleRate);
        },
        clear: (): void => {
            free.length = 0;
        },
        release: (buffer: StreamAudioBufferLike | null): void => {
            if (
                buffer?.numberOfChannels === poolChannels &&
                buffer.length === poolFrames &&
                buffer.sampleRate === poolRate &&
                free.length < WEBAUDIO_MAX_ACTIVE_SOURCES
            ) {
                free.push(buffer);
            }
        }
    };
}

/**
 * Copy PCM frames into an exact-sized pooled buffer and schedule a
 * BufferSourceNode with fractional playbackRate.
 * @param ctx - Owning AudioContext.
 * @param audioData - Source decoded AudioData.
 * @param buffer - Exact-length pooled AudioBuffer.
 * @param copyOptions - Cached per-channel f32-planar copy options.
 * @param when - Scheduled AudioContext start time in seconds.
 * @param rate - Fractional playbackRate multiplier.
 * @returns Started AudioBufferSourceNode.
 */
function scheduleSource(
    ctx: StreamAudioContextLike,
    audioData: StreamAudioDataLike,
    buffer: StreamAudioBufferLike,
    copyOptions: readonly StreamAudioDataCopyOptionsLike[],
    when: number,
    rate: number
): StreamAudioBufferSourceNodeLike {
    for (let ch = 0; ch < audioData.numberOfChannels; ch += 1) {
        audioData.copyTo(
            buffer.getChannelData(ch),
            expectDefined(copyOptions[ch], 'copy')
        );
    }

    const source = ctx.createBufferSource();

    source.buffer = buffer;
    source.playbackRate.value = rate;
    source.connect(ctx.destination);
    source.start(when);

    return source;
}

/**
 * Create the PI clock-drift packet scheduler that enforces lead/source bounds,
 * copies PCM directly into exact-sized pooled buffers and servos playbackRate
 * within +/-0.5%.
 * @param ctx - Owning AudioContext.
 * @param active - Live source set.
 * @param pool - Exact-sized AudioBuffer pool.
 * @param copyOptions - Cached per-channel f32-planar copy options.
 * @param onEnded - Shared source onended handler.
 * @returns Returns false when backpressure dropped the packet.
 */
function createAudioScheduler(
    ctx: StreamAudioContextLike,
    active: Set<StreamAudioBufferSourceNodeLike>,
    pool: AudioBufferPool,
    copyOptions: readonly StreamAudioDataCopyOptionsLike[],
    onEnded: (this: StreamAudioBufferSourceNodeLike) => void
): (audioData: StreamAudioDataLike, now: number) => boolean {
    let driftIntegral = 0;
    let nextPlayTime = 0;

    return (audioData: StreamAudioDataLike, now: number): boolean => {
        if (
            active.size >= WEBAUDIO_MAX_ACTIVE_SOURCES ||
            nextPlayTime > now + WEBAUDIO_MAX_LEAD_SEC
        ) {
            if (active.size === 0) {
                nextPlayTime = now + WEBAUDIO_TARGET_LEAD_SEC;
                driftIntegral = 0;
            }

            return false;
        }

        if (nextPlayTime < now + WEBAUDIO_MIN_LEAD_SEC) {
            nextPlayTime = now + WEBAUDIO_TARGET_LEAD_SEC;
            driftIntegral = 0;
        }

        const { numberOfChannels, numberOfFrames, sampleRate } = audioData;
        const buffer = pool.acquire(
            numberOfChannels,
            numberOfFrames,
            sampleRate
        );
        const error = nextPlayTime - now - WEBAUDIO_TARGET_LEAD_SEC;

        driftIntegral = clampSym(
            driftIntegral + error * buffer.duration,
            DRIFT_INTEGRAL_MAX
        );

        const rate =
            1 +
            clampSym(
                DRIFT_KP * error + DRIFT_KI * driftIntegral,
                DRIFT_MAX_ADJ
            );
        const source = scheduleSource(
            ctx,
            audioData,
            buffer,
            copyOptions,
            nextPlayTime,
            rate
        );

        source.onended = onEnded;
        active.add(source);
        nextPlayTime += buffer.duration / rate;

        return true;
    };
}

/**
 * Create a Web Audio API AudioContext audio sink with exact-sized pooled
 * AudioBuffers (zero batching delay, zero per-channel subarray allocation),
 * smooth PI clock-drift playbackRate resampling (+/-0.5%) and safe
 * maxChannelCount clamping.
 * @param scope - Injected browser scope.
 * @returns Frozen StreamAudioSink backed by AudioContext.
 */
export function createWebAudioSink(scope: StreamScope): StreamAudioSink {
    if (!isAudioContextCtor(scope.AudioContext)) {
        throw new Error('AudioContext unavailable');
    }

    const ctx = new scope.AudioContext({ latencyHint: 'interactive' });
    const active = new Set<StreamAudioBufferSourceNodeLike>();
    const copyOptions: StreamAudioDataCopyOptionsLike[] = [];
    const pool = createBufferPool(ctx);
    let configuredChannels = 0;
    let destroyed = false;
    let dropped = 0;
    let resuming = false;
    const clearResuming = (): void => {
        resuming = false;
    };

    /**
     * Shared onended handler returning exact-sized buffers to the free-list.
     */
    function onSourceEnded(this: StreamAudioBufferSourceNodeLike): void {
        active.delete(this);
        this.onended = null;
        pool.release(this.buffer);

        try {
            this.disconnect();
        } catch {
            // Ignore disconnect races after teardown.
        }
    }

    const schedule = createAudioScheduler(
        ctx,
        active,
        pool,
        copyOptions,
        onSourceEnded
    );

    const play = (audioData: StreamAudioDataLike): void => {
        if (destroyed) {
            return;
        }

        if (ctx.state === 'suspended') {
            if (!resuming) {
                resuming = true;
                void resumeContext(ctx, clearResuming);
            }

            dropped += 1;

            return;
        }

        const { numberOfChannels, numberOfFrames, sampleRate } = audioData;

        if (numberOfChannels <= 0 || numberOfFrames <= 0 || sampleRate <= 0) {
            dropped += 1;

            return;
        }

        if (numberOfChannels !== configuredChannels) {
            configuredChannels = numberOfChannels;
            syncDestinationChannels(ctx, copyOptions, configuredChannels);
        }

        if (!schedule(audioData, ctx.currentTime)) {
            dropped += 1;
        }
    };

    return Object.freeze({
        destroy: (): void => {
            if (destroyed) {
                return;
            }

            destroyed = true;
            pool.clear();
            active.forEach(releaseSource);
            active.clear();
            void closeContext(ctx);
        },
        droppedCount: (): number => dropped,
        mode: 'webaudio',
        outputLatencyMs: (): number | null => readOutputLatencyMs(ctx),
        play
    });
}
