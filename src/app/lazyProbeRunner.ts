import type { CapabilityReport } from '../domain/report';
import type { ProbeCancelSignal, ProbeRunner } from '../probe/runProbe';
import { createLazyState, loadLazyResource } from './lazyStreamEngine';

export type ProbeRunnerLoader = () => Promise<ProbeRunner>;

/**
 * Race an in-flight load against an optional cancellation signal, always
 * unsubscribing the cancel listener.
 * @param pending - In-flight probe runner load.
 * @param signal - Optional cancellation signal.
 * @returns The loaded probe runner.
 */
async function awaitWithCancel(
    pending: Promise<ProbeRunner>,
    signal?: ProbeCancelSignal
): Promise<ProbeRunner> {
    if (signal === undefined) {
        return pending;
    }

    let unsubscribe: (() => void) | undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
        unsubscribe = signal.onCancel(() => {
            reject(new Error('probe cancelled'));
        });
    });

    try {
        return await Promise.race([pending, cancelled]);
    } finally {
        unsubscribe?.();
    }
}

/**
 * Observe a lazy load promise so a failure after caller cancellation never
 * surfaces as an unhandled rejection.
 * @param promise - In-flight loader promise.
 */
async function ignoreFailure(promise: Promise<unknown>): Promise<void> {
    try {
        await promise;
    } catch {
        // Handled by the caller or cleared for retry by loadLazyResource.
    }
}

/**
 * Create a ProbeRunner that loads the real runner on first demand (so Cast
 * cold launch never parses the probe bundle), shares one load across calls,
 * retries after a failed load and rejects with 'probe cancelled' when the
 * signal fires before the load completes.
 * @param load - Loader resolving the real probe runner (a dynamic import).
 * @returns Lazy ProbeRunner.
 */
export function createLazyProbeRunner(load: ProbeRunnerLoader): ProbeRunner {
    const state = createLazyState<ProbeRunner>();

    return async (
        onSection: Parameters<ProbeRunner>[0],
        signal?: ProbeCancelSignal
    ): Promise<CapabilityReport> => {
        if (signal?.isCancelled() === true) {
            throw new Error('probe cancelled');
        }

        const pending = loadLazyResource(state, load);

        void ignoreFailure(pending);

        const runner = await awaitWithCancel(pending, signal);

        return runner(onSection, signal);
    };
}
