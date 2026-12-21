import {
    describeError,
    expectDefined,
    toJsonValue,
    type JsonValue
} from '../domain/report';
import {
    hasMethod,
    isCanvas,
    isCanvas2d,
    isGlContext,
    type GlContextLike
} from './guards';
import type { AudioContextLike, ProbeCancelSignal, ProbeScope } from './types';

const USER_AGENT_HINTS = Object.freeze([
    'architecture',
    'bitness',
    'fullVersionList',
    'model',
    'platform',
    'platformVersion'
] as const);

const UNMASKED_VENDOR_WEBGL = 0x9245;
const UNMASKED_RENDERER_WEBGL = 0x9246;
const WEBGL_CONTEXT_OPTIONS = Object.freeze({
    antialias: false,
    depth: false,
    stencil: false
});

interface LoseContextExtension {
    readonly loseContext: () => void;
}

/**
 * Narrow a WebGL extension object to WEBGL_lose_context.
 * @param value - Value returned by getExtension.
 * @returns True when it has a callable loseContext method.
 */
function isLoseContextExtension(value: unknown): value is LoseContextExtension {
    return hasMethod(value, 'loseContext');
}

/**
 * Round a number to a fixed count of decimals, normalising negative zero to 0.
 * @param value - Number to round.
 * @param decimals - Decimals to keep.
 * @returns The rounded number.
 */
export function roundTo(value: number, decimals: number): number {
    const scale = 10 ** decimals;
    const rounded = Math.round(value * scale) / scale;

    return rounded === 0 ? 0 : rounded;
}

/**
 * Wait for a number of milliseconds on the scope's timer, clearing the timer
 * and resolving immediately when cancelled.
 * @param scope - Browser scope.
 * @param ms - Milliseconds to wait.
 * @param signal - Optional cancellation signal.
 * @returns A promise that settles after the wait or on cancellation.
 */
async function delay(
    scope: ProbeScope,
    ms: number,
    signal?: ProbeCancelSignal
): Promise<void> {
    if (signal?.isCancelled() === true) {
        return Promise.resolve();
    }

    return new Promise((resolve) => {
        let settled = false;
        const isSettled = (): boolean => settled;
        let unsubscribe: (() => void) | null = null;
        const timerId = scope.setTimeout(() => {
            settled = true;
            unsubscribe?.();
            resolve();
        }, ms);

        if (!isSettled() && signal !== undefined) {
            unsubscribe = signal.onCancel(() => {
                settled = true;
                scope.clearTimeout(timerId);
                resolve();
            });
        }
    });
}

/**
 * Collect what the device says about itself. A rejecting high-entropy hint
 * request is recorded in highEntropyError instead of failing the section.
 * @param scope - Browser scope.
 * @returns User agent, secure-context state, CPU, memory and high-entropy facts.
 */
export async function collectIdentity(scope: ProbeScope): Promise<JsonValue> {
    const { navigator } = scope;
    const userAgentData = navigator.userAgentData;
    const identity: Record<string, JsonValue> = {
        deviceMemory: navigator.deviceMemory ?? null,
        hardwareConcurrency: navigator.hardwareConcurrency,
        highEntropy: null,
        secureContext: scope.isSecureContext,
        userAgent: navigator.userAgent
    };

    if (
        userAgentData !== undefined &&
        typeof userAgentData.getHighEntropyValues === 'function'
    ) {
        try {
            identity['highEntropy'] = toJsonValue(
                await userAgentData.getHighEntropyValues([...USER_AGENT_HINTS])
            );
        } catch (error) {
            identity['highEntropyError'] = describeError(error);
        }
    }

    return identity;
}

/**
 * Collect the screen geometry, page geometry and display gamut/HDR media
 * query answers where matchMedia is available.
 * @param scope - Browser scope.
 * @returns Screen size, page size, pixel ratio, colour depth and display capabilities.
 */
