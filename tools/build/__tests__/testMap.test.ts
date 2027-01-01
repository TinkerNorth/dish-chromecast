import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
    buildTestMap,
    compareAscii,
    countPyTests,
    countTsTests,
    formatMarkdownTable,
    verifyTestMap
} from '../testMap.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const tempDirs: string[] = [];

/**
 * Create a temporary fixture directory cleaned up after each test.
 * @returns Absolute path to the temporary directory.
 */
function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'dish-test-map-'));

    tempDirs.push(dir);

    return dir;
}

/**
 * Write a UTF-8 file inside a directory, creating parent folders as needed.
 * @param root - Root directory.
 * @param relPath - Relative file path.
 * @param content - File text.
 */
function writeFixture(root: string, relPath: string, content: string): void {
    const full = join(root, relPath);

    mkdirSync(resolve(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { force: true, recursive: true });
    }
});

describe('testMap static counters and table formatter', () => {
    test('counts direct, .only, .concurrent and .each TypeScript tests', () => {
        const source = [
            "const CASES = ['a', 'b', 'c'] as const;",
            'const NOT_ARR = 42;',
            'const { destructured } = { destructured: [1] };',
            'let uninitialized;',
            'test("one", () => {});',
            'it("two", () => {});',
            'test.only("three", () => {});',
            'it.concurrent("four", () => {});',
            'test.each([1, 2])("inline %i", () => {});',
            'it.each(CASES)("named %s", () => {});',
            'test.each(UNKNOWN)("unknown %s", () => {});',
            'test.each(getDynamic())("call %s", () => {});',
            'test.each()("empty", () => {});',
            'const wrapped = ([1, 2, 3, 4]) satisfies readonly number[];',
            'it.each(wrapped)("sat %i", () => {});',
            'helper("not a test");',
            'void NOT_ARR; void destructured; void uninitialized;'
        ].join('\n');

        expect(countTsTests('sample.test.ts', source)).toBe(16);
    });

    test('counts Python unittest test methods', () => {
        expect(countPyTests('def helper():\n    pass\n')).toBe(0);
        expect(
            countPyTests(
                'class T:\n    def test_one(self):\n        pass\n    def test_two_2(self):\n        pass\n'
            )
        ).toBe(2);
    });

    test('sorts strings deterministically by UTF-16 code unit independent of host locale', () => {
        expect(compareAscii('a', 'b')).toBe(-1);
        expect(compareAscii('b', 'a')).toBe(1);
        expect(compareAscii('same', 'same')).toBe(0);
        expect(
            [
                'tools/cast-bridge/htmlDoc.ts',
                'tools/cast-bridge/chromeBrowser.ts',
                'scripts/check_no_suppressions.py',
                'scripts/check-bundle-budget.mjs'
            ].sort(compareAscii)
        ).toEqual([
            'scripts/check-bundle-budget.mjs',
            'scripts/check_no_suppressions.py',
            'tools/cast-bridge/chromeBrowser.ts',
            'tools/cast-bridge/htmlDoc.ts'
        ]);
    });

    test('formats left- and right-aligned Markdown tables cleanly', () => {
        const table = formatMarkdownTable(
            ['A', 'Num'],
            [['alpha', '2'], ['b']],
            new Set([1])
        );

        expect(table).toBe(
            [
                '| A     | Num |',
                '| ----- | --: |',
                '| alpha |   2 |',
                '| b     |     |'
            ].join('\n')
        );
    });
});

