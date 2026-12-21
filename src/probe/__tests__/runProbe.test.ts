import { describe, expect, test } from 'vitest';
import {
    SECTION_NAMES,
    type SectionName,
    type SectionOutcome
} from '../../domain/report';
import { createFakeScope } from '../../test/fakeScope';
import {
    createBrowserProbeRunner,
    createProbeCancelController,
    DEFAULT_PROBE_TIMING,
    runProbe,
    type ProbeOptions
} from '../runProbe';
import type { ProbeScope } from '../types';

/**
 * Build probe options that run fast and record progress.
 * @param seen - Receives every finished section.
 * @param overrides - Options to replace.
 * @returns The options.
 */
function fastOptions(
    seen: [SectionName, SectionOutcome][],
    overrides: Partial<ProbeOptions> = {}
): ProbeOptions {
    let tick = 0;

    return {
        audioResumeWaitMs: 20,
        audioSettleMs: 0,
        frameRateMs: 32,
        now: (): string => {
            tick += 1;

            return `t${String(tick)}`;
        },
        onSection: (name, outcome): void => {
            seen.push([name, outcome]);
        },
        receiverVersion: '1.2.3',
        sectionTimeoutMs: 1000,
        ...overrides
    };
}

/**
 * Promise executor that never calls its settlers.
 */
function keepPending(): void {
    // Intentionally never settles: models a decoder query that hangs.
}

/**
 * AudioContext stand-in whose constructor throws synchronously inside async collectAudio.
 */
class ThrowingAudioContext {
    public readonly destination = { maxChannelCount: 2 };
    public readonly sampleRate = 48_000;
    public readonly state = 'suspended';

    public constructor() {
        throw new Error('audio init rejected');
    }

    public async close(): Promise<void> {
        return Promise.resolve();
    }

    public async resume(): Promise<void> {
        return Promise.resolve();
    }
}

interface TrackingAudioHooks {
    readonly onConstruct: () => void;
}

/**
 * AudioContext stand-in that reports each construction to the test.
 */
class TrackingAudioContext {
    public readonly destination = { maxChannelCount: 6 };
    public readonly sampleRate = 48_000;
    public state = 'suspended';

    public constructor(hooks: TrackingAudioHooks) {
        hooks.onConstruct();
    }

    public async close(): Promise<void> {
        this.state = 'closed';

        return Promise.resolve();
    }

    public async resume(): Promise<void> {
        this.state = 'running';

        return Promise.resolve();
    }
}

describe('createProbeCancelController', () => {
    test('notifies subscribed listeners once, supports unsubscribe and fires immediately after cancel', () => {
        const controller = createProbeCancelController();
        const calls: string[] = [];

        expect(controller.signal.isCancelled()).toBe(false);

        const removeFirst = controller.signal.onCancel(() => {
            calls.push('first');
        });

        controller.signal.onCancel(() => {
            calls.push('second');
        });
        removeFirst();
        controller.cancel();
        controller.cancel();

        expect(controller.signal.isCancelled()).toBe(true);
        expect(calls).toEqual(['second']);

        controller.signal.onCancel(() => {
            calls.push('late');
        });
        expect(calls).toEqual(['second', 'late']);
    });

    test('isolates throwing listeners inside cancel() so remaining listeners still run', () => {
        const controller = createProbeCancelController();
        const calls: string[] = [];

        controller.signal.onCancel(() => {
            calls.push('first');
            throw new Error('listener boom');
        });
        controller.signal.onCancel(() => {
            calls.push('second');
        });

        expect(() => {
            controller.cancel();
        }).not.toThrow();
        expect(controller.signal.isCancelled()).toBe(true);
        expect(calls).toEqual(['first', 'second']);
    });
});

