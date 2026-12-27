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
const WEBAUDIO_BATCH_SEC = 0.02;
const WEBAUDIO_FLUSH_CUSHION_SEC = 0.015;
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

/**
 * Copy all planes of an AudioData frame into a pooled AudioBuffer at offset.
 * @param audioData - Source decoded AudioData.
 * @param buffer - Target pooled AudioBuffer.
 * @param offset - Starting sample frame offset inside buffer.
 * @param copyOptions - Cached per-channel f32-planar copy options.
 */
function copyIntoBuffer(
    audioData: StreamAudioDataLike,
    buffer: StreamAudioBufferLike,
    offset: number,
    copyOptions: readonly StreamAudioDataCopyOptionsLike[]
): void {
    const { numberOfChannels, numberOfFrames } = audioData;

    for (let ch = 0; ch < numberOfChannels; ch += 1) {
        audioData.copyTo(
            buffer.getChannelData(ch).subarray(offset, offset + numberOfFrames),
            expectDefined(copyOptions[ch], 'copy')
        );
    }
}

/**
 * Create, wire and start one AudioBufferSourceNode with fractional
 * playbackRate, scheduling a partial-buffer duration when staged frames do not
 * fill the entire pooled AudioBuffer.
 * @param ctx - Owning AudioContext.
 * @param buffer - AudioBuffer containing PCM frames.
 * @param frames - Valid sample frames staged at the start of buffer.
 * @param when - Scheduled AudioContext start time in seconds.
 * @param rate - Fractional playbackRate multiplier.
 * @param onEnded - Shared source onended handler.
 * @returns Started AudioBufferSourceNode.
 */
function startBufferSource(
    ctx: StreamAudioContextLike,
    buffer: StreamAudioBufferLike,
    frames: number,
    when: number,
    rate: number,
    onEnded: (this: StreamAudioBufferSourceNodeLike) => void
): StreamAudioBufferSourceNodeLike {
    const source = ctx.createBufferSource();

    source.buffer = buffer;
    source.playbackRate.value = rate;
    source.connect(ctx.destination);
    source.onended = onEnded;

    if (frames < buffer.length) {
        source.start(when, 0, frames / (buffer.sampleRate * rate));
    } else {
        source.start(when);
    }

    return source;
}

/**
 * Check whether an AudioData frame fits into the currently staged buffer.
 * @param buffer - Active staged buffer.
 * @param stagedFrames - Frames already written into buffer.
 * @param audioData - Incoming decoded AudioData frame.
 * @returns True when channel count, sample rate and remaining capacity match.
 */
