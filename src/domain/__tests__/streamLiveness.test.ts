import { describe, expect, test } from 'vitest';
import {
    createLivenessMonitor,
    STREAM_STALL_AFTER_MS,
    type LivenessVerdict
} from '../streamLiveness';

/**
 * Feed a monitor a series of [frames, pongs, nowMs] samples.
 * @param samples - Samples in observation order.
 * @param stallAfterMs - Optional stall threshold override.
 * @returns The verdict of every observation.
 */
function observeAll(
    samples: readonly (readonly [number, number, number])[],
    stallAfterMs?: number
): readonly LivenessVerdict[] {
    const monitor =
        stallAfterMs === undefined
            ? createLivenessMonitor()
            : createLivenessMonitor(stallAfterMs);

    return samples.map(([frames, pongs, nowMs]) =>
        monitor.observe(frames, pongs, nowMs)
    );
}

describe('stream liveness monitor', () => {
    test('the stall threshold is the documented five seconds', () => {
        expect(STREAM_STALL_AFTER_MS).toBe(5_000);
        expect(Object.isFrozen(createLivenessMonitor())).toBe(true);
    });

    test('never reports a stall before the sender has answered a ping', () => {
        expect(
            observeAll([
                [0, 0, 0],
                [0, 0, 60_000],
                [10, 0, 61_000],
                [10, 0, 600_000]
            ])
        ).toEqual(['unchanged', 'unchanged', 'unchanged', 'unchanged']);
    });

    test('a static screen is not a stall while the sender keeps answering pings', () => {
        expect(
            observeAll([
                [120, 1, 0],
                [120, 2, 4_000],
                [120, 3, 8_000],
                [120, 4, 12_000],
                [120, 5, 16_000]
            ])
        ).toEqual([
            'unchanged',
            'unchanged',
            'unchanged',
            'unchanged',
            'unchanged'
        ]);
    });

    test('frames arriving without pongs are not a stall', () => {
        expect(
            observeAll([
                [1, 1, 0],
                [60, 1, 4_999],
                [120, 1, 9_998],
                [180, 1, 14_997]
            ])
        ).toEqual(['unchanged', 'unchanged', 'unchanged', 'unchanged']);
    });

    test('reports stalled exactly once after five silent seconds and resumed on the next sign of life', () => {
        expect(
            observeAll([
                [10, 3, 1_000],
                [10, 3, 5_999],
                [10, 3, 6_000],
                [10, 3, 7_000],
                [10, 3, 60_000],
                [10, 4, 61_000],
                [10, 4, 62_000],
                [11, 4, 66_999],
                [11, 4, 71_999]
            ])
        ).toEqual([
            'unchanged',
            'unchanged',
            'stalled',
            'unchanged',
            'unchanged',
            'resumed',
            'unchanged',
            'unchanged',
            'stalled'
        ]);
    });

    test('a frame alone ends a stall', () => {
        expect(
            observeAll([
                [0, 1, 0],
                [0, 1, 5_000],
                [1, 1, 5_500]
            ])
        ).toEqual(['unchanged', 'stalled', 'resumed']);
    });

    test('a clock that runs backwards or a counter that is not a number never raises a stall', () => {
        expect(
            observeAll([
                [5, 2, 10_000],
                [5, 2, 9_000],
                [5, 2, 1_000]
            ])
        ).toEqual(['unchanged', 'unchanged', 'unchanged']);
        expect(
            observeAll([
                [Number.NaN, 2, 0],
                [Number.NaN, 2, 10_000],
                [Number.NaN, 2, 20_000]
            ])
        ).toEqual(['unchanged', 'unchanged', 'unchanged']);
    });

    test('honours a custom threshold', () => {
        expect(
            observeAll(
                [
                    [0, 1, 0],
                    [0, 1, 249],
                    [0, 1, 250]
                ],
                250
            )
        ).toEqual(['unchanged', 'unchanged', 'stalled']);
    });
});