describe('runProbe', () => {
    test('runs every section in SECTION_NAMES order, matches onSection, deeply freezes and leaks zero timers', async () => {
        const seen: [SectionName, SectionOutcome][] = [];
        const scope = createFakeScope();
        const report = await runProbe(scope, fastOptions(seen));

        expect(seen.map(([name]) => name)).toEqual([...SECTION_NAMES]);

        for (const [name, outcome] of seen) {
            expect(report.sections[name]).toBe(outcome);
        }

        expect(report).toMatchObject({
            finishedAt: 't2',
            receiverVersion: '1.2.3',
            schema: 1,
            startedAt: 't1'
        });
        expect(
            Object.values(report.sections).every((outcome) => outcome.ok)
        ).toBe(true);
        expect(Object.isFrozen(report)).toBe(true);
        expect(Object.isFrozen(report.sections)).toBe(true);
        expect(Object.isFrozen(report.sections.screen)).toBe(true);

        const screenOutcome = report.sections.screen;

        expect(screenOutcome.ok).toBe(true);

        if (screenOutcome.ok) {
            const value = screenOutcome.value;

            expect(typeof value === 'object' && value !== null).toBe(true);

            if (typeof value === 'object' && value !== null) {
                expect(Object.isFrozen(value)).toBe(true);
                expect(() => {
                    Object.assign(value, { colorDepth: 8 });
                }).toThrow(TypeError);
                expect(Reflect.get(value, 'colorDepth')).toBe(24);
                expect(() => {
                    Object.defineProperty(value, 'mutated', {
                        value: true
                    });
                }).toThrow(TypeError);
            }
        }

        expect(scope.activeTimerCount()).toBe(0);
        expect(scope.activeRafCount()).toBe(0);
    });

    test('records synchronous throws and async rejections and carries on with zero leaked timers', async () => {
        const seen: [SectionName, SectionOutcome][] = [];

        const scope = createFakeScope({
            AudioContext: ThrowingAudioContext,
            document: {
                createElement: (): never => {
                    throw new Error('no elements here');
                }
            }
        });
        const report = await runProbe(scope, fastOptions(seen));

        expect(report.sections.webGl).toEqual({
            error: 'no elements here',
            ok: false
        });
        expect(report.sections.video).toEqual({
            error: 'no elements here',
            ok: false
        });
        expect(report.sections.audio).toEqual({
            error: 'audio init rejected',
            ok: false
        });
        expect(report.sections.apis.ok).toBe(true);
        expect(report.sections.webRtc.ok).toBe(true);
        expect(scope.activeTimerCount()).toBe(0);
    });

    test('cancels a timed-out section signal and leaves zero leaked timers or rAFs', async () => {
        const seen: [SectionName, SectionOutcome][] = [];
        let cancelledRafs = 0;
        const scope = createFakeScope({
            cancelAnimationFrame: (): void => {
                cancelledRafs += 1;
            },
            requestAnimationFrame: (): number => 99
        });
        const report = await runProbe(
            scope,
            fastOptions(seen, { sectionTimeoutMs: 30 })
        );

        expect(report.sections.frameRate).toEqual({
            error: 'no answer within 30 ms',
            ok: false
        });
        expect(cancelledRafs).toBe(1);
        expect(report.sections.mediaSource.ok).toBe(true);
        expect(scope.activeTimerCount()).toBe(0);
    });

    test('rejects immediately when options.signal is already cancelled', async () => {
        const seen: [SectionName, SectionOutcome][] = [];
        const controller = createProbeCancelController();

        controller.cancel();

        const scope = createFakeScope();

        await expect(
            runProbe(scope, fastOptions(seen, { signal: controller.signal }))
        ).rejects.toThrow('probe cancelled');
        expect(seen).toEqual([]);
        expect(scope.activeTimerCount()).toBe(0);
    });

    test('cancels an in-flight section when options.signal fires and rejects with probe cancelled', async () => {
        const seen: [SectionName, SectionOutcome][] = [];
        const controller = createProbeCancelController();
        const scope = createFakeScope({
            VideoDecoder: {
                isConfigSupported: async () => {
                    controller.cancel();

                    return new Promise(keepPending);
                }
            }
        });

        await expect(
            runProbe(scope, fastOptions(seen, { signal: controller.signal }))
        ).rejects.toThrow('probe cancelled');
        expect(seen.map(([name]) => name)).toEqual([
            'identity',
            'screen',
            'frameRate'
        ]);
        expect(scope.activeTimerCount()).toBe(0);
        expect(scope.activeRafCount()).toBe(0);
    });

    test('cancels an active frameRate rAF when options.signal fires and leaks no rAFs or timers', async () => {
        const seen: [SectionName, SectionOutcome][] = [];
        const controller = createProbeCancelController();
        const baseScope = createFakeScope();
        let activeRafBeforeCancel = 0;
        const scope: ProbeScope = {
            ...baseScope,
            requestAnimationFrame: (
                onFrame: (time: number) => void
            ): number => {
                queueMicrotask(() => {
                    activeRafBeforeCancel = baseScope.activeRafCount();
                    controller.cancel();
                });

                return baseScope.requestAnimationFrame(onFrame);
            }
        };

        await expect(
            runProbe(scope, fastOptions(seen, { signal: controller.signal }))
        ).rejects.toThrow('probe cancelled');
        expect(seen.map(([name]) => name)).toEqual(['identity', 'screen']);
        expect(activeRafBeforeCancel).toBe(1);
        expect(baseScope.cancelAnimationFrameCalls()).toBe(1);
        expect(baseScope.activeRafCount()).toBe(0);
        expect(baseScope.activeTimerCount()).toBe(0);
    });

    test('keeps measureFrameRate strictly isolated while running post-rAF codec and audio sections concurrently', async () => {
        const events: string[] = [];
        const seen: [SectionName, SectionOutcome][] = [];
        let frameRateActive = false;
        let overlapWithFrameRate = false;
        let webCodecsStarted = false;
        let webCodecsFinished = false;
        let audioStartedWhileWebCodecsInFlight = false;
        let resolveFirstVideo:
            ((value: { readonly supported: boolean }) => void) | null = null;
        const baseScope = createFakeScope();
        const scope: ProbeScope = {
            ...baseScope,
            AudioContext: TrackingAudioContext.bind(null, {
                onConstruct: (): void => {
                    if (frameRateActive) {
                        overlapWithFrameRate = true;
                    }

                    if (webCodecsStarted && !webCodecsFinished) {
                        audioStartedWhileWebCodecsInFlight = true;
                    }

                    events.push('audio:start');
                    resolveFirstVideo?.({ supported: true });
                }
            }),
            navigator: {
                ...baseScope.navigator,
                userAgentData: {
                    getHighEntropyValues: async (): Promise<object> => {
                        events.push('identity:start');
                        await Promise.resolve();
                        events.push('identity:end');

                        return { model: 'Fake TV' };
                    }
                }
            },
            requestAnimationFrame: (
                onFrame: (time: number) => void
            ): number => {
                if (!frameRateActive) {
                    frameRateActive = true;
                    events.push('frameRate:start');
                }

                return baseScope.requestAnimationFrame((time) => {
                    onFrame(time);
                });
            },
            VideoDecoder: {
                isConfigSupported: async (config) => {
                    if (frameRateActive) {
                        overlapWithFrameRate = true;
                    }

                    if (!webCodecsStarted) {
                        webCodecsStarted = true;
                        events.push('webCodecs:start');

                        return new Promise((resolve) => {
                            resolveFirstVideo = (result): void => {
                                webCodecsFinished = true;
                                resolve(result);
                            };
                        });
                    }

                    return Promise.resolve({
                        supported: config.codec.startsWith('avc1')
                    });
                }
            }
        };
        const report = await runProbe(
            scope,
            fastOptions(seen, {
                onSection: (name, outcome): void => {
                    if (name === 'frameRate') {
                        frameRateActive = false;
                        events.push('frameRate:end');
                    }

                    seen.push([name, outcome]);
                }
            })
        );

        expect(seen.map(([name]) => name)).toEqual([...SECTION_NAMES]);
        expect(
            Object.values(report.sections).every((outcome) => outcome.ok)
        ).toBe(true);
        expect(overlapWithFrameRate).toBe(false);
        expect(audioStartedWhileWebCodecsInFlight).toBe(true);
        expect(events.indexOf('identity:end')).toBeLessThan(
            events.indexOf('frameRate:start')
        );
        expect(events.indexOf('frameRate:end')).toBeLessThan(
            events.indexOf('webCodecs:start')
        );
        expect(events.indexOf('frameRate:end')).toBeLessThan(
            events.indexOf('audio:start')
        );
        expect(baseScope.activeTimerCount()).toBe(0);
        expect(baseScope.activeRafCount()).toBe(0);
    });
});

