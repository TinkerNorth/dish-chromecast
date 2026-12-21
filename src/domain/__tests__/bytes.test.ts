import { describe, expect, test } from 'vitest';
import { bytesEqual } from '../bytes';

describe('bytesEqual', () => {
    test('bytesEqual compares nullable Uint8Array buffers byte-for-byte', () => {
        const a = new Uint8Array([1, 2, 3]);
        const same = new Uint8Array([1, 2, 3]);
        const diff = new Uint8Array([1, 9, 3]);
        const shorter = new Uint8Array([1, 2]);

        expect(bytesEqual(null, null)).toBe(true);
        expect(bytesEqual(a, a)).toBe(true);
        expect(bytesEqual(a, same)).toBe(true);
        expect(bytesEqual(a, null)).toBe(false);
        expect(bytesEqual(null, a)).toBe(false);
        expect(bytesEqual(a, shorter)).toBe(false);
        expect(bytesEqual(a, diff)).toBe(false);
    });
});
