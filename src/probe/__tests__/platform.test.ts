import { describe, expect, test } from 'vitest';
import {
    createFakeAudioContext,
    createFakeCanvas,
    createFakeGl,
    createFakeScope,
    type FakeScope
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
import { createProbeCancelController } from '../runProbe';
import type { ProbeScope } from '../types';

/**
 * Build a scope whose document hands out one given canvas.
 * @param canvas - The element createElement returns.
 * @returns The scope.
 */
function scopeWithCanvas(canvas: unknown): FakeScope {
    return createFakeScope({ document: { createElement: () => canvas } });
}

describe('roundTo', () => {
    test('rounds to the given decimals and normalises -0 to 0', () => {
        expect(roundTo(1.23456, 2)).toBe(1.23);
        expect(roundTo(1.25, 1)).toBe(1.3);
        expect(Object.is(roundTo(-0.0001, 2), 0)).toBe(true);
        expect(Object.is(roundTo(-0, 1), 0)).toBe(true);
    });
});

describe('collectIdentity', () => {
    test('requests the exact 6 high-entropy hints and reports hardware facts', async () => {
        let receivedHints: string[] = [];
        const scope = createFakeScope({
            navigator: {
                deviceMemory: 2,
                hardwareConcurrency: 4,
                userAgent: 'Mozilla/5.0 (Fuchsia) CrKey/1.56.500000',
                userAgentData: {
                    getHighEntropyValues: async (hints: string[]) => {
                        receivedHints = hints;

                        return Promise.resolve({
                            model: 'Fake TV',
                            platform: 'Fuchsia'
                        });
                    }
                }
            }
        });

        await expect(collectIdentity(scope)).resolves.toEqual({
            deviceMemory: 2,
            hardwareConcurrency: 4,
            highEntropy: { model: 'Fake TV', platform: 'Fuchsia' },
            secureContext: true,
            userAgent: 'Mozilla/5.0 (Fuchsia) CrKey/1.56.500000'
        });
        expect(receivedHints).toEqual([
            'architecture',
            'bitness',
            'fullVersionList',
            'model',
            'platform',
            'platformVersion'
        ]);
    });

    test('records highEntropyError and preserves userAgent when getHighEntropyValues rejects', async () => {
        const scope = createFakeScope({
            navigator: {
                deviceMemory: 4,
                hardwareConcurrency: 8,
                userAgent: 'CrKey/1.60',
                userAgentData: {
                    getHighEntropyValues: async () =>
                        Promise.reject(new Error('permission denied'))
                }
            }
        });

        await expect(collectIdentity(scope)).resolves.toEqual({
            deviceMemory: 4,
            hardwareConcurrency: 8,
            highEntropy: null,
            highEntropyError: 'permission denied',
            secureContext: true,
            userAgent: 'CrKey/1.60'
        });
    });

    test('reports null when userAgentData or getHighEntropyValues is absent', async () => {
        const withoutUaData = createFakeScope({
            isSecureContext: false,
            navigator: { hardwareConcurrency: 4, userAgent: 'CrKey/1.56' }
        });

        await expect(collectIdentity(withoutUaData)).resolves.toEqual({
            deviceMemory: null,
            hardwareConcurrency: 4,
            highEntropy: null,
            secureContext: false,
            userAgent: 'CrKey/1.56'
        });

        const withoutMethod = createFakeScope({
            navigator: {
                hardwareConcurrency: 2,
                userAgent: 'CrKey/1.57',
                userAgentData: {}
            }
        });

        await expect(collectIdentity(withoutMethod)).resolves.toEqual({
            deviceMemory: null,
            hardwareConcurrency: 2,
            highEntropy: null,
            secureContext: true,
            userAgent: 'CrKey/1.57'
        });
    });
});

describe('collectScreen', () => {
    test('reports screen geometry and matchMedia display capabilities', () => {
        const queries: string[] = [];
        const scope = createFakeScope({
            matchMedia: (query: string) => {
                queries.push(query);

                return {
                    matches:
                        query === '(dynamic-range: high)' ||
                        query === '(color-gamut: p3)' ||
                        query === '(video-dynamic-range: high)'
                };
            }
        });

        expect(collectScreen(scope)).toEqual({
            colorDepth: 24,
            devicePixelRatio: 2,
            display: {
                hdr: true,
                hdr10: false,
                p3: true,
                rec2020: false,
                videoHdr: true
            },
            page: [960, 540],
            screen: [1920, 1080]
        });
        expect(queries).toEqual([
            '(dynamic-range: high)',
            '(color-gamut: p3)',
            '(color-gamut: rec2020)',
            '(video-dynamic-range: high)'
        ]);
    });

    test('reports display null when matchMedia is absent', () => {
        expect(
            collectScreen(createFakeScope({ matchMedia: undefined }))
        ).toEqual({
            colorDepth: 24,
            devicePixelRatio: 2,
            display: null,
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

    test('reports null fps for zero or negative span and normalises -0', () => {
        expect(summarizeFrameStamps([5, 5])).toEqual({
            fps: null,
            frames: 2,
            gapMaxMs: 0,
            gapP50Ms: 0,
            gapP95Ms: 0
        });
        expect(summarizeFrameStamps([10, 5])).toEqual({
            fps: null,
            frames: 2,
            gapMaxMs: -5,
            gapP50Ms: -5,
            gapP95Ms: -5
        });

        const zeroGap = summarizeFrameStamps([0, -0]);

        expect(zeroGap).toEqual({
            fps: null,
            frames: 2,
            gapMaxMs: 0,
            gapP50Ms: 0,
            gapP95Ms: 0
        });

        if (typeof zeroGap === 'object' && zeroGap !== null) {
            expect(Object.is(Reflect.get(zeroGap, 'gapMaxMs'), 0)).toBe(true);
            expect(Object.is(Reflect.get(zeroGap, 'gapP50Ms'), 0)).toBe(true);
            expect(Object.is(Reflect.get(zeroGap, 'gapP95Ms'), 0)).toBe(true);
        }
    });

    test('computes true median for even gap counts', () => {
        expect(summarizeFrameStamps([0, 10, 60])).toEqual({
            fps: 33.3,
            frames: 3,
            gapMaxMs: 50,
            gapP50Ms: 30,
            gapP95Ms: 50
        });
    });

    test('sorts unsorted gaps numerically so p50, p95 and max are distinct and accurate', () => {
        const unsortedGaps = [
            100, 16, 17, 15, 16, 40, 16, 18, 16, 15, 16, 17, 16, 15, 16, 17, 16,
            15, 16, 17, 16
        ];
        const stamps: number[] = [0];
        let cursor = 0;

        for (const gap of unsortedGaps) {
            cursor += gap;
            stamps.push(cursor);
        }

        expect(summarizeFrameStamps(Object.freeze(stamps))).toEqual({
            fps: 47.1,
            frames: 22,
            gapMaxMs: 100,
            gapP50Ms: 16,
            gapP95Ms: 40
        });
    });
});

describe('measureFrameRate', () => {
    test('collects animation frames with and without a signal and leaks no rAFs', async () => {
        const scope = createFakeScope();

        await expect(measureFrameRate(scope, 64)).resolves.toEqual({
            fps: 62.5,
            frames: 5,
            gapMaxMs: 16,
            gapP50Ms: 16,
            gapP95Ms: 16
        });
        expect(scope.activeRafCount()).toBe(0);

        const controller = createProbeCancelController();
        const signaledScope = createFakeScope();

        await expect(
            measureFrameRate(signaledScope, 32, controller.signal)
        ).resolves.toEqual({
            fps: 62.5,
            frames: 3,
            gapMaxMs: 16,
            gapP50Ms: 16,
            gapP95Ms: 16
        });
        expect(signaledScope.activeRafCount()).toBe(0);
    });

    test('returns immediately when pre-cancelled and calls cancelAnimationFrame on mid-flight cancel', async () => {
        const preCancelled = createProbeCancelController();

        preCancelled.cancel();

        const preScope = createFakeScope();

        await expect(
            measureFrameRate(preScope, 1000, preCancelled.signal)
        ).resolves.toEqual({ frames: 0 });
        expect(preScope.activeRafCount()).toBe(0);
        expect(preScope.cancelAnimationFrameCalls()).toBe(0);

        const midCancel = createProbeCancelController();
        const midScope = createFakeScope();
        const pending = measureFrameRate(midScope, 1000, midCancel.signal);

        midCancel.cancel();

        await expect(pending).resolves.toEqual({ frames: 0 });
        expect(midScope.cancelAnimationFrameCalls()).toBe(1);
        expect(midScope.activeRafCount()).toBe(0);

        const afterFrameOne = createProbeCancelController();
        const activeRafs = new Map<number, (time: number) => void>();
        const cancelledIds: number[] = [];
        let nextRafId = 1;
        const manualScope = createFakeScope({
            cancelAnimationFrame: (id: number): void => {
                cancelledIds.push(id);
                activeRafs.delete(id);
            },
            requestAnimationFrame: (
                onFrame: (time: number) => void
            ): number => {
                const id = nextRafId;

                nextRafId += 1;
                activeRafs.set(id, onFrame);

                return id;
            }
        });
        const pendingAfterFrameOne = measureFrameRate(
            manualScope,
            1000,
            afterFrameOne.signal
        );
        const firstFrame = activeRafs.get(1);

        activeRafs.delete(1);
        firstFrame?.(1000);
        expect(activeRafs.size).toBe(1);
        afterFrameOne.cancel();

        await expect(pendingAfterFrameOne).resolves.toEqual({ frames: 1 });
        expect(activeRafs.size).toBe(0);
        expect(cancelledIds).toEqual([2]);

        const syncController = createProbeCancelController();
        const syncScope = createFakeScope({
            requestAnimationFrame: (
                onFrame: (time: number) => void
            ): number => {
                onFrame(100);

                return 7;
            }
        });

        await expect(
            measureFrameRate(syncScope, 0, syncController.signal)
        ).resolves.toEqual({ frames: 1 });
        syncController.cancel();
        expect(syncScope.cancelAnimationFrameCalls()).toBe(0);
    });
});

describe('collectWebGl', () => {
    test('sizes canvas to 1x1, passes lean WebGL options, reports WebGL 2 facts and zeros canvas + releases context', () => {
        const gl = createFakeGl({ astc: true, debug: true, s3tc: true });
        const canvas = createFakeCanvas({ webgl2: gl });

        expect(collectWebGl(scopeWithCanvas(canvas))).toEqual({
            astc: true,
            available: true,
            maxTextureSize: 8192,
            renderer: 'Mali-G31',
            s3tc: true,
            vendor: 'ARM',
            version: 'WebGL 2.0',
            webgl2: true
        });
        expect(canvas.calls).toEqual([
            {
                contextId: 'webgl2',
                height: 1,
                options: { antialias: false, depth: false, stencil: false },
                width: 1
            }
        ]);
        expect(canvas.width).toBe(0);
        expect(canvas.height).toBe(0);
        expect(gl.loseContextCalls()).toBe(1);
    });

    test('falls back to WebGL 1 with lean options, masked names and tolerates absent WEBGL_lose_context', () => {
        const gl = createFakeGl({
            astc: false,
            debug: false,
            loseContext: false,
            s3tc: true
        });
        const canvas = createFakeCanvas({ webgl: gl });

        expect(collectWebGl(scopeWithCanvas(canvas))).toEqual({
            astc: false,
            available: true,
            maxTextureSize: 8192,
            renderer: 'WebKit WebGL',
            s3tc: true,
            vendor: 'WebKit',
            version: 'WebGL 2.0',
            webgl2: false
        });
        expect(canvas.calls).toEqual([
            {
                contextId: 'webgl2',
                height: 1,
                options: { antialias: false, depth: false, stencil: false },
                width: 1
            },
            {
                contextId: 'webgl',
                height: 1,
                options: { antialias: false, depth: false, stencil: false },
                width: 1
            }
        ]);
        expect(canvas.width).toBe(0);
        expect(canvas.height).toBe(0);
        expect(gl.loseContextCalls()).toBe(0);
    });

    test('still calls loseContext and zeros canvas when getParameter throws', () => {
        const gl = createFakeGl({
            debug: true,
            onGetParameter: (): never => {
                throw new Error('context lost');
            },
            s3tc: false
        });
        const canvas = createFakeCanvas({ webgl2: gl });

        expect(() => collectWebGl(scopeWithCanvas(canvas))).toThrow(
            'context lost'
        );
        expect(canvas.width).toBe(0);
        expect(canvas.height).toBe(0);
        expect(gl.loseContextCalls()).toBe(1);
    });

    test('reports no WebGL without a context or without a canvas and still zeros canvas', () => {
        const emptyCanvas = createFakeCanvas({});

        expect(collectWebGl(scopeWithCanvas(emptyCanvas))).toEqual({
            available: false
        });
        expect(emptyCanvas.width).toBe(0);
        expect(emptyCanvas.height).toBe(0);
        expect(collectWebGl(scopeWithCanvas({}))).toEqual({ available: false });
    });
});

const TIMING = { resumeWaitMs: 50, settleMs: 1 } as const;

describe('collectAudio', () => {
    test('reports the running context, settles, closes cleanly and leaks zero timers', async () => {
        const audio = createFakeAudioContext({
            audioWorklet: {},
            baseLatency: 0.0854,
            outputLatency: 0.305
        });
        const scope = createFakeScope({ AudioContext: audio.Context });
        const controller = createProbeCancelController();

        await expect(
            collectAudio(scope, TIMING, controller.signal)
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
            { closed: true, latencyHint: 'interactive', state: 'closed' }
        ]);
        expect(scope.activeTimerCount()).toBe(0);
        expect(scope.clearTimeoutCalls()).toBe(2);
    });

    test('skips settleMs on resumeError, handles 0 and non-finite latencies and leaks zero timers', async () => {
        const rejected = createFakeAudioContext({
            baseLatency: 0,
            outputLatency: Number.NaN,
            resumeError: new Error('needs a gesture')
        });
        const rejectedScope = createFakeScope({
            AudioContext: rejected.Context
        });

        await expect(
            collectAudio(rejectedScope, {
                resumeWaitMs: 50,
                settleMs: 60_000
            })
        ).resolves.toEqual({
            audioWorklet: false,
            available: true,
            baseLatencyMs: 0,
            maxChannelCount: 6,
            outputLatencyMs: null,
            resumeError: 'needs a gesture',
            sampleRate: 48_000,
            state: 'suspended'
        });
        expect(rejected.made[0]?.closed).toBe(true);
        expect(rejected.made[0]?.state).toBe('closed');
        expect(rejectedScope.activeTimerCount()).toBe(0);

        const infinite = createFakeAudioContext({
            baseLatency: Number.POSITIVE_INFINITY,
            outputLatency: Number.NEGATIVE_INFINITY
        });
        const infiniteScope = createFakeScope({
            AudioContext: infinite.Context
        });

        await expect(
            collectAudio(infiniteScope, { resumeWaitMs: 50, settleMs: 0 })
        ).resolves.toMatchObject({
            baseLatencyMs: null,
            outputLatencyMs: null
        });
        expect(infiniteScope.activeTimerCount()).toBe(0);
    });

    test('bounds hanging resume and supports pre-cancel and mid-resume or mid-settle cancel', async () => {
        const hanging = createFakeAudioContext({ resumeHangs: true });
        const hangingScope = createFakeScope({ AudioContext: hanging.Context });

        await expect(
            collectAudio(hangingScope, { resumeWaitMs: 5, settleMs: 60_000 })
        ).resolves.toMatchObject({
            resumeError: 'did not start within 5 ms',
            state: 'suspended'
        });
        expect(hanging.made[0]?.closed).toBe(true);
        expect(hangingScope.activeTimerCount()).toBe(0);

        const preCancelled = createProbeCancelController();

        preCancelled.cancel();

        const preScope = createFakeScope({
            AudioContext: createFakeAudioContext({}).Context
        });

        await expect(
            collectAudio(preScope, TIMING, preCancelled.signal)
        ).resolves.toMatchObject({
            resumeError: 'cancelled',
            state: 'suspended'
        });
        expect(preScope.activeTimerCount()).toBe(0);

        const midResume = createProbeCancelController();
        const midResumeScope = createFakeScope({
            AudioContext: createFakeAudioContext({ resumeHangs: true }).Context
        });
        const pendingResume = collectAudio(
            midResumeScope,
            { resumeWaitMs: 60_000, settleMs: 60_000 },
            midResume.signal
        );

        midResume.cancel();
        await expect(pendingResume).resolves.toMatchObject({
            resumeError: 'cancelled',
            state: 'suspended'
        });
        expect(midResumeScope.activeTimerCount()).toBe(0);

        const midSettle = createProbeCancelController();
        const baseMidSettleScope = createFakeScope({
            AudioContext: createFakeAudioContext({}).Context
        });
        let observedSettleTimer = false;
        let timerCountBeforeCancel = -1;
        let timerCountAfterCancel = -1;
        const midSettleScope: ProbeScope = {
            ...baseMidSettleScope,
            setTimeout: (handler: () => void, ms: number): number => {
                const id = baseMidSettleScope.setTimeout(handler, ms);

                if (ms === 60_000) {
                    observedSettleTimer = true;
                    queueMicrotask(() => {
                        timerCountBeforeCancel =
                            baseMidSettleScope.activeTimerCount();
                        midSettle.cancel();
                        timerCountAfterCancel =
                            baseMidSettleScope.activeTimerCount();
                    });
                }

                return id;
            }
        };
        const pendingSettle = collectAudio(
            midSettleScope,
            { resumeWaitMs: 50, settleMs: 60_000 },
            midSettle.signal
        );

        await expect(pendingSettle).resolves.toMatchObject({
            resumeError: null,
            state: 'running'
        });
        expect(observedSettleTimer).toBe(true);
        expect(timerCountBeforeCancel).toBe(1);
        expect(timerCountAfterCancel).toBe(0);
        expect(baseMidSettleScope.activeTimerCount()).toBe(0);

        const cancelBeforeDelay = createProbeCancelController();
        const basePreDelayScope = createFakeScope({
            AudioContext: createFakeAudioContext({}).Context
        });
        let cancelledOnce = false;
        let settleTimersScheduled = 0;
        const preDelayScope: ProbeScope = {
            ...basePreDelayScope,
            clearTimeout: (id: number): void => {
                basePreDelayScope.clearTimeout(id);

                if (!cancelledOnce) {
                    cancelledOnce = true;
                    cancelBeforeDelay.cancel();
                }
            },
            setTimeout: (handler: () => void, ms: number): number => {
                if (ms === 60_000) {
                    settleTimersScheduled += 1;
                }

                return basePreDelayScope.setTimeout(handler, ms);
            }
        };

        await expect(
            collectAudio(
                preDelayScope,
                { resumeWaitMs: 50, settleMs: 60_000 },
                cancelBeforeDelay.signal
            )
        ).resolves.toMatchObject({
            resumeError: null,
            state: 'running'
        });
        expect(settleTimersScheduled).toBe(0);
        expect(basePreDelayScope.activeTimerCount()).toBe(0);

        const syncDelayController = createProbeCancelController();
        const baseSyncDelayScope = createFakeScope({
            AudioContext: createFakeAudioContext({}).Context
        });
        const syncDelayScope: ProbeScope = {
            ...baseSyncDelayScope,
            setTimeout: (handler: () => void, ms: number): number => {
                if (ms === 1) {
                    handler();

                    return 999;
                }

                return baseSyncDelayScope.setTimeout(handler, ms);
            }
        };

        await expect(
            collectAudio(syncDelayScope, TIMING, syncDelayController.signal)
        ).resolves.toMatchObject({
            resumeError: null,
            state: 'running'
        });

        const clearCallsBeforeCancel = baseSyncDelayScope.clearTimeoutCalls();

        syncDelayController.cancel();
        expect(baseSyncDelayScope.clearTimeoutCalls()).toBe(
            clearCallsBeforeCancel
        );
    });

    test('preserves valid metrics when close() rejects or hangs and leaks zero timers', async () => {
        const closeRejects = createFakeAudioContext({
            baseLatency: 0.02,
            closeError: new Error('close failed'),
            outputLatency: 0.05
        });
        const rejectScope = createFakeScope({
            AudioContext: closeRejects.Context
        });

        await expect(
            collectAudio(rejectScope, { resumeWaitMs: 50, settleMs: 0 })
        ).resolves.toMatchObject({
            available: true,
            baseLatencyMs: 20,
            outputLatencyMs: 50,
            resumeError: null,
            state: 'running'
        });
        expect(rejectScope.activeTimerCount()).toBe(0);

        const closeHangs = createFakeAudioContext({
            baseLatency: 0.01,
            closeHangs: true,
            outputLatency: 0.03
        });
        const hangScope = createFakeScope({ AudioContext: closeHangs.Context });

        await expect(
            collectAudio(hangScope, { resumeWaitMs: 5, settleMs: 0 })
        ).resolves.toMatchObject({
            available: true,
            baseLatencyMs: 10,
            outputLatencyMs: 30,
            resumeError: null,
            state: 'running'
        });
        expect(hangScope.activeTimerCount()).toBe(0);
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

    test('flags what an older device lacks and handles canvas errors gracefully', () => {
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

        const throwingScope = createFakeScope({
            document: {
                createElement: (): never => {
                    throw new Error('canvas blocked');
                }
            }
        });

        expect(collectApis(throwingScope)).toMatchObject({
            compressionStream: true,
            lowLatencyCanvas: false
        });
    });

    test('sizes lowLatencyCanvas to 1x1 before getContext and zeros it in finally on success, refusal and throw', () => {
        const granted = createFakeCanvas({ desynchronized2d: true });

        expect(collectApis(scopeWithCanvas(granted))).toMatchObject({
            lowLatencyCanvas: true
        });
        expect(granted.calls).toEqual([
            {
                contextId: '2d',
                height: 1,
                options: { desynchronized: true },
                width: 1
            }
        ]);
        expect(granted.width).toBe(0);
        expect(granted.height).toBe(0);

        const throwing = createFakeCanvas({
            onGetContext: (): never => {
                throw new Error('2d unavailable');
            }
        });

        expect(collectApis(scopeWithCanvas(throwing))).toMatchObject({
            lowLatencyCanvas: false
        });
        expect(throwing.calls).toEqual([
            {
                contextId: '2d',
                height: 1,
                options: { desynchronized: true },
                width: 1
            }
        ]);
        expect(throwing.width).toBe(0);
        expect(throwing.height).toBe(0);
    });

    test('needs a granted desynchronized 2D context with fillRect for low-latency drawing', () => {
        const refusedDesync = createFakeCanvas({ desynchronized2d: false });
        const nullAttrs = createFakeCanvas({
            context2d: {
                fillRect: (): void => undefined,
                getContextAttributes: (): null => null
            }
        });
        const withoutFillRect = createFakeCanvas({
            context2d: {
                getContextAttributes: (): { desynchronized: boolean } => ({
                    desynchronized: true
                })
            }
        });

        expect(collectApis(scopeWithCanvas(refusedDesync))).toMatchObject({
            lowLatencyCanvas: false
        });
        expect(collectApis(scopeWithCanvas(nullAttrs))).toMatchObject({
            lowLatencyCanvas: false
        });
        expect(collectApis(scopeWithCanvas(withoutFillRect))).toMatchObject({
            lowLatencyCanvas: false
        });
        expect(
            collectApis(scopeWithCanvas(createFakeCanvas({})))
        ).toMatchObject({ lowLatencyCanvas: false });
    });
});
