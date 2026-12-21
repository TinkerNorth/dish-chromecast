import { describe, expect, test } from 'vitest';
import { createProbeCancelController } from '../../probe/cancel';
import type { ProbeRunner } from '../../probe/runProbe';
import { createLazyProbeRunner } from '../lazyProbeRunner';
import { flush, REPORT } from './receiver.helpers';

interface Deferred<T> {
    readonly promise: Promise<T>;
    readonly reject: (error: Error) => void;
    readonly resolve: (value: T) => void;
}

/**
 * Create a promise with externally controlled settlement.
 * @returns Promise plus its resolve and reject functions.
 */
function deferred<T>(): Deferred<T> {
    const settlers: {
        reject: (error: Error) => void;
        resolve: (value: T) => void;
    } = {
        reject: () => undefined,
        resolve: () => undefined
    };
    const promise = new Promise<T>((resolve, reject) => {
        settlers.resolve = resolve;
        settlers.reject = reject;
    });

    return { promise, reject: settlers.reject, resolve: settlers.resolve };
}

/**
 * Create a probe runner that records how it was called.
 * @returns The runner and its call log.
 */
function recordingRunner(): {
    readonly calls: Parameters<ProbeRunner>[];
    readonly runner: ProbeRunner;
} {
    const calls: Parameters<ProbeRunner>[] = [];

    return {
        calls,
        runner: async (onSection, signal): Promise<typeof REPORT> => {
            calls.push([onSection, signal]);

            return Promise.resolve(REPORT);
        }
    };
}

describe('createLazyProbeRunner', () => {
    test('loads the runner once on first demand and shares it across probes', async () => {
        const { calls, runner } = recordingRunner();
        let loads = 0;
        const probe = createLazyProbeRunner(async () => {
            loads += 1;

            return Promise.resolve(runner);
        });
        const onSection = (): void => undefined;
        const controller = createProbeCancelController();

        expect(loads).toBe(0);
        await expect(probe(onSection)).resolves.toBe(REPORT);
        await expect(probe(onSection, controller.signal)).resolves.toBe(REPORT);
        expect(loads).toBe(1);
        expect(calls).toEqual([
            [onSection, undefined],
            [onSection, controller.signal]
        ]);
    });

    test('shares one in-flight load between overlapping probes', async () => {
        const load = deferred<ProbeRunner>();
        let loads = 0;
        const probe = createLazyProbeRunner(async () => {
            loads += 1;

            return load.promise;
        });
        const first = probe(() => undefined);
        const second = probe(() => undefined);

        load.resolve(recordingRunner().runner);
        await expect(Promise.all([first, second])).resolves.toEqual([
            REPORT,
            REPORT
        ]);
        expect(loads).toBe(1);
    });

    test('retries the load after a failed load instead of caching the failure', async () => {
        const { runner } = recordingRunner();
        let loads = 0;
        const probe = createLazyProbeRunner(async () => {
            loads += 1;

            if (loads === 1) {
                throw new Error('chunk load failed');
            }

            return Promise.resolve(runner);
        });

        await expect(probe(() => undefined)).rejects.toThrow(
            'chunk load failed'
        );
        await flush();
        await expect(probe(() => undefined)).resolves.toBe(REPORT);
        expect(loads).toBe(2);
    });

    test('refuses an already cancelled probe without loading anything', async () => {
        let loads = 0;
        const probe = createLazyProbeRunner(async () => {
            loads += 1;

            return Promise.resolve(recordingRunner().runner);
        });
        const controller = createProbeCancelController();

        controller.cancel();
        await expect(probe(() => undefined, controller.signal)).rejects.toThrow(
            'probe cancelled'
        );
        expect(loads).toBe(0);
    });

    test('rejects a probe cancelled while loading, keeps the load and unsubscribes its listener', async () => {
        const load = deferred<ProbeRunner>();
        const { calls, runner } = recordingRunner();
        let loads = 0;
        const probe = createLazyProbeRunner(async () => {
            loads += 1;

            return load.promise;
        });
        const controller = createProbeCancelController();
        const cancelled = probe(() => undefined, controller.signal);

        controller.cancel();
        await expect(cancelled).rejects.toThrow('probe cancelled');

        load.resolve(runner);
        await expect(probe(() => undefined)).resolves.toBe(REPORT);
        expect(loads).toBe(1);
        expect(calls).toHaveLength(1);
    });

    test('never leaks an unhandled rejection when a load fails after its caller was cancelled', async () => {
        const load = deferred<ProbeRunner>();
        const probe = createLazyProbeRunner(async () => load.promise);
        const controller = createProbeCancelController();
        const cancelled = probe(() => undefined, controller.signal);

        controller.cancel();
        await expect(cancelled).rejects.toThrow('probe cancelled');
        load.reject(new Error('late chunk failure'));
        await flush();
    });
});
