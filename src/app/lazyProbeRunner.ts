import type { CapabilityReport } from '../domain/report';
import type { ProbeCancelSignal, ProbeRunner } from '../probe/runProbe';

export type ProbeRunnerLoader = () => Promise<ProbeRunner>;

interface LazyProbeState {
    pending: Promise<ProbeRunner> | null;
}

/**
 * Observe a load so a late failure never becomes an unhandled rejection, and
 * forget it so the next probe retries the load.
 * @param state - Lazy loader state.
 * @param pending - In-flight probe runner load.
 * @returns A promise that always resolves once the load settles.
 */
async function watchProbeLoad(
    state: LazyProbeState,
    pending: Promise<ProbeRunner>
): Promise<void> {
    try {
        await pending;
    } catch {
        state.pending = null;
    }
}

/**
 * Return the cached probe runner load, starting and watching it on first
 * demand.
 * @param state - Lazy loader state.
 * @param load - Probe runner loader.
 * @returns The probe runner load.
 */
async function getProbeRunner(
    state: LazyProbeState,
    load: ProbeRunnerLoader
): Promise<ProbeRunner> {
    if (state.pending !== null) {
        return state.pending;
    }

    const pending = load();

    state.pending = pending;
    void watchProbeLoad(state, pending);

    return pending;
}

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

    const unsubscribers: (() => void)[] = [];
    const cancelled = new Promise<never>((_resolve, reject) => {
        unsubscribers.push(
            signal.onCancel(() => {
                reject(new Error('probe cancelled'));
            })
        );
    });

    try {
        return await Promise.race([pending, cancelled]);
    } finally {
        for (const unsubscribe of unsubscribers) {
            unsubscribe();
        }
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
    const state: LazyProbeState = { pending: null };

    return async (
        onSection: Parameters<ProbeRunner>[0],
        signal?: ProbeCancelSignal
    ): Promise<CapabilityReport> => {
        if (signal?.isCancelled() === true) {
            throw new Error('probe cancelled');
        }

        const runner = await awaitWithCancel(
            getProbeRunner(state, load),
            signal
        );

        return runner(onSection, signal);
    };
}