export function collectScreen(scope: ProbeScope): JsonValue {
    const display: JsonValue =
        scope.matchMedia === undefined
            ? null
            : {
                  hdr: scope.matchMedia('(dynamic-range: high)').matches,
                  p3: scope.matchMedia('(color-gamut: p3)').matches,
                  rec2020: scope.matchMedia('(color-gamut: rec2020)').matches,
                  videoHdr: scope.matchMedia('(video-dynamic-range: high)')
                      .matches
              };

    return {
        colorDepth: scope.screen.colorDepth,
        devicePixelRatio: scope.devicePixelRatio,
        display,
        page: [scope.innerWidth, scope.innerHeight],
        screen: [scope.screen.width, scope.screen.height]
    };
}

/**
 * Summarise animation-frame timestamps using the total elapsed span, true
 * median for gapP50Ms and nearest-rank 95th percentile for gapP95Ms.
 * @param stamps - requestAnimationFrame times in milliseconds, in order.
 * @returns Frame rate and the median, 95th percentile and largest frame gaps.
 */
export function summarizeFrameStamps(stamps: readonly number[]): JsonValue {
    const gaps: number[] = [];
    let previous: number | null = null;

    for (const stamp of stamps) {
        if (previous !== null) {
            gaps.push(stamp - previous);
        }

        previous = stamp;
    }

    if (gaps.length === 0) {
        return { frames: stamps.length };
    }

    gaps.sort((left, right) => left - right);

    const first = expectDefined(stamps[0], 'first frame stamp');
    const last = expectDefined(stamps[stamps.length - 1], 'last frame stamp');
    const spanMs = last - first;
    const middle = Math.floor(gaps.length / 2);
    const upperMedian = expectDefined(gaps[middle], 'median frame gap');
    const median =
        gaps.length % 2 === 1
            ? upperMedian
            : (expectDefined(gaps[middle - 1], 'lower median frame gap') +
                  upperMedian) /
              2;
    const p95Index = Math.max(0, Math.ceil(0.95 * gaps.length) - 1);

    return {
        fps: spanMs > 0 ? roundTo((gaps.length * 1000) / spanMs, 1) : null,
        frames: stamps.length,
        gapMaxMs: roundTo(
            expectDefined(gaps[gaps.length - 1], 'maximum frame gap'),
            2
        ),
        gapP50Ms: roundTo(median, 2),
        gapP95Ms: roundTo(expectDefined(gaps[p95Index], 'p95 frame gap'), 2)
    };
}

/**
 * Measure how often the page gets an animation frame, cancelling the scheduled
 * animation frame immediately if cancelled.
 * @param scope - Browser scope.
 * @param durationMs - How long to measure.
 * @param signal - Optional cancellation signal.
 * @returns The frame summary.
 */
export async function measureFrameRate(
    scope: ProbeScope,
    durationMs: number,
    signal?: ProbeCancelSignal
): Promise<JsonValue> {
    if (signal?.isCancelled() === true) {
        return summarizeFrameStamps([]);
    }

    const stamps = await new Promise<number[]>((resolve) => {
        const collected: number[] = [];
        let first: number | null = null;
        let rafId = 0;
        let settled = false;
        const isSettled = (): boolean => settled;
        let unsubscribe: (() => void) | null = null;
        const tick = (time: number): void => {
            first ??= time;
            collected.push(time);

            if (time - first < durationMs) {
                rafId = scope.requestAnimationFrame(tick);

                return;
            }

            settled = true;
            unsubscribe?.();
            resolve(collected);
        };

        rafId = scope.requestAnimationFrame(tick);

        if (!isSettled() && signal !== undefined) {
            unsubscribe = signal.onCancel(() => {
                settled = true;
                scope.cancelAnimationFrame(rafId);
                resolve(collected);
            });
        }
    });

    return summarizeFrameStamps(stamps);
}

/**
 * Release a temporary WebGL context so repeated probe runs do not exhaust the
 * browser's active context limit.
 * @param context - Active WebGL context.
 */