describe('createBrowserProbeRunner', () => {
    test('pins frozen DEFAULT_PROBE_TIMING and uses default ISO timestamps, custom clocks and cancel signals', async () => {
        expect(DEFAULT_PROBE_TIMING).toEqual({
            audioResumeWaitMs: 1000,
            audioSettleMs: 500,
            frameRateMs: 3000,
            sectionTimeoutMs: 10_000
        });
        expect(Object.isFrozen(DEFAULT_PROBE_TIMING)).toBe(true);

        let frameTime = 0;
        const observedTimeouts: number[] = [];
        const timers = new Map<
            number,
            ReturnType<typeof globalThis.setTimeout>
        >();
        let nextTimerId = 1;
        const scope = createFakeScope({
            clearTimeout: (id: number): void => {
                const handle = timers.get(id);

                if (handle !== undefined) {
                    timers.delete(id);
                    globalThis.clearTimeout(handle);
                }
            },
            requestAnimationFrame: (
                onFrame: (time: number) => void
            ): number => {
                frameTime += DEFAULT_PROBE_TIMING.frameRateMs;

                const current = frameTime;

                queueMicrotask(() => {
                    onFrame(current);
                });

                return current;
            },
            setTimeout: (handler: () => void, timeout: number): number => {
                observedTimeouts.push(timeout);

                const id = nextTimerId;

                nextTimerId += 1;

                if (timeout === DEFAULT_PROBE_TIMING.audioSettleMs) {
                    queueMicrotask(handler);

                    return id;
                }

                const handle = globalThis.setTimeout(() => {
                    timers.delete(id);
                    handler();
                }, timeout);

                timers.set(id, handle);

                return id;
            }
        });
        const runner = createBrowserProbeRunner(scope, '2.0.0');
        const seen: SectionName[] = [];
        const report = await runner((name) => {
            seen.push(name);
        });

        expect(seen).toEqual([...SECTION_NAMES]);
        expect(report.receiverVersion).toBe('2.0.0');
        expect(report.startedAt).toMatch(
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u
        );
        expect(report.finishedAt).toMatch(
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u
        );
        expect(timers.size).toBe(0);
        expect(observedTimeouts).toContain(10_000);
        expect(observedTimeouts).toContain(1000);
        expect(observedTimeouts).toContain(500);

        const customRunner = createBrowserProbeRunner(
            scope,
            '2.0.0',
            () => 'fixed-time'
        );
        const customReport = await customRunner(() => undefined);

        expect(customReport.startedAt).toBe('fixed-time');
        expect(customReport.finishedAt).toBe('fixed-time');
        expect(timers.size).toBe(0);

        const controller = createProbeCancelController();

        controller.cancel();

        await expect(
            customRunner(() => undefined, controller.signal)
        ).rejects.toThrow('probe cancelled');
    });
});
