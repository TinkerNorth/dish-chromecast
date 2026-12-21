import { describe, expect, test } from 'vitest';
import { createMonotonicTimestampAnchor } from '../monotonicTimestamp';

describe('createMonotonicTimestampAnchor', () => {
    test('anchors monotonic microsecond timestamps to hostMs, clamps monotonicity, falls back cleanly and resets', () => {
        const anchor = createMonotonicTimestampAnchor();

        expect(Object.isFrozen(anchor)).toBe(true);

        // Invalid hostMs before anchor starts at 0 and advances by fallback step.
        expect(anchor.next(Number.NaN, 10_000)).toBe(0);
        expect(anchor.next(-5, 10_000)).toBe(10_000);
        expect(anchor.next(Number.POSITIVE_INFINITY, 0)).toBe(10_001);

        anchor.reset();

        // Real hostMs anchors first frame at 0 us and preserves exact intervals.
        expect(anchor.next(5000, 16_667)).toBe(0);
        expect(anchor.next(5016.667, 16_667)).toBe(16_667);
        expect(anchor.next(5016.667, 16_667)).toBe(16_668);
        expect(anchor.next(5010, 16_667)).toBe(16_669);
        expect(anchor.next(5516.667, 16_667)).toBe(516_667);
        expect(anchor.next(-1, 16_667)).toBe(533_334);

        anchor.reset();
        expect(anchor.next(9000, 16_667)).toBe(0);
        expect(anchor.next(9020, 16_667)).toBe(20_000);
    });
});
