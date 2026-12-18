import { describe, expect, test } from 'vitest';
import { summarizeOutcome, SUMMARY_LENGTH } from '../summary';

describe('summarizeOutcome', () => {
    test('shows a value as compact JSON without quotes', () => {
        expect(
            summarizeOutcome({
                ok: true,
                value: { available: true, vp9: 'no' }
            })
        ).toBe('{available:true,vp9:no}');
    });

    test('cuts a long line', () => {
        const text = summarizeOutcome({ ok: true, value: 'x'.repeat(500) });

        expect(text).toHaveLength(SUMMARY_LENGTH);
        expect(text.endsWith('…')).toBe(true);
    });

    test('shows an error', () => {
        expect(summarizeOutcome({ error: 'timed out', ok: false }, 40)).toBe(
            'error: timed out'
        );
    });
});