function releaseGlContext(context: GlContextLike): void {
    const extension = context.getExtension('WEBGL_lose_context');

    if (isLoseContextExtension(extension)) {
        extension.loseContext();
    }
}

/**
 * Collect the WebGL renderer and the compressed texture formats it offers,
 * sizing the temporary canvas to 1x1 and explicitly releasing both the context
 * and the backing store afterwards.
 * @param scope - Browser scope.
 * @returns WebGL version, GPU names, limits and compressed texture flags, or available false.
 */
export function collectWebGl(scope: ProbeScope): JsonValue {
    const canvas = scope.document.createElement('canvas');

    if (!isCanvas(canvas)) {
        return { available: false };
    }

    canvas.width = 1;
    canvas.height = 1;

    let context: GlContextLike | null = null;

    try {
        const webgl2 = canvas.getContext('webgl2', WEBGL_CONTEXT_OPTIONS);
        const candidate = isGlContext(webgl2)
            ? webgl2
            : canvas.getContext('webgl', WEBGL_CONTEXT_OPTIONS);

        if (!isGlContext(candidate)) {
            return { available: false };
        }

        context = candidate;

        const debug =
            context.getExtension('WEBGL_debug_renderer_info') !== null;

        return {
            astc:
                context.getExtension('WEBGL_compressed_texture_astc') !== null,
            available: true,
            maxTextureSize: toJsonValue(
                context.getParameter(context.MAX_TEXTURE_SIZE)
            ),
            renderer: toJsonValue(
                context.getParameter(
                    debug ? UNMASKED_RENDERER_WEBGL : context.RENDERER
                )
            ),
            s3tc:
                context.getExtension('WEBGL_compressed_texture_s3tc') !== null,
            vendor: toJsonValue(
                context.getParameter(
                    debug ? UNMASKED_VENDOR_WEBGL : context.VENDOR
                )
            ),
            version: toJsonValue(context.getParameter(context.VERSION)),
            webgl2: context === webgl2
        };
    } finally {
        if (context !== null) {
            releaseGlContext(context);
        }

        canvas.width = 0;
        canvas.height = 0;
    }
}

/**
 * Convert a finite latency in seconds to milliseconds.
 * @param seconds - Latency the audio context reported, if any.
 * @returns Milliseconds with one decimal, or null when missing or non-finite.
 */
function toMs(seconds: number | undefined): number | null {
    return typeof seconds === 'number' && Number.isFinite(seconds)
        ? roundTo(seconds * 1000, 1)
        : null;
}

export interface AudioTiming {
    readonly resumeWaitMs: number;
    readonly settleMs: number;
}

/**
 * Start an audio context and say so.
 * @param context - The audio context.
 * @returns Null once it started.
 */
async function resumed(context: AudioContextLike): Promise<null> {
    await context.resume();

    return null;
}

/**
 * Try to start an audio context. A page without autoplay permission gets a
 * resume promise that waits for a user gesture, so the wait is bounded and
 * cleans up its timer in finally.
 * @param scope - Browser scope, for its timer.
 * @param context - The audio context.
 * @param waitMs - Longest wait for the context to start.
 * @param signal - Optional cancellation signal.
 * @returns Null when it started, else why it did not.
 */
async function tryResume(
    scope: ProbeScope,
    context: AudioContextLike,
    waitMs: number,
    signal?: ProbeCancelSignal
): Promise<string | null> {
    if (signal?.isCancelled() === true) {
        return 'cancelled';
    }

    let timerId = 0;
    const unsubscribers: (() => void)[] = [];
    const gaveUp = new Promise<string>((resolve) => {
        timerId = scope.setTimeout(() => {
            resolve(`did not start within ${String(waitMs)} ms`);
        }, waitMs);

        if (signal !== undefined) {
            unsubscribers.push(
                signal.onCancel(() => {
                    resolve('cancelled');
                })
            );
        }
    });

    try {
        return await Promise.race([resumed(context), gaveUp]);
    } catch (error) {
        return describeError(error);
    } finally {
        for (const unsubscribe of unsubscribers) {
            unsubscribe();
        }

        scope.clearTimeout(timerId);
    }
}

