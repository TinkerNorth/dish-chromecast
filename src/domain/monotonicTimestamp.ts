export interface MonotonicTimestampAnchor {
    readonly next: (hostMs: number, fallbackStepUs: number) => number;
    readonly reset: () => void;
}

/**
 * Create a monotonic microsecond timestamp anchor derived from host monotonic
 * millisecond timestamps, clamping strictly increasing and falling back to an
 * explicit step duration when hostMs is non-finite or negative.
 * @returns Frozen MonotonicTimestampAnchor.
 */
export function createMonotonicTimestampAnchor(): MonotonicTimestampAnchor {
    let anchorHostMs: number | null = null;
    let lastTimestampUs = -1;

    return Object.freeze({
        next: (hostMs: number, fallbackStepUs: number): number => {
            let timestampUs: number;

            if (Number.isFinite(hostMs) && hostMs >= 0) {
                anchorHostMs ??= hostMs;

                const derivedUs = Math.round((hostMs - anchorHostMs) * 1000);

                timestampUs = Math.max(lastTimestampUs + 1, derivedUs);
            } else {
                const stepUs = Math.max(1, Math.round(fallbackStepUs));

                timestampUs =
                    lastTimestampUs < 0 ? 0 : lastTimestampUs + stepUs;
            }

            lastTimestampUs = timestampUs;

            return timestampUs;
        },
        reset: (): void => {
            anchorHostMs = null;
            lastTimestampUs = -1;
        }
    });
}
