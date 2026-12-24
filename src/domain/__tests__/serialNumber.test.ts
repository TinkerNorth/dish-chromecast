import { describe, expect, test } from 'vitest';
import { serialDistance } from '../serialNumber';

describe('serialDistance', () => {
    test.each([
        [0, 0, 0],
        [1, 2, 1],
        [2, 1, -1],
        [0xffffffff, 0, 1],
        [0, 0xffffffff, -1],
        [0xfffffff0, 0x10, 0x20],
        [0, 0x7fffffff, 0x7fffffff],
        [0, 0x80000001, -0x7fffffff]
    ])('from %i to %i is %i', (from, to, distance) => {
        expect(serialDistance(from, to)).toBe(distance);
    });
});
