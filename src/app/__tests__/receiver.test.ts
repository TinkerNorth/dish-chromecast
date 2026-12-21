import { describe, expect, test } from 'vitest';
import type {
    CastCustomMessage,
    CastRuntimePort,
    CastSystemCallbacks
} from '../../cast/types';
import {
    OVERLAY_INTRO_FADE_MS,
    OVERLAY_INTRO_HOLD_MS,
    OVERLAY_REFRESH_MS
} from '../../domain/overlay';
import { DISH_NAMESPACE } from '../../domain/protocol';
import type {
    CapabilityReport,
    SectionName,
    SectionOutcome
} from '../../domain/report';
import { SENDER_GRACE_MS } from '../../domain/senderPresence';
import type { ProbeCancelSignal } from '../../probe/runProbe';
import {
    createFakeCastRuntime,
    createFakeOverlayRenderer,
    createFakeRenderer,
    createFakeStreamEngine,
    createFakeTimers,
    type FakeCastRuntimeOptions,
    type FakeStreamEngineOptions
} from '../../test/fakes';
import {
    createReceiver,
    MAX_PROBE_WAITERS,
    type ProbeRunner,
    type TimerPort
} from '../receiver';

const REPORT: CapabilityReport = {
    finishedAt: 't2',
    receiverVersion: '0.1.0',
    schema: 1,
    sections: {
        apis: { ok: true, value: { webGpu: false } },
        audio: { ok: true, value: { available: true } },
        decodingInfo: { ok: true, value: { available: true } },
        frameRate: { ok: true, value: { fps: 60 } },
        identity: { ok: true, value: { userAgent: 'CrKey' } },
        mediaSource: { ok: true, value: { available: true } },
        screen: { ok: true, value: { screen: [1920, 1080] } },
        video: { ok: true, value: { available: true } },
        webCodecs: { ok: true, value: { available: true } },
        webGl: { ok: true, value: { available: true } },
        webRtc: { ok: true, value: { available: true } }
    },
    startedAt: 't1'
};

interface DeferredProbe {
    readonly emitSection: (name: SectionName, outcome: SectionOutcome) => void;
    readonly reject: (error: unknown) => void;
    readonly resolve: (report: CapabilityReport) => void;
    readonly runner: ProbeRunner;
    readonly signals: (ProbeCancelSignal | undefined)[];
}

/**
 * Create a manually controllable probe runner for concurrency and cancellation tests.
 * @returns Handles to emit sections, settle the probe and inspect signals.
 */
function createDeferredProbe(): DeferredProbe {
    let onSectionRef:
        ((name: SectionName, outcome: SectionOutcome) => void) | null = null;
    let rejectRef: ((error: unknown) => void) | null = null;
    let resolveRef: ((report: CapabilityReport) => void) | null = null;
    const signals: (ProbeCancelSignal | undefined)[] = [];

    return {
        emitSection: (name, outcome): void => {
            onSectionRef?.(name, outcome);
        },
        reject: (error): void => {
            rejectRef?.(error);
        },
        resolve: (report): void => {
            resolveRef?.(report);
        },
        runner: async (onSection, signal): Promise<CapabilityReport> => {
            onSectionRef = onSection;
            signals.push(signal);

            return new Promise<CapabilityReport>((resolve, reject) => {
                resolveRef = resolve;
                rejectRef = reject;
            });
        },
        signals
    };
}

interface SetupOptions {
    readonly autoStart?: boolean | undefined;
    readonly castOptions?: FakeCastRuntimeOptions | undefined;
    readonly now?: (() => number) | undefined;
    readonly runProbe?: ProbeRunner | undefined;
    readonly streamOptions?: FakeStreamEngineOptions | undefined;
    readonly timers?: TimerPort | undefined;
}

/**
 * Wire a receiver to fakes.
 * @param options - Optional probe runner, runtime hooks, stream hooks, timers and autoStart flag.
 * @returns The receiver and its fakes.
 */
function setup(options: SetupOptions = {}): {
    readonly advanceNow: (ms: number) => void;
    readonly cast: ReturnType<typeof createFakeCastRuntime>;
    readonly overlay: ReturnType<typeof createFakeOverlayRenderer>;
    readonly receiver: ReturnType<typeof createReceiver>;
    readonly screen: ReturnType<typeof createFakeRenderer>;
    readonly stream: ReturnType<typeof createFakeStreamEngine>;
    readonly timers: ReturnType<typeof createFakeTimers>;
} {
    let nowMs = 1000;
    const cast = createFakeCastRuntime(options.castOptions);
    const overlay = createFakeOverlayRenderer();
    const screen = createFakeRenderer();
    const stream = createFakeStreamEngine(options.streamOptions);
    const timers = createFakeTimers();
    const runProbe: ProbeRunner =
        options.runProbe ??
        (async (onSection): Promise<CapabilityReport> => {
            onSection('screen', { ok: true, value: { screen: [1920, 1080] } });

            return Promise.resolve(REPORT);
        });
    const receiver = createReceiver({
        castRuntime: cast.port,
        now: options.now ?? ((): number => nowMs),
        overlay: overlay.overlay,
        renderer: screen.renderer,
        runProbe,
        streamEngine: stream.port,
        timers: options.timers ?? timers.port,
        version: '0.1.0'
    });

    if (options.autoStart !== false) {
        receiver.start();
    }

    return {
        advanceNow: (ms: number): void => {
            nowMs += ms;
        },
        cast,
        overlay,
        receiver,
        screen,
        stream,
        timers
    };
}

/**
 * Let pending microtasks and timers settle.
 * @returns A promise that resolves on the next macrotask.
 */
async function flush(): Promise<void> {
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
}

