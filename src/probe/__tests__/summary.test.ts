import { describe, expect, test } from 'vitest';
import { summarizeOutcome, SUMMARY_LENGTH } from '../summary';

describe('summarizeOutcome', () => {
    test('pins SUMMARY_LENGTH to 220', () => {
        expect(SUMMARY_LENGTH).toBe(220);
    });

    test('shows a value as compact JSON without quotes', () => {
        expect(
            summarizeOutcome({
                ok: true,
                value: { available: true, vp9: 'no' }
            })
        ).toBe('{available:true,vp9:no}');
    });

    test('respects exact maxLength boundary and truncates at maxLength + 1', () => {
        const exact = summarizeOutcome({ ok: true, value: 'a'.repeat(10) }, 10);
        const over = summarizeOutcome({ ok: true, value: 'a'.repeat(11) }, 10);

        expect(exact).toBe('a'.repeat(10));
        expect(over).toBe(`${'a'.repeat(9)}…`);
    });

    test('truncates long values using SUMMARY_LENGTH by default', () => {
        const text = summarizeOutcome({ ok: true, value: 'x'.repeat(500) });

        expect(Array.from(text)).toHaveLength(SUMMARY_LENGTH);
        expect(text.endsWith('…')).toBe(true);
    });

    test('handles maxLength <= 0 and maxLength === 1', () => {
        expect(summarizeOutcome({ ok: true, value: 'abc' }, 0)).toBe('');
        expect(summarizeOutcome({ ok: true, value: 'abc' }, -5)).toBe('');
        expect(summarizeOutcome({ ok: true, value: 'abc' }, 1)).toBe('…');
        expect(summarizeOutcome({ ok: true, value: 'a' }, 1)).toBe('a');
    });

    test('truncates by Unicode code points without splitting surrogate pairs', () => {
        expect(summarizeOutcome({ ok: true, value: '😀😀😀' }, 3)).toBe(
            '😀😀😀'
        );
        expect(summarizeOutcome({ ok: true, value: '😀😀😀' }, 2)).toBe('😀…');
    });

    test('formats and truncates error outcomes', () => {
        expect(summarizeOutcome({ error: 'timed out', ok: false }, 40)).toBe(
            'error: timed out'
        );
        expect(
            summarizeOutcome({ error: 'something went wrong', ok: false }, 12)
        ).toBe('error: some…');
    });
});