/**
 * Close an audio context with a bounded timeout so a rejecting or hanging
 * close never discards valid collected audio facts.
 * @param scope - Browser scope, for its timer.
 * @param context - The audio context to close.
 * @param waitMs - Longest wait for close to finish.
 * @returns A promise that settles once close completes, fails or times out.
 */
async function safeClose(
    scope: ProbeScope,
    context: AudioContextLike,
    waitMs: number
): Promise<void> {
    let timerId = 0;
    const gaveUp = new Promise<void>((resolve) => {
        timerId = scope.setTimeout(resolve, waitMs);
    });

    try {
        await Promise.race([context.close(), gaveUp]);
    } catch {
        return;
    } finally {
        scope.clearTimeout(timerId);
    }
}

/**
 * Collect the audio output path's latency and channel facts. Skips the settle
 * delay when the context failed to resume and closes the context safely.
 * @param scope - Browser scope.
 * @param timing - How long to wait for the context to start, then to run before it is read.
 * @param signal - Optional cancellation signal.
 * @returns Context state, latencies, sample rate and channel count, or available false.
 */
export async function collectAudio(
    scope: ProbeScope,
    timing: AudioTiming,
    signal?: ProbeCancelSignal
): Promise<JsonValue> {
    const Context = scope.AudioContext;

    if (Context === undefined) {
        return { available: false };
    }

    const context = new Context({ latencyHint: 'interactive' });

    try {
        const resumeError = await tryResume(
            scope,
            context,
            timing.resumeWaitMs,
            signal
        );

        if (resumeError === null) {
            await delay(scope, timing.settleMs, signal);
        }

        return {
            audioWorklet: context.audioWorklet !== undefined,
            available: true,
            baseLatencyMs: toMs(context.baseLatency),
            maxChannelCount: context.destination.maxChannelCount,
            outputLatencyMs: toMs(context.outputLatency),
            resumeError,
            sampleRate: context.sampleRate,
            state: context.state
        };
    } finally {
        await safeClose(scope, context, timing.resumeWaitMs);
    }
}

/**
 * Tell whether a 2D canvas can draw without waiting for the compositor,
 * sizing the temporary canvas to 1x1, zeroing it in finally and returning
 * false if canvas creation or context inspection throws.
 * @param scope - Browser scope.
 * @returns True when a desynchronized context was granted.
 */
function lowLatencyCanvas(scope: ProbeScope): boolean {
    try {
        const canvas = scope.document.createElement('canvas');

        if (!isCanvas(canvas)) {
            return false;
        }

        canvas.width = 1;
        canvas.height = 1;

        try {
            const context = canvas.getContext('2d', { desynchronized: true });

            return (
                isCanvas2d(context) &&
                context.getContextAttributes()?.desynchronized === true
            );
        } finally {
            canvas.width = 0;
            canvas.height = 0;
        }
    } catch {
        return false;
    }
}

/**
 * Collect the presence of the APIs a low-latency player could build on.
 * @param scope - Browser scope.
 * @returns One flag per API.
 */
export function collectApis(scope: ProbeScope): JsonValue {
    return {
        compressionStream: scope.CompressionStream !== undefined,
        crossOriginIsolated: scope.crossOriginIsolated === true,
        lowLatencyCanvas: lowLatencyCanvas(scope),
        mediaStreamTrackGenerator:
            scope.MediaStreamTrackGenerator !== undefined,
        offscreenCanvas: scope.OffscreenCanvas !== undefined,
        videoFrame: scope.VideoFrame !== undefined,
        webGpu: scope.navigator.gpu !== undefined,
        webTransport: scope.WebTransport !== undefined
    };
}
