import { describe, expect, test } from 'vitest';
import {
    createFakeAudioContext,
    createFakeCanvas,
    createFakeGl,
    createFakeScope
} from '../../test/fakeScope';
import {
    collectApis,
    collectAudio,
    collectIdentity,
    collectScreen,
    collectWebGl,
    measureFrameRate,
    roundTo,
    summarizeFrameStamps
} from '../platform';

/**
 * Build a scope whose document hands out one given canvas.
 * @param canvas - The element createElement returns.
 * @returns The scope.
 */
function scopeWithCanvas(canvas: unknown): ReturnType<typeof createFakeScope> {
    return createFakeScope({ document: { createElement: () => canvas } });
}

describe('roundTo', () => {
    test('rounds to the given decimals', () => {
        expect(roundTo(1.23456, 2)).toBe(1.23);
        expect(roundTo(1.25, 1)).toBe(1.3);
    });
});

describe('collectIdentity', () => {
    test('reports the user agent, high-entropy hints and hardware', async () => {
        await expect(collectIdentity(createFakeScope())).resolves.toEqual({
            deviceMemory: 2,
            hardwareConcurrency: 4,
            highEntropy: { asked: 6, model: 'Fake TV' },
            secureContext: true,
            userAgent: 'Mozilla/5.0 (Fuchsia) CrKey/1.56.500000'
        });
    });

    test('reports null for what an older device does not say', async () => {
        const scope = createFakeScope({
            isSecureContext: false,
            navigator: { hardwareConcurrency: 4, userAgent: 'CrKey/1.56' }
        });

        await expect(collectIdentity(scope)).resolves.toEqual({
            deviceMemory: null,
            hardwareConcurrency: 4,
            highEntropy: null,
            secureContext: false,
            userAgent: 'CrKey/1.56'
        });
    });
});

describe('collectScreen', () => {
    test('reports screen and page geometry', () => {
        expect(collectScreen(createFakeScope())).toEqual({
            colorDepth: 24,
            devicePixelRatio: 2,
            page: [960, 540],
            screen: [1920, 1080]
        });
    });
});

describe('summarizeFrameStamps', () => {
    test('counts frames when there is no gap to measure', () => {
        expect(summarizeFrameStamps([])).toEqual({ frames: 0 });
        expect(summarizeFrameStamps([5])).toEqual({ frames: 1 });
    });

    test('has no frame rate when no time passed', () => {
        expect(summarizeFrameStamps([5, 5])).toEqual({
            fps: null,
            frames: 2,
            gapMaxMs: 0,
            gapP50Ms: 0,
            gapP95Ms: 0
        });
    });

    test('reports the rate and the gap spread', () => {
        expect(summarizeFrameStamps([0, 16, 32, 48, 98])).toEqual({
            fps: 40.8,
            frames: 5,
            gapMaxMs: 50,
            gapP50Ms: 16,
            gapP95Ms: 50
        });
    });
});

describe('measureFrameRate', () => {
    test('collects animation frames for the given time', async () => {
        await expect(measureFrameRate(createFakeScope(), 64)).resolves.toEqual({
            fps: 62.5,
            frames: 5,
            gapMaxMs: 16,
            gapP50Ms: 16,
            gapP95Ms: 16
        });
    });
});

describe('collectWebGl', () => {
    test('reports a WebGL 2 context with the unmasked GPU names', () => {
        expect(collectWebGl(createFakeScope())).toEqual({
            available: true,
            maxTextureSize: 8192,
            renderer: 'Mali-G31',
            s3tc: false,
            vendor: 'ARM',
            version: 'WebGL 2.0',
            webgl2: true
        });
    });

    test('falls back to WebGL 1 and the masked names', () => {
        const canvas = createFakeCanvas({
            webgl: createFakeGl({ debug: false, s3tc: true })
        });

        expect(collectWebGl(scopeWithCanvas(canvas))).toEqual({
            available: true,
            maxTextureSize: 8192,
            renderer: 'WebKit WebGL',
            s3tc: true,
            vendor: 'WebKit',
            version: 'WebGL 2.0',
            webgl2: false
        });
    });

    test('reports no WebGL without a context or without a canvas', () => {
        expect(collectWebGl(scopeWithCanvas(createFakeCanvas({})))).toEqual({
            available: false
        });
        expect(collectWebGl(scopeWithCanvas({}))).toEqual({ available: false });
    });
});

