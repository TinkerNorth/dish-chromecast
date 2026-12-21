import { describe, expect, test } from 'vitest';
import {
    computePercentiles,
    createFpsWindow,
    createSampleWindow,
    roundOrNull
} from '../rollingStats';

describe('roundOrNull', () => {
    test('roundOrNull rounds finite values and rejects null or non-finite numbers', () => {
        expect(roundOrNull(12.3456)).toBe(12.346);
        expect(roundOrNull(12.3456, 2)).toBe(12.35);
        expect(roundOrNull(null)).toBeNull();
        expect(roundOrNull(Number.NaN)).toBeNull();
        expect(roundOrNull(Number.POSITIVE_INFINITY)).toBeNull();
    });
});

describe('computePercentiles and createSampleWindow', () => {
    test('computes percentiles ignoring non-finite values and handles empty input', () => {
        expect(computePercentiles([])).toEqual({
            count: 0,
            max: null,
            mean: null,
            min: null,
            p50: null,
            p95: null
        });
        expect(
            computePercentiles([Number.NaN, Number.POSITIVE_INFINITY])
        ).toEqual({
            count: 0,
            max: null,
            mean: null,
            min: null,
            p50: null,
            p95: null
        });

        const summary = computePercentiles([30, 10, Number.NaN, 20, 40]);

        expect(summary).toEqual({
            count: 4,
            max: 40,
            mean: 25,
            min: 10,
            p50: 20,
            p95: 30
        });
        expect(Object.isFrozen(summary)).toBe(true);

        const nearZero = computePercentiles([-0.0001]);

        expect(Object.is(nearZero.min, 0)).toBe(true);
        expect(Object.is(nearZero.max, 0)).toBe(true);
        expect(Object.is(nearZero.mean, 0)).toBe(true);
    });

    test('createSampleWindow bounds memory, ignores non-finite values and resets', () => {
        const win = createSampleWindow(3);

        expect(Object.isFrozen(win)).toBe(true);
        win.push(Number.NaN);
        expect(win.percentiles().count).toBe(0);

        win.push(10);
        win.push(20);
        win.push(30);
        win.push(40);

        expect(win.percentiles()).toEqual({
            count: 3,
            max: 40,
            mean: 30,
            min: 20,
            p50: 30,
            p95: 30
        });

        win.reset();
        expect(win.percentiles().count).toBe(0);
    });
});

describe('createFpsWindow', () => {
    test('tracks live rolling 1-second FPS across startup ramps, loading pauses and stalls', () => {
        const win = createFpsWindow(1000);

        expect(Object.isFrozen(win)).toBe(true);
        expect(win.fps()).toBeNull();

        win.push(Number.NaN);
        win.push(1000);
        expect(win.fps(1000)).toBeNull();

        win.push(1000);
        expect(win.fps(1000)).toBeNull();

        win.reset();
        expect(win.fps()).toBeNull();

        // Slow startup ramp (10 FPS for 500 ms).
        for (let idx = 0; idx <= 5; idx += 1) {
            win.push(1000 + idx * 100);
        }

        expect(win.fps(1500)).toBe(10);

        // Steady 60 FPS for 1.5 seconds scrolls the slow startup completely out.
        for (let idx = 1; idx <= 90; idx += 1) {
            win.push(1500 + (idx * 1000) / 60);
        }

        expect(win.fps(3000)).toBe(60);
        expect(win.fps()).toBe(60);
        expect(win.fps(Number.NaN)).toBe(60);

        // After a 5-second loading pause, steady 60 FPS resumes immediately at 60.0.
        for (let idx = 0; idx < 10; idx += 1) {
            win.push(8000 + (idx * 1000) / 60);
        }

        expect(win.fps(8150)).toBe(60);

        // Stalling beyond the window clears stale timestamps and returns null.
        expect(win.fps(10_000)).toBeNull();
    });
});
