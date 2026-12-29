import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

const SMALL_NUMBER_WORDS: Readonly<Record<number, string>> = {
    1: 'one',
    2: 'two',
    3: 'three',
    4: 'four',
    5: 'five',
    6: 'six',
    7: 'seven',
    8: 'eight',
    9: 'nine'
};

/**
 * Extract a numeric `const NAME = <number>;` literal from a source file.
 * @param source - Source file text.
 * @param name - Constant identifier name.
 * @returns Parsed integer value.
 */
function readNumericConst(source: string, name: string): number {
    const match = new RegExp(`const\\s+${name}\\s*=\\s*(\\d+)\\s*;`, 'u').exec(
        source
    );
    const raw = match?.[1];

    expect(raw, `${name} declared in webcodecsDcConfig.ts`).toBeDefined();

    return Number(raw);
}

describe('docs/ARCHITECTURE.md decoder lag parity', () => {
    test('documents the exact LAG_FRAMES, LAG_AFTER_MS, and MAX_WAITING_FRAMES constants from webcodecsDcConfig.ts', () => {
        const config = readFileSync(
            join(REPO_ROOT, 'src/stream/webcodecsDcConfig.ts'),
            'utf8'
        );
        const architecture = readFileSync(
            join(REPO_ROOT, 'docs/ARCHITECTURE.md'),
            'utf8'
        );
        const lagFrames = readNumericConst(config, 'LAG_FRAMES');
        const lagAfterMs = readNumericConst(config, 'LAG_AFTER_MS');
        const maxWaitingFrames = readNumericConst(config, 'MAX_WAITING_FRAMES');
        const lagLine = architecture
            .split(/\r?\n/u)
            .find((line) =>
                line.includes('A decoder lags by time, not by count')
            );

        expect(lagLine).toBeDefined();

        const framesWord = SMALL_NUMBER_WORDS[lagFrames] ?? String(lagFrames);

        expect(lagLine).toContain(`when ${framesWord} or more frames`);
        expect(lagLine).toContain(`for ${lagAfterMs} ms without a break`);
        expect(lagLine).toContain(`or ${maxWaitingFrames} wait at once`);
    });
});