describe('createReceiver', () => {
    test('returns a frozen receiver, registers listeners before start() and is idempotent on double start', () => {
        const { cast, receiver, screen } = setup({ autoStart: false });

        expect(Object.isFrozen(receiver)).toBe(true);

        receiver.start();
        receiver.start();

        expect(cast.calls).toEqual([
            'subscribeSystemEvents',
            'addCustomMessageListener',
            'start'
        ]);
        expect(cast.startedWith).toEqual([DISH_NAMESPACE]);
        expect(screen.versions).toEqual(['Dish Cast receiver 0.1.0']);
        expect(screen.statuses).toEqual(['Starting']);

        cast.deliver(
            { data: { type: 'PING' }, senderId: 's1' },
            'urn:x-cast:other'
        );
        expect(cast.sent).toEqual([]);
    });

    test('does not start after shutdown and rolls back listeners when start fails', () => {
        const stoppedFirst = setup({ autoStart: false });

        stoppedFirst.receiver.shutdown();
        stoppedFirst.receiver.start();
        expect(stoppedFirst.cast.calls).toEqual([]);
        expect(stoppedFirst.cast.listenerCount()).toBe(0);

        const failing = setup({
            autoStart: false,
            castOptions: {
                onStart: (): never => {
                    throw new Error('caf start failed');
                }
            }
        });

        expect(() => {
            failing.receiver.start();
        }).toThrow('caf start failed');
        expect(failing.cast.listenerCount()).toBe(0);
        expect(failing.cast.stopCalls()).toBe(0);
    });

    test('answers PING and malformed messages with frozen outgoing payloads', () => {
        const { cast } = setup();

        cast.deliver({
            data: { requestId: 'p1', type: 'PING' },
            senderId: 's1'
        });
        cast.emitReady(1);
        cast.deliver({ data: { type: 'PING' }, senderId: 's1' });
        cast.deliver({
            data: { requestId: 'r9', type: 'PLAY' },
            senderId: 's2'
        });

        expect(cast.sent).toEqual([
            {
                message: {
                    phase: 'starting',
                    requestId: 'p1',
                    type: 'STATUS',
                    version: '0.1.0'
                },
                namespace: DISH_NAMESPACE,
                senderId: 's1'
            },
            {
                message: {
                    phase: 'ready',
                    requestId: null,
                    type: 'STATUS',
                    version: '0.1.0'
                },
                namespace: DISH_NAMESPACE,
                senderId: 's1'
            },
            {
                message: {
                    message: 'unknown message type',
                    requestId: 'r9',
                    type: 'ERROR'
                },
                namespace: DISH_NAMESPACE,
                senderId: 's2'
            }
        ]);
        expect(cast.sent.every((entry) => Object.isFrozen(entry.message))).toBe(
            true
        );
    });

    test('shares one probe across overlapping requests, caches the completed report for the session and restores phase accurately', async () => {
        let calls = 0;
        const { cast, screen } = setup({
            runProbe: async (onSection) => {
                calls += 1;
                onSection('screen', {
                    error: `run-${String(calls)}`,
                    ok: false
                });

                return Promise.resolve(REPORT);
            }
        });

        cast.deliver({
            data: { requestId: 'a', type: 'PROBE' },
            senderId: 's1'
        });
        cast.deliver({
            data: { requestId: 'b', type: 'PROBE' },
            senderId: 's2'
        });
        await flush();

        expect(calls).toBe(1);
        expect(cast.sent.map((sent) => [sent.senderId, sent.message])).toEqual([
            ['s1', { report: REPORT, requestId: 'a', type: 'CAPABILITIES' }],
            ['s2', { report: REPORT, requestId: 'b', type: 'CAPABILITIES' }]
        ]);
        expect(cast.sent.every((entry) => Object.isFrozen(entry.message))).toBe(
            true
        );
        expect(screen.rows).toEqual([['screen', 'error: run-1']]);
        expect(screen.statuses).toEqual([
            'Starting',
            'Probing this device',
            'Starting'
        ]);

        cast.emitReady(1);
        cast.deliver({
            data: { requestId: 'cached', type: 'PROBE' },
            senderId: 's3'
        });

        expect(calls).toBe(1);
        expect(screen.clearCalls()).toBe(1);
        expect(screen.rows).toEqual([['screen', 'error: run-1']]);
        expect(screen.statuses).toEqual([
            'Starting',
            'Probing this device',
            'Starting',
            'Ready'
        ]);
        expect(cast.sent.slice(-1)[0]).toEqual({
            message: {
                report: REPORT,
                requestId: 'cached',
                type: 'CAPABILITIES'
            },
            namespace: DISH_NAMESPACE,
            senderId: 's3'
        });
        expect(Object.isFrozen(cast.sent.slice(-1)[0]?.message)).toBe(true);
    });

    test('delivers a report with failed sections to current waiters without caching it for subsequent PROBE requests', async () => {
        const partialReport: CapabilityReport = {
            ...REPORT,
            sections: {
                ...REPORT.sections,
                webCodecs: { error: 'no answer within 10000 ms', ok: false }
            }
        };
        let calls = 0;
        const { cast } = setup({
            runProbe: async () => {
                calls += 1;

                return Promise.resolve(calls === 1 ? partialReport : REPORT);
            }
        });

        cast.emitReady(1);
        cast.deliver({
            data: { requestId: 'p1', type: 'PROBE' },
            senderId: 's1'
        });
        cast.deliver({
            data: { requestId: 'p2', type: 'PROBE' },
            senderId: 's2'
        });
        await flush();

        expect(calls).toBe(1);
        expect(cast.sent.map((entry) => entry.message)).toEqual([
            { report: partialReport, requestId: 'p1', type: 'CAPABILITIES' },
            { report: partialReport, requestId: 'p2', type: 'CAPABILITIES' }
        ]);

        cast.deliver({
            data: { requestId: 'p3', type: 'PROBE' },
            senderId: 's1'
        });
        await flush();

        expect(calls).toBe(2);
        expect(cast.sent[2]?.message).toEqual({
            report: REPORT,
            requestId: 'p3',
            type: 'CAPABILITIES'
        });

        cast.deliver({
            data: { requestId: 'p4', type: 'PROBE' },
            senderId: 's2'
        });

        expect(calls).toBe(2);
        expect(cast.sent[3]?.message).toEqual({
            report: REPORT,
            requestId: 'p4',
            type: 'CAPABILITIES'
        });
    });

    test('keeps phase probing synchronously after PROBE and when READY arrives mid-probe, restoring ready once done', async () => {
        const deferred = createDeferredProbe();
        const { cast, screen } = setup({ runProbe: deferred.runner });

        cast.deliver({
            data: { requestId: 'pr1', type: 'PROBE' },
            senderId: 's1'
        });
        cast.deliver({
            data: { requestId: 'p0', type: 'PING' },
            senderId: 's1'
        });

        expect(cast.sent).toEqual([
            {
                message: {
                    phase: 'probing',
                    requestId: 'p0',
                    type: 'STATUS',
                    version: '0.1.0'
                },
                namespace: DISH_NAMESPACE,
                senderId: 's1'
            }
        ]);

        await flush();
        cast.emitReady(1);
        cast.deliver({
            data: { requestId: 'p1', type: 'PING' },
            senderId: 's1'
        });

        expect(cast.sent).toEqual([
            {
                message: {
                    phase: 'probing',
                    requestId: 'p0',
                    type: 'STATUS',
                    version: '0.1.0'
                },
                namespace: DISH_NAMESPACE,
                senderId: 's1'
            },
            {
                message: {
                    phase: 'probing',
                    requestId: 'p1',
                    type: 'STATUS',
                    version: '0.1.0'
                },
                namespace: DISH_NAMESPACE,
                senderId: 's1'
            }
        ]);

        deferred.resolve(REPORT);
        await flush();

        expect(screen.statuses).toEqual([
            'Starting',
            'Probing this device',
            'Ready'
        ]);

        cast.deliver({
            data: { requestId: 'p2', type: 'PING' },
            senderId: 's1'
        });
        expect(cast.sent.slice(-1)[0]?.message).toEqual({
            phase: 'ready',
            requestId: 'p2',
            type: 'STATUS',
            version: '0.1.0'
        });
    });

    test('recovers cleanly from synchronous throw and async rejection in runProbe', async () => {
        let attempt = 0;
        const { cast, screen } = setup({
            runProbe: async () => {
                attempt += 1;

                if (attempt === 1) {
                    throw new Error('sync probe crash');
                }

                if (attempt === 2) {
                    return Promise.reject(new Error('async probe crash'));
                }

                return Promise.resolve(REPORT);
            }
        });

        cast.deliver({
            data: { requestId: 'r1', type: 'PROBE' },
            senderId: 's1'
        });
        await flush();

        expect(screen.statuses).toEqual([
            'Starting',
            'Probing this device',
            'Starting'
        ]);
        cast.deliver({
            data: { requestId: 'p1', type: 'PING' },
            senderId: 's1'
        });

        cast.emitReady(1);
        cast.deliver({
            data: { requestId: 'r2', type: 'PROBE' },
            senderId: 's1'
        });
        await flush();

        expect(screen.statuses).toEqual([
            'Starting',
            'Probing this device',
            'Starting',
            'Ready',
            'Probing this device',
            'Ready'
        ]);
        cast.deliver({
            data: { requestId: 'p2', type: 'PING' },
            senderId: 's1'
        });

        cast.deliver({
            data: { requestId: 'r3', type: 'PROBE' },
            senderId: 's1'
        });
        await flush();

        expect(cast.sent.map((sent) => sent.message)).toEqual([
            { message: 'sync probe crash', requestId: 'r1', type: 'ERROR' },
            {
                phase: 'starting',
                requestId: 'p1',
                type: 'STATUS',
                version: '0.1.0'
            },
            { message: 'async probe crash', requestId: 'r2', type: 'ERROR' },
            {
                phase: 'ready',
                requestId: 'p2',
                type: 'STATUS',
                version: '0.1.0'
            },
            { report: REPORT, requestId: 'r3', type: 'CAPABILITIES' }
        ]);
        expect(screen.clearCalls()).toBe(3);
        expect(screen.statuses.slice(-2)).toEqual([
            'Probing this device',
            'Ready'
        ]);

        cast.deliver({
            data: { requestId: 'r4', type: 'PROBE' },
            senderId: 's2'
        });
        expect(attempt).toBe(3);
        expect(cast.sent.slice(-1)[0]?.message).toEqual({
            report: REPORT,
            requestId: 'r4',
            type: 'CAPABILITIES'
        });
    });

    test('caps concurrent PROBE waiters at 16, releases all waiter slots across rejected and resolved batches and serves cached replies afterwards', async () => {
        expect(MAX_PROBE_WAITERS).toBe(16);

        const batches = [createDeferredProbe(), createDeferredProbe()];
        let batchIndex = 0;
        const { cast } = setup({
            runProbe: async (onSection, signal) => {
                const current = batches[batchIndex];

                batchIndex += 1;

                if (current === undefined) {
                    throw new Error('unexpected extra probe run');
                }

                return current.runner(onSection, signal);
            }
        });

        for (let index = 1; index <= MAX_PROBE_WAITERS; index += 1) {
            cast.deliver({
                data: { requestId: `f${String(index)}`, type: 'PROBE' },
                senderId: 's1'
            });
        }

        cast.deliver({
            data: { requestId: 'overflow', type: 'PROBE' },
            senderId: 's2'
        });

        expect(cast.sent).toEqual([
            {
                message: {
                    message: 'too many pending probe requests',
                    requestId: 'overflow',
                    type: 'ERROR'
                },
                namespace: DISH_NAMESPACE,
                senderId: 's2'
            }
        ]);

        await flush();
        batches[0]?.reject(new Error('batch failed'));
        await flush();

        expect(cast.sent).toHaveLength(MAX_PROBE_WAITERS + 1);
        expect(
            cast.sent
                .slice(1)
                .every(
                    (entry) =>
                        entry.message.type === 'ERROR' &&
                        entry.message.message === 'batch failed'
                )
        ).toBe(true);

        const afterFirstBatch = cast.sent.length;

        for (let index = 1; index <= MAX_PROBE_WAITERS; index += 1) {
            cast.deliver({
                data: { requestId: `r${String(index)}`, type: 'PROBE' },
                senderId: 's1'
            });
        }

        cast.deliver({
            data: { requestId: 'overflow-2', type: 'PROBE' },
            senderId: 's2'
        });

        expect(cast.sent[afterFirstBatch]?.message).toEqual({
            message: 'too many pending probe requests',
            requestId: 'overflow-2',
            type: 'ERROR'
        });

        await flush();
        batches[1]?.resolve(REPORT);
        await flush();

        expect(cast.sent).toHaveLength(afterFirstBatch + MAX_PROBE_WAITERS + 1);
        expect(
            cast.sent
                .slice(afterFirstBatch + 1)
                .every((entry) => entry.message.type === 'CAPABILITIES')
        ).toBe(true);

        cast.deliver({
            data: { requestId: 'after-batches', type: 'PROBE' },
            senderId: 's1'
        });

        expect(batchIndex).toBe(2);
        expect(cast.sent.slice(-1)[0]?.message).toEqual({
            report: REPORT,
            requestId: 'after-batches',
            type: 'CAPABILITIES'
        });
    });

    test('cancels in-flight probe on STOP, SHUTDOWN or shutdown(), suppresses late rows and sends no post-shutdown messages', async () => {
        const deferredStop = createDeferredProbe();
        const stopCase = setup({ runProbe: deferredStop.runner });

        stopCase.cast.deliver({
            data: { requestId: 'p1', type: 'PROBE' },
            senderId: 's1'
        });
        await flush();

        let stopCancelled = false;

        deferredStop.signals[0]?.onCancel(() => {
            stopCancelled = true;
        });

        const statusesBeforeStop = [...stopCase.screen.statuses];

        stopCase.cast.deliver({ data: { type: 'STOP' }, senderId: 's1' });
        expect(stopCancelled).toBe(true);
        expect(deferredStop.signals[0]?.isCancelled()).toBe(true);

        deferredStop.emitSection('screen', { ok: true, value: 'late' });
        deferredStop.resolve(REPORT);
        await flush();

        expect(stopCase.screen.rows).toEqual([]);
        expect(stopCase.screen.statuses).toEqual(statusesBeforeStop);
        expect(stopCase.cast.sent).toEqual([]);
        expect(stopCase.cast.stopCalls()).toBe(1);

        const deferredShutdown = createDeferredProbe();
        const shutdownCase = setup({ runProbe: deferredShutdown.runner });

        shutdownCase.cast.deliver({
            data: { requestId: 'p2', type: 'PROBE' },
            senderId: 's1'
        });
        await flush();
        shutdownCase.cast.emitShutdown();
        expect(deferredShutdown.signals[0]?.isCancelled()).toBe(true);
        deferredShutdown.reject(new Error('probe cancelled'));
        await flush();

        expect(shutdownCase.cast.sent).toEqual([]);
        expect(shutdownCase.cast.stopCalls()).toBe(0);

        let syncStopProbeCalls = 0;
        const syncStopCase = setup({
            runProbe: async () => {
                syncStopProbeCalls += 1;

                return Promise.resolve(REPORT);
            }
        });

        syncStopCase.cast.deliver({
            data: { requestId: 'p3', type: 'PROBE' },
            senderId: 's1'
        });
        syncStopCase.receiver.shutdown();
        await flush();

        expect(syncStopProbeCalls).toBe(0);
        expect(syncStopCase.screen.clearCalls()).toBe(0);
        expect(syncStopCase.screen.statuses).toEqual(['Starting']);
        expect(syncStopCase.cast.sent).toEqual([]);
        expect(syncStopCase.screen.rows).toEqual([]);
    });

    test('swallows sendCustomMessage throws on PING, invalid commands and PROBE without spurious errors', async () => {
        const { cast } = setup();

        cast.setSendThrows(new Error('sender gone'));
        expect(() => {
            cast.deliver({
                data: { requestId: 'ping1', type: 'PING' },
                senderId: 's1'
            });
        }).not.toThrow();
        expect(() => {
            cast.deliver({
                data: { requestId: 'bad1', type: 'PLAY' },
                senderId: 's1'
            });
        }).not.toThrow();
        cast.deliver({
            data: { requestId: 'pr1', type: 'PROBE' },
            senderId: 's1'
        });
        await flush();

        expect(cast.sent.map((entry) => entry.message.type)).toEqual([
            'STATUS',
            'ERROR',
            'CAPABILITIES'
        ]);

        cast.setSendThrows(undefined);
        cast.deliver({
            data: { requestId: 'pr2', type: 'PROBE' },
            senderId: 's2'
        });
        await flush();

        expect(cast.sent).toHaveLength(4);
        expect(cast.sent[3]?.message).toEqual({
            report: REPORT,
            requestId: 'pr2',
            type: 'CAPABILITIES'
        });
    });

    test('isolates failing cleanups across shutdown, stopApplication and start errors and ignores late callbacks after stop', () => {
        const buildFailingCleanupCase = (
            onStart?: () => void
        ): {
            readonly callbacks: () => CastSystemCallbacks | null;
            readonly messageListener: () =>
                ((message: CastCustomMessage) => void) | null;
            readonly receiver: ReturnType<typeof createReceiver>;
            readonly screen: ReturnType<typeof createFakeRenderer>;
            readonly sent: unknown[];
            readonly stopCalls: () => number;
            readonly systemCleaned: () => number;
            readonly timers: ReturnType<typeof createFakeTimers>;
        } => {
            const screen = createFakeRenderer();
            const timers = createFakeTimers();
            const sent: unknown[] = [];
            let messageListener: ((message: CastCustomMessage) => void) | null =
                null;
            let stopCalls = 0;
            let systemCallbacks: CastSystemCallbacks | null = null;
            let systemCleaned = 0;
            const castRuntime: CastRuntimePort = {
                addCustomMessageListener: (_namespace, listener) => {
                    messageListener = listener;

                    return (): void => {
                        throw new Error('remove custom failed');
                    };
                },
                sendCustomMessage: (_namespace, _senderId, message): void => {
                    sent.push(message);
                },
                start: (): void => {
                    onStart?.();
                },
                stopApplication: (): void => {
                    stopCalls += 1;
                },
                subscribeSystemEvents: (callbacks) => {
                    systemCallbacks = callbacks;

                    return (): void => {
                        systemCleaned += 1;
                    };
                }
            };
            const stream = createFakeStreamEngine();
            const overlay = createFakeOverlayRenderer();
            const receiver = createReceiver({
                castRuntime,
                now: () => 1000,
                overlay: overlay.overlay,
                renderer: screen.renderer,
                runProbe: async () => Promise.resolve(REPORT),
                streamEngine: stream.port,
                timers: timers.port,
                version: '0.1.0'
            });

            return {
                callbacks: () => systemCallbacks,
                messageListener: () => messageListener,
                receiver,
                screen,
                sent,
                stopCalls: () => stopCalls,
                systemCleaned: () => systemCleaned,
                timers
            };
        };

        const stopCase = buildFailingCleanupCase();

        stopCase.receiver.start();
        expect(() => {
            stopCase.messageListener()?.({
                data: { type: 'STOP' },
                senderId: 's1'
            });
        }).not.toThrow();
        expect(stopCase.systemCleaned()).toBe(1);
        expect(stopCase.stopCalls()).toBe(1);

        stopCase.messageListener()?.({
            data: { requestId: 'late-ping', type: 'PING' },
            senderId: 's1'
        });
        stopCase.callbacks()?.onReady(0);
        stopCase.callbacks()?.onSenderConnected();
        stopCase.callbacks()?.onSenderDisconnected({
            reason: 'requested',
            remainingSenders: 0,
            senderId: 's1'
        });

        expect(stopCase.sent).toEqual([]);
        expect(stopCase.screen.statuses).toEqual(['Starting']);
        expect(stopCase.timers.pending()).toBe(0);
        expect(stopCase.stopCalls()).toBe(1);

        const startFailure = buildFailingCleanupCase((): never => {
            throw new Error('caf start failed');
        });

        expect(() => {
            startFailure.receiver.start();
        }).toThrow('caf start failed');
        expect(startFailure.systemCleaned()).toBe(1);
        expect(startFailure.stopCalls()).toBe(0);

        const shutdownCase = buildFailingCleanupCase();

        shutdownCase.receiver.start();
        expect(() => {
            shutdownCase.receiver.shutdown();
        }).not.toThrow();
        expect(shutdownCase.systemCleaned()).toBe(1);
        expect(shutdownCase.stopCalls()).toBe(0);
    });

    test('stops once on STOP without sending a reply and ignores stale stopApplication after shutdown', () => {
        const capturedTasks: (() => void)[] = [];
        const leakyTimers: TimerPort = {
            clear: (): void => undefined,
            schedule: (task): number => {
                capturedTasks.push(task);

                return capturedTasks.length;
            }
        };
        const { cast, receiver } = setup({ timers: leakyTimers });

        cast.emitReady(0);
        receiver.shutdown();
        receiver.shutdown();
        capturedTasks[0]?.();

        expect(cast.stopCalls()).toBe(0);
        expect(cast.listenerCount()).toBe(0);

        const stopRun = setup();

        stopRun.cast.deliver({ data: { type: 'STOP' }, senderId: 's1' });
        stopRun.receiver.shutdown();

        expect(stopRun.cast.sent).toEqual([]);
        expect(stopRun.cast.stopCalls()).toBe(1);
        expect(stopRun.cast.listenerCount()).toBe(0);
    });

    test('manages sender presence, exact 30_000 ms grace period and consecutive grace timer replacement', () => {
        const immediate = setup();

        immediate.cast.emitReady(1);
        immediate.cast.emitSenderDisconnected({
            reason: 'requested',
            remainingSenders: 0,
            senderId: 's1'
        });
        expect(immediate.cast.stopCalls()).toBe(1);

        const stays = setup();

        stays.cast.emitReady(2);
        stays.cast.emitSenderDisconnected({
            reason: 'other',
            remainingSenders: 1,
            senderId: 's2'
        });
        expect(stays.timers.pending()).toBe(0);
        expect(stays.cast.stopCalls()).toBe(0);

        const grace = setup();

        grace.cast.emitReady(0);
        expect(grace.timers.pending()).toBe(1);
        expect(grace.timers.pendingDelays()).toEqual([SENDER_GRACE_MS]);
        expect(grace.timers.scheduledDelays).toEqual([30_000]);

        grace.cast.emitSenderDisconnected({
            reason: 'other',
            remainingSenders: 0,
            senderId: 's1'
        });
        expect(grace.timers.pending()).toBe(1);
        expect(grace.timers.pendingDelays()).toEqual([30_000]);
        expect(grace.timers.scheduledDelays).toEqual([30_000, 30_000]);

        grace.timers.fireAll();
        expect(grace.cast.stopCalls()).toBe(1);
        expect(grace.cast.listenerCount()).toBe(0);

        const reconnected = setup();

        reconnected.cast.emitReady(0);
        expect(reconnected.timers.pending()).toBe(1);
        reconnected.cast.emitSenderConnected();
        reconnected.cast.emitSenderConnected();
        expect(reconnected.timers.pending()).toBe(0);
        expect(reconnected.cast.stopCalls()).toBe(0);

        const shutdown = setup();

        shutdown.cast.emitReady(0);
        shutdown.cast.emitShutdown();
        expect(shutdown.timers.pending()).toBe(0);
        expect(shutdown.cast.listenerCount()).toBe(0);
        expect(shutdown.cast.stopCalls()).toBe(0);
    });

    test('coordinates STREAM_START, ICE trickle, ANSWER, rendering visibility, STATS and STREAM_STOP', async () => {
        const { cast, screen, stream } = setup({
            streamOptions: {
                onGetMetrics: async () =>
                    Promise.resolve(
                        Object.freeze({
                            metrics: {
                                audioArrivalE2eP50Ms: null,
                                audioChannels: null,
                                audioCodec: null,
                                audioConcealedSamples: null,
                                audioDecodeP50Ms: null,
                                audioError: null,
                                audioFramesDecoded: 0,
                                audioFramesDropped: 0,
                                audioJbDelayMs: null,
                                audioJbMinDelayMs: null,
                                audioOutputLatencyMs: null,
                                audioPacketsLost: null,
                                audioPacketsReceived: null,
                                audioPlayoutDelayMs: null,
                                audioRender: null,
                                codec: 'video/H264',
                                decodeMs: 1.5,
                                e2eMinMs: 10.1,
                                e2eP50Ms: 12.3,
                                e2eP95Ms: 15.2,
                                fps: 60,
                                frameHeight: 1080,
                                framesDecoded: 120,
                                framesDropped: 0,
                                framesReceived: 120,
                                frameWidth: 1920,
                                jbDelayMs: 4.2,
                                playbackDropped: 0,
                                playbackTotal: 120,
                                presE2eP50Ms: 8.4,
                                processingDelayMs: 2.1,
                                rafFps: 60,
                                rttMs: 0.8,
                                rvfcFps: 60,
                                rxInternalMs: 6.1
                            },
                            mode: 'webrtc-media',
                            sessionId: 's-1',
                            state: 'connected'
                        })
                    )
            }
        });

        cast.emitReady(1);
        cast.deliver({
            data: {
                audio: true,
                audioRender: 'webaudio',
                hintMs: 0,
                mode: 'webrtc-media',
                requestId: 'start-1',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();

        expect(stream.starts).toHaveLength(1);
        expect(stream.starts[0]?.audioRender).toBe('webaudio');
        expect(cast.sent[0]?.message).toEqual({
            requestId: 'start-1',
            sdp: 'v=0\r\n;offer-s-1',
            sessionId: 's-1',
            type: 'STREAM_OFFER'
        });

        stream.starts[0]?.onIceCandidate({
            candidate: 'candidate:1 1 UDP 1 192.0.2.1 5000 typ host',
            sdpMid: '0',
            sdpMLineIndex: 0,
            sessionId: 's-1',
            type: 'STREAM_ICE'
        });
        stream.starts[0]?.onIceCandidate({
            candidate: null,
            sessionId: 's-1',
            type: 'STREAM_ICE'
        });
        stream.starts[0]?.onRendering();

        expect(screen.hiddenStates).toEqual([false, true]);
        expect(cast.sent[1]?.message).toEqual({
            candidate: 'candidate:1 1 UDP 1 192.0.2.1 5000 typ host',
            sdpMid: '0',
            sdpMLineIndex: 0,
            sessionId: 's-1',
            type: 'STREAM_ICE'
        });
        expect(cast.sent[2]?.message).toEqual({
            candidate: null,
            sessionId: 's-1',
            type: 'STREAM_ICE'
        });

        cast.deliver({
            data: { requestId: 'p1', type: 'PING' },
            senderId: 's1'
        });
        expect(cast.sent[3]?.message).toEqual({
            phase: 'streaming',
            requestId: 'p1',
            type: 'STATUS',
            version: '0.1.0'
        });

        cast.deliver({
            data: {
                requestId: 'ans-1',
                sdp: 'v=0\r\n;answer',
                sessionId: 's-1',
                type: 'STREAM_ANSWER'
            },
            senderId: 's1'
        });
        cast.deliver({
            data: {
                candidate: 'candidate:2 1 UDP 1 192.0.2.2 5001 typ host',
                requestId: 'ice-1',
                sdpMid: '0',
                sdpMLineIndex: 0,
                sessionId: 's-1',
                type: 'STREAM_ICE'
            },
            senderId: 's1'
        });
        cast.deliver({
            data: {
                candidate: null,
                sessionId: 's-1',
                type: 'STREAM_ICE'
            },
            senderId: 's1'
        });
        cast.deliver({
            data: { requestId: 'stats-1', type: 'STREAM_STATS' },
            senderId: 's2'
        });
        await flush();

        expect(stream.answers).toEqual([
            { sdp: 'v=0\r\n;answer', sessionId: 's-1' }
        ]);
        expect(stream.ice).toHaveLength(2);
        expect(cast.sent[4]?.message).toEqual({
            requestId: 'ans-1',
            sessionId: 's-1',
            type: 'STREAM_ACK'
        });
        expect(cast.sent[5]?.message).toEqual({
            requestId: 'ice-1',
            sessionId: 's-1',
            type: 'STREAM_ACK'
        });
        expect(cast.sent[6]?.message.type).toBe('STREAM_METRICS');
        expect(Object.isFrozen(cast.sent[6]?.message)).toBe(true);

        cast.deliver({
            data: { requestId: 'stop-1', type: 'STREAM_STOP' },
            senderId: 's1'
        });
        expect(stream.stopCalls()).toBe(1);
        expect(screen.hiddenStates.slice(-1)).toEqual([false]);
        expect(cast.sent[7]?.message).toEqual({
            phase: 'ready',
            requestId: 'stop-1',
            type: 'STATUS',
            version: '0.1.0'
        });
    });

    test('enforces bound sender ownership, supports same-sender restart and tears down on bound sender disconnect', async () => {
        const { cast, screen, stream } = setup();

        cast.deliver({
            data: {
                mode: 'webcodecs-dc',
                render: '2d',
                requestId: 'start-a',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();

        cast.emitReady(2);
        expect(screen.statuses.slice(-1)).toEqual(['Starting stream']);

        cast.deliver({
            data: {
                mode: 'webrtc-media',
                requestId: 'hijack-start',
                type: 'STREAM_START'
            },
            senderId: 's2'
        });
        cast.deliver({
            data: {
                requestId: 'hijack-ans',
                sdp: 'v=0',
                sessionId: 's-1',
                type: 'STREAM_ANSWER'
            },
            senderId: 's2'
        });
        cast.deliver({
            data: {
                candidate: null,
                requestId: 'hijack-ice',
                sessionId: 's-1',
                type: 'STREAM_ICE'
            },
            senderId: 's2'
        });
        cast.deliver({
            data: { requestId: 'hijack-stop', type: 'STREAM_STOP' },
            senderId: 's2'
        });
        await flush();

        expect(cast.sent.slice(1).map((entry) => entry.message)).toEqual([
            {
                message: 'stream is owned by another sender',
                requestId: 'hijack-start',
                type: 'ERROR'
            },
            {
                message: 'stream is owned by another sender',
                requestId: 'hijack-ans',
                type: 'ERROR'
            },
            {
                message: 'stream is owned by another sender',
                requestId: 'hijack-ice',
                type: 'ERROR'
            },
            {
                message: 'stream is owned by another sender',
                requestId: 'hijack-stop',
                type: 'ERROR'
            }
        ]);

        cast.deliver({
            data: {
                mode: 'webcodecs-dc',
                render: 'webgl2',
                requestId: 'restart-s1',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();

        expect(cast.sent.slice(-1)[0]?.message).toEqual({
            requestId: 'restart-s1',
            sdp: 'v=0\r\n;offer-s-2',
            sessionId: 's-2',
            type: 'STREAM_OFFER'
        });

        const deferredProbe = createDeferredProbe();
        const midProbeStop = setup({ runProbe: deferredProbe.runner });

        midProbeStop.cast.emitReady(1);
        midProbeStop.cast.deliver({
            data: {
                mode: 'webrtc-media',
                requestId: 'mp-start',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();
        midProbeStop.cast.deliver({
            data: { requestId: 'mp-probe', type: 'PROBE' },
            senderId: 's1'
        });
        await flush();
        midProbeStop.cast.deliver({
            data: { requestId: 'mp-stop', type: 'STREAM_STOP' },
            senderId: 's1'
        });
        expect(midProbeStop.screen.statuses.slice(-1)).toEqual([
            'Probing this device'
        ]);
        deferredProbe.resolve(REPORT);
        await flush();
        expect(midProbeStop.screen.statuses.slice(-1)).toEqual(['Ready']);

        cast.deliver({
            data: { requestId: 'pr1', type: 'PROBE' },
            senderId: 's1'
        });
        await flush();
        expect(screen.statuses.slice(-1)).toEqual(['Streaming']);

        cast.emitSenderDisconnected({
            reason: 'other',
            remainingSenders: 1,
            senderId: 's2'
        });
        expect(stream.stopCalls()).toBe(0);

        cast.emitSenderDisconnected({
            reason: 'other',
            remainingSenders: 1,
            senderId: 's1'
        });
        expect(stream.stopCalls()).toBe(1);
        expect(screen.statuses.slice(-1)).toEqual(['Ready']);

        cast.deliver({
            data: {
                mode: 'webrtc-media',
                requestId: 's2-after-disconnect',
                type: 'STREAM_START'
            },
            senderId: 's2'
        });
        await flush();
        expect(cast.sent.slice(-1)[0]?.message).toEqual({
            requestId: 's2-after-disconnect',
            sdp: 'v=0\r\n;offer-s-4',
            sessionId: 's-4',
            type: 'STREAM_OFFER'
        });

        cast.emitSenderDisconnected({
            reason: 'other',
            remainingSenders: 0,
            senderId: null
        });
        expect(stream.stopCalls()).toBe(2);
    });

    test('handles inactive sessions, stream engine failures, throwing stop and pre-ready STREAM_STOP', async () => {
        const { cast, screen } = setup({
            streamOptions: {
                onAddIce: async () => Promise.reject(new Error('bad ice')),
                onApplyAnswer: async () =>
                    Promise.reject(new Error('bad answer')),
                onGetMetrics: async () =>
                    Promise.reject(new Error('stats crash')),
                onStop: () => {
                    throw new Error('stop crash');
                }
            }
        });

        cast.deliver({
            data: { requestId: 'stop-idle', type: 'STREAM_STOP' },
            senderId: 's1'
        });
        expect(cast.sent[0]?.message).toEqual({
            phase: 'starting',
            requestId: 'stop-idle',
            type: 'STATUS',
            version: '0.1.0'
        });

        cast.deliver({
            data: {
                requestId: 'ans-none',
                sdp: 'v=0',
                sessionId: 's-99',
                type: 'STREAM_ANSWER'
            },
            senderId: 's1'
        });
        cast.deliver({
            data: {
                candidate: null,
                requestId: 'ice-none',
                sessionId: 's-99',
                type: 'STREAM_ICE'
            },
            senderId: 's1'
        });
        cast.deliver({
            data: { requestId: 'stats-err', type: 'STREAM_STATS' },
            senderId: 's1'
        });
        await flush();

        expect(cast.sent.slice(1).map((entry) => entry.message)).toEqual([
            {
                message: 'unknown or inactive stream session',
                requestId: 'ans-none',
                type: 'ERROR'
            },
            {
                message: 'unknown or inactive stream session',
                requestId: 'ice-none',
                type: 'ERROR'
            },
            {
                message: 'stats crash',
                requestId: 'stats-err',
                type: 'ERROR'
            }
        ]);

        cast.deliver({
            data: {
                mode: 'webrtc-media',
                requestId: 'start-ok',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();

        cast.deliver({
            data: {
                requestId: 'ans-fail',
                sdp: 'v=0',
                sessionId: 's-2',
                type: 'STREAM_ANSWER'
            },
            senderId: 's1'
        });
        cast.deliver({
            data: {
                candidate: null,
                requestId: 'ice-fail',
                sessionId: 's-2',
                type: 'STREAM_ICE'
            },
            senderId: 's1'
        });
        await flush();

        expect(cast.sent.slice(-2).map((entry) => entry.message)).toEqual([
            { message: 'bad answer', requestId: 'ans-fail', type: 'ERROR' },
            { message: 'bad ice', requestId: 'ice-fail', type: 'ERROR' }
        ]);

        const failingStart = setup({
            streamOptions: {
                onStart: async () => Promise.reject(new Error('no decoder'))
            }
        });

        failingStart.cast.emitReady(1);
        failingStart.cast.deliver({
            data: {
                mode: 'webcodecs-dc',
                requestId: 'start-fail',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();

        expect(failingStart.cast.sent).toEqual([
            {
                message: {
                    message: 'no decoder',
                    requestId: 'start-fail',
                    type: 'ERROR'
                },
                namespace: DISH_NAMESPACE,
                senderId: 's1'
            }
        ]);
        expect(failingStart.screen.statuses.slice(-1)).toEqual(['Ready']);
        expect(screen.statuses.length).toBeGreaterThan(0);
    });

    test('suppresses stale async callbacks and replies when stream is stopped or receiver shuts down mid-flight', async () => {
        const hooks: {
            rejectAnswer: ((error: unknown) => void) | null;
            rejectIce: ((error: unknown) => void) | null;
            rejectStart: ((error: unknown) => void) | null;
            rejectStats: ((error: unknown) => void) | null;
            resolveAnswer: (() => void) | null;
            resolveIce: (() => void) | null;
            resolveStart:
                ((value: { sdp: string; sessionId: string }) => void) | null;
            resolveStats: (() => void) | null;
        } = {
            rejectAnswer: null,
            rejectIce: null,
            rejectStart: null,
            rejectStats: null,
            resolveAnswer: null,
            resolveIce: null,
            resolveStart: null,
            resolveStats: null
        };

        const first = setup({
            streamOptions: {
                onStart: async () =>
                    new Promise((resolve) => {
                        hooks.resolveStart = resolve;
                    })
            }
        });

        first.cast.deliver({
            data: {
                mode: 'webrtc-media',
                requestId: 'r1',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        first.cast.deliver({
            data: { requestId: 'st1', type: 'STREAM_STOP' },
            senderId: 's1'
        });
        first.stream.starts[0]?.onIceCandidate({
            candidate: null,
            sessionId: 's-1',
            type: 'STREAM_ICE'
        });
        first.stream.starts[0]?.onRendering();
        hooks.resolveStart?.({ sdp: 'v=0', sessionId: 's-1' });
        await flush();

        expect(first.cast.sent).toHaveLength(1);
        expect(first.cast.sent[0]?.message.type).toBe('STATUS');

        const second = setup({
            streamOptions: {
                onStart: async () =>
                    new Promise((_resolve, reject) => {
                        hooks.rejectStart = reject;
                    })
            }
        });

        second.cast.deliver({
            data: {
                mode: 'webrtc-media',
                requestId: 'r2',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        second.receiver.shutdown();
        hooks.rejectStart?.(new Error('late start error'));
        await flush();
        expect(second.cast.sent).toEqual([]);

        const third = setup({
            streamOptions: {
                onAddIce: async () =>
                    new Promise((resolve) => {
                        hooks.resolveIce = resolve;
                    }),
                onApplyAnswer: async () =>
                    new Promise((resolve) => {
                        hooks.resolveAnswer = resolve;
                    }),
                onGetMetrics: async () =>
                    new Promise((resolve) => {
                        hooks.resolveStats = (): void => {
                            resolve({
                                metrics: null,
                                mode: null,
                                sessionId: null,
                                state: 'idle'
                            });
                        };
                    })
            }
        });

        third.cast.deliver({
            data: {
                mode: 'webrtc-media',
                requestId: 'r3',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();
        third.cast.deliver({
            data: {
                requestId: 'a3',
                sdp: 'v=0',
                sessionId: 's-1',
                type: 'STREAM_ANSWER'
            },
            senderId: 's1'
        });
        third.cast.deliver({
            data: {
                candidate: null,
                requestId: 'i3',
                sessionId: 's-1',
                type: 'STREAM_ICE'
            },
            senderId: 's1'
        });
        third.cast.deliver({
            data: { requestId: 'm3', type: 'STREAM_STATS' },
            senderId: 's1'
        });
        third.receiver.shutdown();
        hooks.resolveAnswer?.();
        hooks.resolveIce?.();
        hooks.resolveStats?.();
        await flush();
        expect(third.cast.sent).toHaveLength(1);

        const fourth = setup({
            streamOptions: {
                onAddIce: async () =>
                    new Promise((_resolve, reject) => {
                        hooks.rejectIce = reject;
                    }),
                onApplyAnswer: async () =>
                    new Promise((_resolve, reject) => {
                        hooks.rejectAnswer = reject;
                    }),
                onGetMetrics: async () =>
                    new Promise((_resolve, reject) => {
                        hooks.rejectStats = reject;
                    })
            }
        });

        fourth.cast.deliver({
            data: {
                mode: 'webrtc-media',
                requestId: 'r4',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();
        fourth.cast.deliver({
            data: {
                requestId: 'a4',
                sdp: 'v=0',
                sessionId: 's-1',
                type: 'STREAM_ANSWER'
            },
            senderId: 's1'
        });
        fourth.cast.deliver({
            data: {
                candidate: null,
                requestId: 'i4',
                sessionId: 's-1',
                type: 'STREAM_ICE'
            },
            senderId: 's1'
        });
        fourth.cast.deliver({
            data: { requestId: 'm4', type: 'STREAM_STATS' },
            senderId: 's1'
        });
        fourth.receiver.shutdown();
        hooks.rejectAnswer?.(new Error('late answer'));
        hooks.rejectIce?.(new Error('late ice'));
        hooks.rejectStats?.(new Error('late stats'));
        await flush();
        expect(fourth.cast.sent).toHaveLength(1);
    });

    test('forwards unorderedVideo and generation-guarded STREAM_KEYFRAME requests', async () => {
        const { cast, stream } = setup();

        cast.deliver({
            data: {
                mode: 'webcodecs-dc',
                render: 'auto',
                requestId: 's-kf-1',
                type: 'STREAM_START',
                unorderedVideo: true
            },
            senderId: 's1'
        });
        await flush();

        expect(stream.starts[0]?.unorderedVideo).toBe(true);
        expect(stream.starts[0]?.render).toBe('auto');

        stream.starts[0]?.onKeyframeRequest({
            frameId: 42,
            reason: 'reassembly-timeout',
            sessionId: 's-1',
            type: 'STREAM_KEYFRAME'
        });

        expect(cast.sent.slice(-1)[0]).toEqual({
            message: {
                frameId: 42,
                reason: 'reassembly-timeout',
                sessionId: 's-1',
                type: 'STREAM_KEYFRAME'
            },
            namespace: DISH_NAMESPACE,
            senderId: 's1'
        });

        // Restart stream -> stale generation keyframe request is suppressed.
        cast.deliver({
            data: {
                mode: 'webcodecs-dc',
                requestId: 's-kf-2',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();

        const sentBeforeStale = cast.sent.length;

        stream.starts[0]?.onKeyframeRequest({
            frameId: 99,
            reason: 'decoder-error',
            sessionId: 's-1',
            type: 'STREAM_KEYFRAME'
        });
        expect(cast.sent).toHaveLength(sentBeforeStale);
    });

    test('manages intro and pinned overlay HUD lifecycles, auto-stop, cleanup and getMetrics errors', async () => {
        let shouldRejectMetrics = false;
        const { advanceNow, cast, overlay, receiver, stream, timers } = setup({
            streamOptions: {
                onGetMetrics: async () => {
                    if (shouldRejectMetrics) {
                        return Promise.reject(new Error('metrics transient'));
                    }

                    return Promise.resolve(
                        Object.freeze({
                            metrics: null,
                            mode: 'webcodecs-dc',
                            sessionId: 's-1',
                            state: 'connected'
                        })
                    );
                }
            }
        });

        // Intro mode: renders visible, retries after transient error, fades, then auto-stops at 9.2s.
        cast.deliver({
            data: {
                mode: 'webcodecs-dc',
                overlay: 'intro',
                requestId: 'ov-intro',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();

        stream.starts[0]?.onRendering();
        await flush();

        expect(overlay.rendered).toHaveLength(1);
        expect(overlay.rendered[0]?.phase).toBe('visible');
        expect(timers.pendingDelays()).toEqual([OVERLAY_REFRESH_MS]);

        // Transient getMetrics rejection while intro still active keeps polling alive.
        shouldRejectMetrics = true;
        advanceNow(500);
        timers.fireAll();
        await flush();
        expect(timers.pending()).toBe(1);

        // Next tick succeeds at fading window (8000ms).
        shouldRejectMetrics = false;
        advanceNow(OVERLAY_INTRO_HOLD_MS - 500);
        timers.fireAll();
        await flush();
        expect(overlay.rendered.slice(-1)[0]?.phase).toBe('fading');
        expect(timers.pending()).toBe(1);

        // Past hold + fade (9200ms) -> renders hidden and stops polling automatically.
        advanceNow(OVERLAY_INTRO_FADE_MS);
        timers.fireAll();
        await flush();
        expect(overlay.rendered.slice(-1)[0]?.phase).toBe('hidden');
        expect(timers.pending()).toBe(0);

        // Intro error after expiry stops rescheduling cleanly.
        shouldRejectMetrics = true;
        cast.deliver({
            data: {
                mode: 'webcodecs-dc',
                overlay: 'intro',
                requestId: 'ov-intro-err',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();
        stream.starts[1]?.onRendering();
        advanceNow(OVERLAY_INTRO_HOLD_MS + OVERLAY_INTRO_FADE_MS);
        await flush();
        expect(timers.pending()).toBe(0);

        // Pinned mode stays alive across ticks and hides cleanly on STREAM_STOP and shutdown.
        shouldRejectMetrics = false;
        cast.deliver({
            data: {
                mode: 'webcodecs-dc',
                overlay: 'pinned',
                requestId: 'ov-pinned',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();

        const hidesBeforeRender = overlay.hideCalls();

        stream.starts[2]?.onRendering();
        await flush();
        expect(overlay.rendered.slice(-1)[0]?.phase).toBe('visible');
        expect(timers.pending()).toBe(1);

        advanceNow(60_000);
        timers.fireAll();
        await flush();
        expect(overlay.rendered.slice(-1)[0]?.phase).toBe('visible');
        expect(timers.pending()).toBe(1);

        cast.deliver({
            data: { requestId: 'ov-stop', type: 'STREAM_STOP' },
            senderId: 's1'
        });
        expect(timers.pending()).toBe(0);
        expect(overlay.hideCalls()).toBeGreaterThan(hidesBeforeRender);

        // Late getMetrics resolution after stop/shutdown does not render or reschedule.
        const deferredMetrics: { resolve: (() => void) | null } = {
            resolve: null
        };
        const lateCase = setup({
            streamOptions: {
                onGetMetrics: async () =>
                    new Promise((resolve) => {
                        deferredMetrics.resolve = (): void => {
                            resolve({
                                metrics: null,
                                mode: 'webcodecs-dc',
                                sessionId: 's-1',
                                state: 'connected'
                            });
                        };
                    })
            }
        });

        lateCase.cast.deliver({
            data: {
                mode: 'webcodecs-dc',
                overlay: 'pinned',
                requestId: 'ov-late',
                type: 'STREAM_START'
            },
            senderId: 's1'
        });
        await flush();
        lateCase.stream.starts[0]?.onRendering();
        lateCase.receiver.shutdown();
        deferredMetrics.resolve?.();
        await flush();
        expect(lateCase.overlay.rendered).toEqual([]);
        expect(lateCase.timers.pending()).toBe(0);
        expect(receiver).toBeDefined();
    });

    test('forwards dcAudio and videoSyncDelayMs on STREAM_START and handles STREAM_SYNC_DELAY with ownership and error guards', async () => {
        let shouldThrow = false;
        const { cast, stream } = setup({
            streamOptions: {
                onSetSyncDelay: (): void => {
                    if (shouldThrow) {
                        throw new Error('sync update failed');
                    }
                }
            }
        });

        cast.emitReady(1);

        // Idle STREAM_SYNC_DELAY returns inactive session error.
        cast.deliver({
            data: {
                requestId: 'sync-idle',
                type: 'STREAM_SYNC_DELAY',
                videoSyncDelayMs: 40
            },
            senderId: 's1'
        });
        expect(cast.sent.slice(-1)[0]?.message).toEqual({
            message: 'unknown or inactive stream session',
            requestId: 'sync-idle',
            type: 'ERROR'
        });

        cast.deliver({
            data: {
                audio: true,
                dcAudio: true,
                mode: 'webrtc-media',
                requestId: 'start-hybrid',
                type: 'STREAM_START',
                videoSyncDelayMs: 50
            },
            senderId: 's1'
        });
        await flush();

        expect(stream.starts[0]?.dcAudio).toBe(true);
        expect(stream.starts[0]?.videoSyncDelayMs).toBe(50);

        // Non-owner sender is refused.
        cast.deliver({
            data: {
                requestId: 'sync-hijack',
                type: 'STREAM_SYNC_DELAY',
                videoSyncDelayMs: 80
            },
            senderId: 's2'
        });
        expect(cast.sent.slice(-1)[0]?.message).toEqual({
            message: 'stream is owned by another sender',
            requestId: 'sync-hijack',
            type: 'ERROR'
        });

        // Owner updates live sync delay and receives STREAM_ACK.
        cast.deliver({
            data: {
                requestId: 'sync-ok',
                type: 'STREAM_SYNC_DELAY',
                videoSyncDelayMs: 90
            },
            senderId: 's1'
        });
        expect(stream.syncDelays).toEqual([90]);
        expect(cast.sent.slice(-1)[0]?.message).toEqual({
            requestId: 'sync-ok',
            sessionId: 's-1',
            type: 'STREAM_ACK'
        });

        // Engine error replies with ERROR cleanly.
        shouldThrow = true;
        cast.deliver({
            data: {
                requestId: 'sync-err',
                type: 'STREAM_SYNC_DELAY',
                videoSyncDelayMs: 0
            },
            senderId: 's1'
        });
        expect(cast.sent.slice(-1)[0]?.message).toEqual({
            message: 'sync update failed',
            requestId: 'sync-err',
            type: 'ERROR'
        });
    });
});
