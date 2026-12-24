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
                tally.count('longId', `long ${second}`);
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
        expect(tally.counts()).toEqual({ longId: 3000, noSuchApp: 3000 });
    });
});
