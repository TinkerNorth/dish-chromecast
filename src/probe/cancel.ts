import type { ProbeCancelController, ProbeCancelSignal } from './types';

/**
 * Create a lightweight cancellation controller that works on every ES2021 /
 * Chrome 90 runtime without relying on DOM AbortController listeners.
 * @returns Frozen controller with cancel() and a subscribable signal.
 */
export function createProbeCancelController(): ProbeCancelController {
    let cancelled = false;
    const listeners = new Set<() => void>();
    const signal: ProbeCancelSignal = Object.freeze({
        isCancelled: (): boolean => cancelled,
        onCancel: (listener: () => void): (() => void) => {
            if (cancelled) {
                listener();
            } else {
                listeners.add(listener);
            }

            return (): void => {
                listeners.delete(listener);
            };
        }
    });

    return Object.freeze({
        cancel: (): void => {
            if (cancelled) {
                return;
            }

            cancelled = true;

            const pending = [...listeners];

            listeners.clear();

            for (const listener of pending) {
                try {
                    listener();
                } catch {
                    continue;
                }
            }
        },
        signal
    });
}
