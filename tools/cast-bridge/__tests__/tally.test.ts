import { describe, expect, test } from 'vitest';
import { createTally } from '../tally.ts';

describe('tally', () => {
    test('counts everything and logs one line per kind each second', () => {
        const lines: string[] = [];
        let now = 0;
        const tally = createTally(
            (text) => {
                lines.push(text);
            },
            () => now
        );

        for (let second = 0; second < 3; second += 1) {
            for (let event = 0; event < 1000; event += 1) {
                tally.count('badId', `long ${second}`);
                tally.count('noSuchApp', `app ${second}`);
                now += 1;
            }
        }

        expect(lines).toEqual([
            'long 0',
            'app 0',
            'long 1 (and 999 more like it before)',
            'app 1 (and 999 more like it before)',
            'long 2 (and 999 more like it before)',
            'app 2 (and 999 more like it before)'
        ]);
        expect(tally.counts()).toEqual({ badId: 3000, noSuchApp: 3000 });
    });

    test('logs each event of ordinary use, and never more than ten lines in any second', () => {
        const lines: number[] = [];
        let now = 0;
        const tally = createTally(
            () => {
                lines.push(now);
            },
            () => now
        );

        for (now = 0; now < 1000; now += 125) {
            tally.count('connected', 'connected');
        }

        expect(lines).toHaveLength(8);

        for (now = 1000; now < 6000; now += 1) {
            tally.count('connected', 'connected');
        }

        for (const start of lines) {
            expect(
                lines.filter((at) => at >= start && at < start + 1000).length
            ).toBeLessThanOrEqual(10);
        }

        expect(lines.length).toBeGreaterThan(50);
        expect(tally.counts()).toEqual({ connected: 5008 });
    });
});
