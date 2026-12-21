import { expectDefined } from './report';

export interface PercentileSummary {
    readonly count: number;
    readonly max: number | null;
    readonly mean: number | null;
    readonly min: number | null;
    readonly p50: number | null;
    readonly p95: number | null;
}

export interface SampleWindow {
    readonly percentiles: () => PercentileSummary;
    readonly push: (value: number) => void;
    readonly reset: () => void;
}

export interface FpsWindow {
    readonly fps: (nowMs?: number) => number | null;
    readonly push: (timestampMs: number) => void;
    readonly reset: () => void;
}

/**
 * Round a finite number to fixed decimal places, or return null.
 * @param value - Candidate number or null.
 * @param decimals - Decimal precision (default 3).
 * @returns Rounded number or null.
 */
export function roundOrNull(value: number | null, decimals = 3): number | null {
    if (value === null || !Number.isFinite(value)) {
        return null;
    }

    const factor = 10 ** decimals;

    return Math.round(value * factor) / factor;
}

const EMPTY_PERCENTILES: PercentileSummary = Object.freeze({
    count: 0,
    max: null,
    mean: null,
    min: null,
    p50: null,
    p95: null
});

/**
 * Round a finite number to 3 decimal places without string formatting,
 * normalising negative zero to 0.
 * @param value - Finite number.
 * @returns Number rounded to 3 decimals.
 */
function round3(value: number): number {
    const rounded = Math.round(value * 1000) / 1000;

    return rounded === 0 ? 0 : rounded;
}

/**
 * Summarize a pre-sorted, non-empty array or Float64Array of finite numbers.
 * @param sorted - Ascending sorted finite samples.
 * @param sum - Sum of all samples in sorted.
 * @returns Frozen PercentileSummary rounded to 3 decimal places.
 */
function summarizeSorted(
    sorted: Float64Array | readonly number[],
    sum: number
): PercentileSummary {
    const length = sorted.length;
    const pick = (quantile: number): number => {
        const index = Math.floor(quantile * (length - 1));

        return round3(expectDefined(sorted[index], 'percentile'));
    };

    return Object.freeze({
        count: length,
        max: round3(expectDefined(sorted[length - 1], 'max')),
        mean: round3(sum / length),
        min: round3(expectDefined(sorted[0], 'min')),
        p50: pick(0.5),
        p95: pick(0.95)
    });
}

/**
 * Compute count, min, p50, p95, max and mean over finite numeric samples.
 * @param values - Raw numeric sample sequence.
 * @returns Frozen PercentileSummary rounded to 3 decimal places.
 */
export function computePercentiles(
    values: readonly number[]
): PercentileSummary {
    const clean: number[] = [];
    let sum = 0;

    for (const value of values) {
        if (Number.isFinite(value)) {
            clean.push(value);
            sum += value;
        }
    }

    if (clean.length === 0) {
        return EMPTY_PERCENTILES;
    }

    clean.sort((left, right) => left - right);

    return summarizeSorted(clean, sum);
}

/**
 * Create a bounded circular window of finite numeric samples so long streaming
 * sessions keep constant memory while reporting rolling percentiles via native
 * Float64Array sorting.
 * @param capacity - Maximum samples retained (default 256).
 * @returns Frozen SampleWindow.
 */
export function createSampleWindow(capacity = 256): SampleWindow {
    const limit = Math.max(1, Math.floor(capacity));
    const buffer = new Float64Array(limit);
    let count = 0;
    let cursor = 0;

    return Object.freeze({
        percentiles: (): PercentileSummary => {
            if (count === 0) {
                return EMPTY_PERCENTILES;
            }

            const sorted = buffer.slice(0, count);
            let sum = 0;

            for (const value of sorted) {
                sum += value;
            }

            sorted.sort();

            return summarizeSorted(sorted, sum);
        },
        push: (value: number): void => {
            if (!Number.isFinite(value)) {
                return;
            }

            buffer[cursor] = value;
            cursor = (cursor + 1) % limit;

            if (count < limit) {
                count += 1;
            }
        },
        reset: (): void => {
            count = 0;
            cursor = 0;
        }
    });
}

/**
 * Create a rolling frame-rate window recording frame timestamps over the most
 * recent windowMs milliseconds (default 1000 ms) so startup ramps or pauses
 * cannot permanently drag down reported FPS.
 * @param windowMs - Sliding window duration in milliseconds (default 1000).
 * @returns Frozen FpsWindow.
 */
export function createFpsWindow(windowMs = 1000): FpsWindow {
    const limitMs = Math.max(1, windowMs);
    const timestamps: number[] = [];
    let head = 0;

    const prune = (cutoffMs: number): void => {
        while (head < timestamps.length) {
            const oldest = expectDefined(
                timestamps[head],
                'oldest fps timestamp'
            );

            if (oldest >= cutoffMs) {
                break;
            }

            head += 1;
        }

        if (head > 0 && head * 2 >= timestamps.length) {
            timestamps.splice(0, head);
            head = 0;
        }
    };

    return Object.freeze({
        fps: (nowMs?: number): number | null => {
            if (nowMs !== undefined && Number.isFinite(nowMs)) {
                prune(nowMs - limitMs);
            }

            const count = timestamps.length - head;

            if (count < 2) {
                return null;
            }

            const first = expectDefined(
                timestamps[head],
                'first fps timestamp'
            );
            const last = expectDefined(
                timestamps[timestamps.length - 1],
                'last fps timestamp'
            );
            const spanSec = (last - first) / 1000;

            if (spanSec <= 0) {
                return null;
            }

            return roundOrNull((count - 1) / spanSec, 2);
        },
        push: (timestampMs: number): void => {
            if (!Number.isFinite(timestampMs)) {
                return;
            }

            timestamps.push(timestampMs);
            prune(timestampMs - limitMs);
        },
        reset: (): void => {
            timestamps.length = 0;
            head = 0;
        }
    });
}