function fitsStagedBuffer(
    buffer: StreamAudioBufferLike,
    stagedFrames: number,
    audioData: StreamAudioDataLike
): boolean {
    return (
        buffer.numberOfChannels === audioData.numberOfChannels &&
        buffer.sampleRate === audioData.sampleRate &&
        stagedFrames + audioData.numberOfFrames <= buffer.length
    );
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
 * Create a bounded single-format AudioBuffer free-list so steady-state Web
 * Audio playback reuses buffers instead of allocating on every audio packet.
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
            const batchFrames = Math.max(
                frames,
                Math.round(sampleRate * WEBAUDIO_BATCH_SEC)
            );

            if (
                poolChannels !== channels ||
                poolFrames !== batchFrames ||
                poolRate !== sampleRate
            ) {
                free.length = 0;
                poolChannels = channels;
                poolFrames = batchFrames;
                poolRate = sampleRate;
            }

            return (
                free.pop() ??
                ctx.createBuffer(channels, batchFrames, sampleRate)
            );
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

interface AudioBatchScheduler {
    readonly clear: () => void;
    readonly enqueue: (audioData: StreamAudioDataLike, now: number) => void;
}

/**
 * Create the drift-controlled packet batcher that coalesces sub-20 ms packets
 * when playback cushion is healthy and smoothly servos playbackRate within
 * +/-0.5% to prevent clock-drift creep.
 * @param ctx - Owning AudioContext.
 * @param active - Live source set.
 * @param pool - Single-format AudioBuffer pool.
 * @param copyOptions - Cached f32-planar copy option table.
 * @param onEnded - Shared source onended handler.
 * @param onDrop - Callback recording a backpressure drop.
 * @returns AudioBatchScheduler.
 */
function createAudioBatchScheduler(
    ctx: StreamAudioContextLike,
    active: Set<StreamAudioBufferSourceNodeLike>,
    pool: AudioBufferPool,
    copyOptions: readonly StreamAudioDataCopyOptionsLike[],
    onEnded: (this: StreamAudioBufferSourceNodeLike) => void,
    onDrop: () => void
): AudioBatchScheduler {
    let driftIntegral = 0;
    let nextPlayTime = 0;
    let stagedBuffer: StreamAudioBufferLike | null = null;
    let stagedFrames = 0;

    const flush = (now: number, buffer: StreamAudioBufferLike): void => {
        const frames = stagedFrames;

        stagedBuffer = null;
        stagedFrames = 0;

        if (nextPlayTime < now + WEBAUDIO_MIN_LEAD_SEC) {
            nextPlayTime = now + WEBAUDIO_TARGET_LEAD_SEC;
            driftIntegral = 0;
        }

        const playDuration = frames / buffer.sampleRate;
        const error = nextPlayTime - now - WEBAUDIO_TARGET_LEAD_SEC;

        driftIntegral = clampSym(
            driftIntegral + error * playDuration,
            DRIFT_INTEGRAL_MAX
        );

        const rate =
            1 +
            clampSym(
                DRIFT_KP * error + DRIFT_KI * driftIntegral,
                DRIFT_MAX_ADJ
            );

        active.add(
            startBufferSource(ctx, buffer, frames, nextPlayTime, rate, onEnded)
        );
        nextPlayTime += playDuration / rate;
    };

    return {
        clear: (): void => {
            stagedBuffer = null;
            stagedFrames = 0;
        },
        enqueue: (audioData: StreamAudioDataLike, now: number): void => {
            if (
                stagedBuffer !== null &&
                !fitsStagedBuffer(stagedBuffer, stagedFrames, audioData)
            ) {
                flush(now, stagedBuffer);
            }

            if (stagedBuffer === null) {
                if (
                    active.size >= WEBAUDIO_MAX_ACTIVE_SOURCES ||
                    nextPlayTime > now + WEBAUDIO_MAX_LEAD_SEC
                ) {
                    onDrop();

                    if (active.size === 0) {
                        nextPlayTime = now + WEBAUDIO_TARGET_LEAD_SEC;
                        driftIntegral = 0;
                    }

                    return;
                }

                stagedBuffer = pool.acquire(
                    audioData.numberOfChannels,
                    audioData.numberOfFrames,
                    audioData.sampleRate
                );
                stagedFrames = 0;
            }

            copyIntoBuffer(audioData, stagedBuffer, stagedFrames, copyOptions);
            stagedFrames += audioData.numberOfFrames;

            if (
                stagedFrames >= stagedBuffer.length ||
                nextPlayTime - now <= WEBAUDIO_FLUSH_CUSHION_SEC
            ) {
                flush(now, stagedBuffer);
            }
        }
    };
}

/**
 * Create a Web Audio API AudioContext audio sink with smooth PI clock-drift
 * playbackRate resampling (+/-0.5%), sub-20 ms packet coalescing to reduce
 * AudioBufferSourceNode churn, pooled AudioBuffers and safe maxChannelCount
 * clamping.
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

    /**
     * Shared onended handler returning buffers to the free-list.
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

    const scheduler = createAudioBatchScheduler(
        ctx,
        active,
        pool,
        copyOptions,
        onSourceEnded,
        () => {
            dropped += 1;
        }
    );

    const play = (audioData: StreamAudioDataLike): void => {
        if (destroyed) {
            return;
        }

        if (ctx.state === 'suspended') {
            if (!resuming) {
                resuming = true;
                void resumeContext(ctx, () => {
                    resuming = false;
                });
            }

            dropped += 1;

            return;
        }

        if (
            audioData.numberOfChannels <= 0 ||
            audioData.numberOfFrames <= 0 ||
            audioData.sampleRate <= 0
        ) {
            dropped += 1;

            return;
        }

        if (audioData.numberOfChannels !== configuredChannels) {
            configuredChannels = audioData.numberOfChannels;
            syncDestinationChannels(ctx, copyOptions, configuredChannels);
        }

        scheduler.enqueue(audioData, ctx.currentTime);
    };

    return Object.freeze({
        destroy: (): void => {
            if (destroyed) {
                return;
            }

            destroyed = true;
            scheduler.clear();
            pool.clear();

            for (const source of active) {
                releaseSource(source);
            }

            active.clear();
            void closeContext(ctx);
        },
        droppedCount: (): number => dropped,
        mode: 'webaudio',
        outputLatencyMs: (): number | null => readOutputLatencyMs(ctx),
        play
    });
}