describe('testMap repository enumeration and freshness verification', () => {
    test('detects missing map, stale map, uncovered units and transitive intra-layer coverage', () => {
        const root = makeTempDir();

        // Include node_modules and __pycache__ entries to verify they are skipped.
        writeFixture(
            root,
            'src/domain/node_modules/pkg/index.ts',
            'export {};'
        );
        writeFixture(root, 'scripts/__pycache__/x.py', 'def test_bad(): pass');
        writeFixture(
            root,
            'src/domain/core.ts',
            "import './helper';\nexport const a = 1;\n"
        );
        writeFixture(
            root,
            'src/domain/helper.ts',
            "import './core';\nimport 'node:fs';\nimport './missing';\nexport const b = 2;\n"
        );
        writeFixture(
            root,
            'src/domain/orphan.ts',
            'export const orphan = 3;\n'
        );
        writeFixture(root, 'src/domain/noExt.ts', 'export const c = 4;\n');
        writeFixture(
            root,
            'src/domain/__tests__/core.test.ts',
            "import { a } from '../core';\nexport { c } from '../noExt.ts';\ntest('works', () => { void a; });\n"
        );
        writeFixture(
            root,
            'src/domain/__tests__/core.property.test.ts',
            "import '../core';\ntest('prop', () => {});\n"
        );
        writeFixture(
            root,
            'src/domain/__tests__/core.fuzz.test.ts',
            "import '../core';\ntest('fuzz', () => {});\n"
        );
        writeFixture(
            root,
            'src/cast/types.ts',
            'export interface X { readonly y: number }\n'
        );
        writeFixture(root, 'scripts/tool-x.py', 'def run(): pass\n');
        writeFixture(root, 'scripts/tool_x_test.py', 'def test_ok(): pass\n');
        writeFixture(root, 'scripts/untested.py', 'def bad(): pass\n');
        writeFixture(root, 'scripts/check-bundle-budget.mjs', 'export {};\n');
        writeFixture(root, 'e2e/smoke.spec.ts', 'test("smoke", () => {});\n');
        writeFixture(
            root,
            'src/__tests__/contract.test.ts',
            'test("ok", () => {});\n'
        );
        writeFixture(
            root,
            'stryker.config.mjs',
            'export default { thresholds: { high: 90 } };\n'
        );

        const missing = verifyTestMap(root);

        expect(missing.errors).toEqual([
            'Production unit has no covering test suite: src/domain/orphan.ts',
            'Production unit has no covering test suite: scripts/untested.py',
            'docs/TEST_MAP.md does not exist; run npm run generate:test-map'
        ]);

        // Add suites for orphan and untested, plus stale map file.
        writeFixture(
            root,
            'src/domain/__tests__/orphan.test.ts',
            'test("o", () => {});\n'
        );
        writeFixture(root, 'scripts/untested_test.py', 'def test_u(): pass\n');
        writeFixture(root, 'docs/TEST_MAP.md', '# stale\n');

        const stale = verifyTestMap(root);

        expect(stale.errors).toEqual([
            'docs/TEST_MAP.md is stale; run npm run generate:test-map'
        ]);

        // Write freshly generated map and verify zero errors (both LF and CRLF).
        writeFixture(root, 'docs/TEST_MAP.md', stale.markdown);
        expect(verifyTestMap(root).errors).toEqual([]);
        writeFixture(
            root,
            'docs/TEST_MAP.md',
            stale.markdown.replace(/\n/gu, '\r\n')
        );
        expect(verifyTestMap(root).errors).toEqual([]);

        // Also exercise Stryker config break threshold parsing.
        writeFixture(
            root,
            'stryker.config.mjs',
            'export default { thresholds: { break: 90 } };\n'
        );
        writeFixture(
            root,
            'stryker.tools.config.mjs',
            'export default { thresholds: { break: 88 } };\n'
        );
        writeFixture(
            root,
            'tools/cast-bridge/frames.ts',
            'export const F = 1;\n'
        );
        writeFixture(
            root,
            'tools/cast-bridge/__tests__/frames.test.ts',
            "import '../frames.ts';\ntest('f', () => {});\n"
        );

        const withStryker = buildTestMap(root);

        expect(withStryker.markdown).toContain('>=90% mutation');
        expect(withStryker.markdown).toContain('>=88% mutation');
        expect(withStryker.markdown).toContain('>=88% wire mutation');
    });

    test('covers every non-exempt production unit in this repository and agrees with docs/TEST_MAP.md', () => {
        const result = buildTestMap(REPO_ROOT);

        expect(result.uncoveredUnits).toEqual([]);
        expect(result.totalUnits).toBeGreaterThan(100);
        expect(result.totalSuites).toBeGreaterThan(100);
        expect(result.totalTests).toBeGreaterThan(1000);
        expect(verifyTestMap(REPO_ROOT).errors).toEqual([]);
    });
});
