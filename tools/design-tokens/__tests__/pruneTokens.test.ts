import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { pruneTokens, usedTokens } from '../pruneTokens';

const TOKENS = [
    '/* Generated. */',
    ':root,',
    '[data-theme="dark"] {',
    '  color-scheme: dark;',
    '  --dish-background: #060818;',
    '  --dish-surface: #0c1027;',
    '}',
    '[data-theme="light"] {',
    '  color-scheme: light;',
    '  --dish-background: #f2f4f8;',
    '}',
    '@media (prefers-color-scheme: light) {',
    '  :root:not([data-theme]) {',
    '    color-scheme: light;',
    '    --dish-background: #f2f4f8;',
    '  }',
    '}',
    ':root {',
    '  --dish-font-mono:',
    '    ui-monospace, "Cascadia Mono",',
    '    monospace;',
    '}'
].join('\n');

describe('usedTokens', () => {
    test('names each token a stylesheet reads once, and nothing else', () => {
        expect([
            ...usedTokens(
                '.a { color: var(--dish-muted); fill: var( --dish-muted, red); } .b { color: var(--other); }'
            )
        ]).toEqual(['--dish-muted']);
    });
});

describe('pruneTokens', () => {
    test('keeps the dark value of a used token and drops the light theme, unused tokens and emptied rules', () => {
        const pruned = pruneTokens(
            TOKENS,
            '.a { background: var(--dish-background); }'
        );

        expect(pruned).toContain('--dish-background: #060818;');
        expect(pruned).toContain('color-scheme: dark;');
        expect(pruned).not.toMatch(/light|#f2f4f8|--dish-surface|font-mono/u);
        expect(pruned.match(/\{/gu)).toHaveLength(1);
    });

    test('keeps a value that spans several lines whole', () => {
        expect(
            pruneTokens(TOKENS, '.a { font-family: var(--dish-font-mono); }')
        ).toContain('ui-monospace, "Cascadia Mono",\n    monospace;');
    });

    test('refuses a stylesheet that reads tokens the design system does not have', () => {
        expect(() =>
            pruneTokens(
                TOKENS,
                '.a { color: var(--dish-gold); fill: var(--dish-tin); }'
            )
        ).toThrow('dish-tokens.css has no --dish-gold, --dish-tin');
    });

    test('ships from the real token file exactly the tokens the pages read', () => {
        const css = resolve(import.meta.dirname, '../../../src/css');
        const screen = readFileSync(resolve(css, 'screen.css'), 'utf8');
        const tokens = readFileSync(resolve(css, 'dish-tokens.css'), 'utf8');
        const pruned = pruneTokens(tokens, screen);
        const kept = [...pruned.matchAll(/(--dish-[a-z0-9-]+)\s*:/gu)].map(
            (match) => match[1] ?? ''
        );

        expect(kept.sort()).toEqual([...usedTokens(screen)].sort());
        expect(pruned).not.toContain('color-scheme: light');
    });
});
