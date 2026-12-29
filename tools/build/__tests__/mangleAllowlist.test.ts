import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, test } from 'vitest';
import {
    INDEX_INTERNAL_PROPS,
    INDEX_INTERNAL_PROPS_RE,
    internalPropsForChunk,
    STREAM_INTERNAL_PROPS,
    STREAM_INTERNAL_PROPS_RE
} from '../mangleAllowlist.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

/**
 * Recursively list non-test runtime TypeScript files under a directory.
 * @param dir - Directory path to scan.
 * @returns List of absolute `.ts` file paths.
 */
function listRuntimeSourceFiles(dir: string): string[] {
    const out: string[] = [];

    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);

        if (entry.isDirectory()) {
            if (entry.name !== '__tests__' && entry.name !== 'test') {
                out.push(...listRuntimeSourceFiles(full));
            }
        } else if (entry.name.endsWith('.ts')) {
            out.push(full);
        }
    }

    return out;
}

/**
 * Collect all identifier tokens declared or referenced in runtime `src/`.
 * @returns Set of identifier strings appearing in `src/`.
 */
function collectRuntimeIdentifiers(): ReadonlySet<string> {
    const identifiers = new Set<string>();

    for (const file of listRuntimeSourceFiles(join(REPO_ROOT, 'src'))) {
        const text = readFileSync(file, 'utf8');
        const source = ts.createSourceFile(
            file,
            text,
            ts.ScriptTarget.ES2021,
            false
        );
        const visit = (node: ts.Node): void => {
            if (ts.isIdentifier(node)) {
                identifiers.add(node.text);
            }

            ts.forEachChild(node, visit);
        };

        visit(source);
    }

    return identifiers;
}

/**
 * Collect all wire JSON property names declared in interface/type signatures
 * or accessed via `readOwn`, `readOptional`, `pick`, or `pickBool`.
 * @param relPaths - Repository-relative paths to protocol schema modules.
 * @returns Set of wire JSON key names.
 */
function collectWireProtocolKeys(
    relPaths: readonly string[]
): ReadonlySet<string> {
    const keys = new Set<string>();

    for (const relPath of relPaths) {
        const fullPath = join(REPO_ROOT, relPath);
        const source = ts.createSourceFile(
            fullPath,
            readFileSync(fullPath, 'utf8'),
            ts.ScriptTarget.ES2021,
            false
        );
        const visit = (node: ts.Node): void => {
            if (
                ts.isPropertySignature(node) &&
                (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
            ) {
                keys.add(node.name.text);
            }

            if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
                const fn = node.expression.text;
                const arg1 = node.arguments[1];
                const arg0 = node.arguments[0];

                if (
                    (fn === 'readOwn' || fn === 'readOptional') &&
                    arg1 !== undefined &&
                    ts.isStringLiteral(arg1)
                ) {
                    keys.add(arg1.text);
                } else if (
                    (fn === 'pick' || fn === 'pickBool') &&
                    arg0 !== undefined &&
                    ts.isStringLiteral(arg0)
                ) {
                    keys.add(arg0.text);
                }
            }

            ts.forEachChild(node, visit);
        };

        visit(source);
    }

    return keys;
}

describe('mangle allowlists', () => {
    test('stay strictly sorted, duplicate-free, and stripped of stale entries', () => {
        for (const list of [INDEX_INTERNAL_PROPS, STREAM_INTERNAL_PROPS]) {
            const unique = new Set(list);
            const sorted = [...list].sort((a, b) => {
                if (a < b) {
                    return -1;
                }

                return a > b ? 1 : 0;
            });

            expect(list.length).toBeGreaterThan(0);
            expect(unique.size).toBe(list.length);
            expect(list).toEqual(sorted);
        }

        expect(STREAM_INTERNAL_PROPS).not.toContain('owedAtMs');
        expect(STREAM_INTERNAL_PROPS).not.toContain('pendingRafHandle');
    });

    test('contain only property identifiers that actually exist in runtime src/', () => {
        const runtimeIds = collectRuntimeIdentifiers();
        const missingIndex = INDEX_INTERNAL_PROPS.filter(
            (name) => !runtimeIds.has(name)
        );
        const missingStream = STREAM_INTERNAL_PROPS.filter(
            (name) => !runtimeIds.has(name)
        );

        expect(missingIndex).toEqual([]);
        expect(missingStream).toEqual([]);
    });

    test('have zero intersection with wire JSON keys in protocol.ts, launchApp.ts, and report.ts', () => {
        const wireKeys = collectWireProtocolKeys([
            'src/domain/protocol.ts',
            'src/domain/launchApp.ts',
            'src/domain/report.ts'
        ]);

        expect(wireKeys.size).toBeGreaterThan(80);
        expect(
            INDEX_INTERNAL_PROPS.filter((name) => wireKeys.has(name))
        ).toEqual([]);
        expect(
            STREAM_INTERNAL_PROPS.filter((name) => wireKeys.has(name))
        ).toEqual([]);
    });

    test('select allowlist RegExp strictly for index-* and stream-* chunks', () => {
        expect(internalPropsForChunk('assets/index-abc123.js')).toBe(
            INDEX_INTERNAL_PROPS_RE
        );
        expect(internalPropsForChunk('index-abc123.js')).toBe(
            INDEX_INTERNAL_PROPS_RE
        );
        expect(internalPropsForChunk('assets/stream-abc123.js')).toBe(
            STREAM_INTERNAL_PROPS_RE
        );
        expect(internalPropsForChunk('stream-abc123.js')).toBe(
            STREAM_INTERNAL_PROPS_RE
        );
        expect(internalPropsForChunk('assets/probe-abc123.js')).toBeNull();
        expect(internalPropsForChunk('assets/screen-abc123.js')).toBeNull();

        expect(INDEX_INTERNAL_PROPS_RE.test('screenView')).toBe(true);
        expect(INDEX_INTERNAL_PROPS_RE.test('screenViewExtra')).toBe(false);
        expect(STREAM_INTERNAL_PROPS_RE.test('audioPipeline')).toBe(true);
        expect(STREAM_INTERNAL_PROPS_RE.test('requestId')).toBe(false);
    });
});