const TIMING = { resumeWaitMs: 50, settleMs: 0 } as const;

describe('collectAudio', () => {
    test('reports the running context and closes it', async () => {
        const audio = createFakeAudioContext({
            audioWorklet: {},
            baseLatency: 0.0854,
            outputLatency: 0.305
        });

        await expect(
            collectAudio(
                createFakeScope({ AudioContext: audio.Context }),
                TIMING
            )
        ).resolves.toEqual({
            audioWorklet: true,
            available: true,
            baseLatencyMs: 85.4,
            maxChannelCount: 6,
            outputLatencyMs: 305,
            resumeError: null,
            sampleRate: 48_000,
            state: 'running'
        });
        expect(audio.made).toEqual([
            { closed: true, latencyHint: 'interactive' }
        ]);
    });

    test('reports why the context did not start and what it lacks', async () => {
        const audio = createFakeAudioContext({
            resumeError: new Error('needs a gesture')
        });

        await expect(
            collectAudio(
                createFakeScope({ AudioContext: audio.Context }),
                TIMING
            )
        ).resolves.toEqual({
            audioWorklet: false,
            available: true,
            baseLatencyMs: null,
            maxChannelCount: 6,
            outputLatencyMs: null,
            resumeError: 'needs a gesture',
            sampleRate: 48_000,
            state: 'suspended'
        });
        expect(audio.made[0]?.closed).toBe(true);
    });

    test('stops waiting for a context that waits for a gesture', async () => {
        const audio = createFakeAudioContext({ resumeHangs: true });

        await expect(
            collectAudio(createFakeScope({ AudioContext: audio.Context }), {
                resumeWaitMs: 5,
                settleMs: 0
            })
        ).resolves.toMatchObject({
            resumeError: 'did not start within 5 ms',
            state: 'suspended'
        });
        expect(audio.made[0]?.closed).toBe(true);
    });

    test('reports no audio without AudioContext', async () => {
        await expect(
            collectAudio(createFakeScope({ AudioContext: undefined }), TIMING)
        ).resolves.toEqual({ available: false });
    });
});

describe('collectApis', () => {
    test('flags every API a capable device has', () => {
        const scope = createFakeScope({
            crossOriginIsolated: true,
            MediaStreamTrackGenerator: {},
            navigator: { gpu: {}, hardwareConcurrency: 4, userAgent: 'x' },
            OffscreenCanvas: {},
            VideoFrame: {},
            WebTransport: {}
        });

        expect(collectApis(scope)).toEqual({
            compressionStream: true,
            crossOriginIsolated: true,
            lowLatencyCanvas: true,
            mediaStreamTrackGenerator: true,
            offscreenCanvas: true,
            videoFrame: true,
            webGpu: true,
            webTransport: true
        });
    });

    test('flags what an older device lacks', () => {
        const scope = createFakeScope({
            CompressionStream: undefined,
            document: { createElement: () => ({}) }
        });

        expect(collectApis(scope)).toEqual({
            compressionStream: false,
            crossOriginIsolated: false,
            lowLatencyCanvas: false,
            mediaStreamTrackGenerator: false,
            offscreenCanvas: false,
            videoFrame: false,
            webGpu: false,
            webTransport: false
        });
    });

    test('needs a granted desynchronized 2D context for low-latency drawing', () => {
        const synchronized = createFakeCanvas({
            context2d: { getContextAttributes: () => ({}) }
        });

        expect(collectApis(scopeWithCanvas(synchronized))).toMatchObject({
            lowLatencyCanvas: false
        });
        expect(
            collectApis(scopeWithCanvas(createFakeCanvas({})))
        ).toMatchObject({ lowLatencyCanvas: false });
    });
});
