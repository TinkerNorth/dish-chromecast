import {
    describeError,
    expectDefined,
    toJsonValue,
    type JsonValue
} from '../domain/report';
import { isCanvas, isCanvas2d, isGlContext } from './guards';
import type { AudioContextLike, ProbeScope } from './types';

const USER_AGENT_HINTS = [
    'architecture',
    'bitness',
    'fullVersionList',
    'model',
    'platform',
    'platformVersion'
];

const UNMASKED_VENDOR_WEBGL = 0x9245;
const UNMASKED_RENDERER_WEBGL = 0x9246;

/**
 * Round a number to a fixed count of decimals.
 * @param value - Number to round.
 * @param decimals - Decimals to keep.
 * @returns The rounded number.
 */
export function roundTo(value: number, decimals: number): number {
    const scale = 10 ** decimals;

    return Math.round(value * scale) / scale;
}

/**
 * Wait for a number of milliseconds on the scope's timer.
 * @param scope - Browser scope.
 * @param ms - Milliseconds to wait.
 * @returns A promise that resolves after the wait.
 */
export function delay(scope: ProbeScope, ms: number): Promise<void> {
    return new Promise((resolve) => {
        scope.setTimeout(resolve, ms);
    });
}

/**
 * Collect what the device says about itself.
 * @param scope - Browser scope.
 * @returns User agent, secure-context state, CPU and memory facts.
 */
export async function collectIdentity(scope: ProbeScope): Promise<JsonValue> {
    const { navigator } = scope;
    const highEntropy =
        navigator.userAgentData === undefined
            ? null
            : toJsonValue(
                  await navigator.userAgentData.getHighEntropyValues(
                      USER_AGENT_HINTS
                  )
              );

    return {
        deviceMemory: navigator.deviceMemory ?? null,
        hardwareConcurrency: navigator.hardwareConcurrency,
        highEntropy,
        secureContext: scope.isSecureContext,
        userAgent: navigator.userAgent
    };
}

/**
 * Collect the screen and page geometry.
 * @param scope - Browser scope.
 * @returns Screen size, page size, pixel ratio and colour depth.
 */
export function collectScreen(scope: ProbeScope): JsonValue {
    return {
        colorDepth: scope.screen.colorDepth,
        devicePixelRatio: scope.devicePixelRatio,
        page: [scope.innerWidth, scope.innerHeight],
        screen: [scope.screen.width, scope.screen.height]
    };
}

/**
 * Summarise animation-frame timestamps.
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

    const sorted = [...gaps].sort((left, right) => left - right);
    const spanMs = gaps.reduce((total, gap) => total + gap, 0);
    const percentile = (fraction: number): number =>
        roundTo(
            expectDefined(
                sorted[
                    Math.min(
                        sorted.length - 1,
                        Math.floor(fraction * sorted.length)
                    )
                ],
                'frame gap'
            ),
            2
        );

    return {
        fps: spanMs > 0 ? roundTo((gaps.length * 1000) / spanMs, 1) : null,
        frames: stamps.length,
        gapMaxMs: percentile(1),
        gapP50Ms: percentile(0.5),
        gapP95Ms: percentile(0.95)
    };
}

/**
 * Measure how often the page gets an animation frame.
 * @param scope - Browser scope.
 * @param durationMs - How long to measure.
 * @returns The frame summary.
 */
export async function measureFrameRate(
    scope: ProbeScope,
    durationMs: number
): Promise<JsonValue> {
    const stamps = await new Promise<number[]>((resolve) => {
        const collected: number[] = [];
        let first: number | null = null;
        const tick = (time: number): void => {
            first ??= time;
            collected.push(time);

            if (time - first < durationMs) {
                scope.requestAnimationFrame(tick);

                return;
            }

            resolve(collected);
        };

        scope.requestAnimationFrame(tick);
    });

    return summarizeFrameStamps(stamps);
}

/**
 * Collect the WebGL renderer and the texture formats it offers.
 * @param scope - Browser scope.
 * @returns WebGL version, GPU names and limits, or available false.
 */
export function collectWebGl(scope: ProbeScope): JsonValue {
    const canvas = scope.document.createElement('canvas');

    if (!isCanvas(canvas)) {
        return { available: false };
    }

    const webgl2 = canvas.getContext('webgl2');
    const context = isGlContext(webgl2) ? webgl2 : canvas.getContext('webgl');

    if (!isGlContext(context)) {
        return { available: false };
    }

    const debug = context.getExtension('WEBGL_debug_renderer_info') !== null;

    return {
        available: true,
        maxTextureSize: toJsonValue(
            context.getParameter(context.MAX_TEXTURE_SIZE)
        ),
        renderer: toJsonValue(
            context.getParameter(
                debug ? UNMASKED_RENDERER_WEBGL : context.RENDERER
            )
        ),
        s3tc: context.getExtension('WEBGL_compressed_texture_s3tc') !== null,
        vendor: toJsonValue(
            context.getParameter(debug ? UNMASKED_VENDOR_WEBGL : context.VENDOR)
        ),
        version: toJsonValue(context.getParameter(context.VERSION)),
        webgl2: context === webgl2
    };
}

/**
 * Convert a latency in seconds to milliseconds.
 * @param seconds - Latency the audio context reported, if any.
 * @returns Milliseconds with one decimal, or null.
 */
function toMs(seconds: number | undefined): number | null {
    return seconds === undefined ? null : roundTo(seconds * 1000, 1);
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
 * resume promise that waits for a user gesture, so the wait is bounded.
 * @param scope - Browser scope, for its timer.
 * @param context - The audio context.
 * @param waitMs - Longest wait for the context to start.
 * @returns Null when it started, else why it did not.
 */
async function tryResume(
    scope: ProbeScope,
    context: AudioContextLike,
    waitMs: number
): Promise<string | null> {
    const gaveUp = new Promise<string>((resolve) => {
        scope.setTimeout(() => {
            resolve(`did not start within ${String(waitMs)} ms`);
        }, waitMs);
    });

    try {
        return await Promise.race([resumed(context), gaveUp]);
    } catch (error) {
        return describeError(error);
    }
}

/**
 * Collect the audio output path's latency and channel facts.
 * @param scope - Browser scope.
 * @param timing - How long to wait for the context to start, then to run before it is read.
 * @returns Context state, latencies, sample rate and channel count, or available false.
 */
export async function collectAudio(
    scope: ProbeScope,
    timing: AudioTiming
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
            timing.resumeWaitMs
        );

        await delay(scope, timing.settleMs);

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
        await context.close();
    }
}

/**
 * Tell whether a 2D canvas can draw without waiting for the compositor.
 * @param scope - Browser scope.
 * @returns True when a desynchronized context was granted.
 */
function lowLatencyCanvas(scope: ProbeScope): boolean {
    const canvas = scope.document.createElement('canvas');

    if (!isCanvas(canvas)) {
        return false;
    }

    const context = canvas.getContext('2d', { desynchronized: true });

    return (
        isCanvas2d(context) &&
        context.getContextAttributes().desynchronized === true
    );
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
