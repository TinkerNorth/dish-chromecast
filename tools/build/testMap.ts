import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import {
    createSourceFile,
    forEachChild,
    isArrayLiteralExpression,
    isAsExpression,
    isCallExpression,
    isExportDeclaration,
    isIdentifier,
    isImportDeclaration,
    isParenthesizedExpression,
    isPropertyAccessExpression,
    isSatisfiesExpression,
    isStringLiteral,
    isVariableStatement,
    ScriptTarget,
    type CallExpression,
    type Expression,
    type Node,
    type SourceFile
} from 'typescript';
import {
    compareAscii,
    formatMarkdownTable,
    renderTestMapMarkdown,
    type LayerSummary,
    type UnitRow
} from './testMapRender.ts';

export { compareAscii, formatMarkdownTable, type LayerSummary, type UnitRow };

export interface TestMapResult {
    readonly layers: readonly LayerSummary[];
    readonly markdown: string;
    readonly totalSuites: number;
    readonly totalTests: number;
    readonly totalUnits: number;
    readonly uncoveredUnits: readonly string[];
    readonly units: readonly UnitRow[];
}

interface LayerSpec {
    readonly dir: string;
    readonly extraUnits?: readonly string[];
    readonly floor: string;
    readonly name: string;
}

interface IndexedTsFile {
    readonly imports: readonly string[];
    readonly path: string;
    readonly testCount: number;
}

interface LayerBuildContext {
    readonly byPath: ReadonlyMap<string, IndexedTsFile>;
    readonly domainBreak: number | null;
    readonly repoRoot: string;
    readonly toolsBreak: number | null;
}

const LAYER_SPECS: readonly LayerSpec[] = Object.freeze([
    { dir: 'src/domain', floor: '100% V8 (L/S/F/B)', name: 'domain' },
    {
        dir: 'src/app',
        extraUnits: ['src/main.ts', 'src/probe.ts'],
        floor: '100% V8 (L/S/F/B)',
        name: 'app'
    },
    { dir: 'src/cast', floor: '100% V8 (L/S/F/B)', name: 'cast' },
    { dir: 'src/probe', floor: '100% V8 (L/S/F/B)', name: 'probe' },
    { dir: 'src/stream', floor: '100% V8 (L/S/F/B)', name: 'stream' },
    { dir: 'src/ui', floor: '100% V8 (L/S/F/B)', name: 'ui' },
    { dir: 'tools/build', floor: '100% V8 (L/S/F/B)', name: 'tools/build' },
    {
        dir: 'tools/cast-bridge',
        floor: '100% V8 (L/S/F/B)',
        name: 'tools/cast-bridge'
    },
    {
        dir: 'tools/design-tokens',
        floor: '100% V8 (L/S/F/B)',
        name: 'tools/design-tokens'
    },
    { dir: 'tools/notices', floor: '100% V8 (L/S/F/B)', name: 'tools/notices' }
]);

const COVERAGE_EXEMPTIONS: Readonly<Record<string, string>> = Object.freeze({
    'scripts/check-bundle-budget.mjs':
        'Thin Node CLI wrapper over 100%-covered tools/build/bundleBudget.ts',
    'scripts/generate-test-map.mjs':
        'Thin Node CLI wrapper over 100%-covered tools/build/testMap.ts',
    'src/cast/types.ts': 'Type-only interface module (0 runtime code)',
    'src/main.ts': 'Receiver browser composition root (covered by E2E specs)',
    'src/probe.ts': 'Probe browser composition root (covered by E2E specs)',
    'src/probe/types.ts': 'Type-only interface module (0 runtime code)',
    'src/stream/types.ts': 'Type-only interface module (0 runtime code)',
    'tools/cast-bridge/chromeBrowser.ts':
        'Desktop Chrome launcher glue (sandbox checked by chromeBrowser.test.ts and E2E)',
    'tools/cast-bridge/main.ts':
        'CLI entry point (logic lives in tested options.ts and bridge.ts)'
});

const MUTATION_DOMAIN_EXCLUDES = new Set([
    'src/domain/streamWords.ts',
    'src/domain/words.ts'
]);

const MUTATION_TOOLS_TARGETS = new Set([
    'tools/cast-bridge/castMessage.ts',
    'tools/cast-bridge/deviceAuth.ts',
    'tools/cast-bridge/dns.ts',
    'tools/cast-bridge/frames.ts',
    'tools/cast-bridge/protobuf.ts'
]);

/**
 * Recursively list repository-relative POSIX file paths matching a predicate.
 * @param repoRoot - Absolute repository root directory.
 * @param relDir - Repo-relative directory to walk.
 * @param predicate - Filter on repo-relative POSIX path.
 * @returns Sorted POSIX paths.
 */
function listFiles(
    repoRoot: string,
    relDir: string,
    predicate: (relPath: string) => boolean
): readonly string[] {
    if (!existsSync(resolve(repoRoot, relDir))) {
        return [];
    }

    const found: string[] = [];
    const stack: string[] = [relDir];

    for (
        let current = stack.pop();
        current !== undefined;
        current = stack.pop()
    ) {
        const entries = readdirSync(resolve(repoRoot, current), {
            withFileTypes: true
        });

        for (const entry of entries) {
            if (entry.name === 'node_modules' || entry.name === '__pycache__') {
                continue;
            }

            const rel = posix.join(current, entry.name);

            if (entry.isDirectory()) {
                stack.push(rel);
            } else if (predicate(rel)) {
                found.push(rel);
            }
        }
    }

    return found.sort(compareAscii);
}

/**
 * Unwrap parenthesized, `as`, or `satisfies` expressions around a TS AST node.
 * @param node - Expression to unwrap.
 * @returns Inner expression.
 */
function unwrapExpression(node: Expression): Expression {
    let current = node;

    while (
        isParenthesizedExpression(current) ||
        isAsExpression(current) ||
        isSatisfiesExpression(current)
    ) {
        current = current.expression;
    }

    return current;
}

/**
 * Collect top-level constant array literal lengths declared in a TypeScript file.
 * @param sourceFile - Parsed TypeScript source file.
 * @returns Map from constant identifier to array element count.
 */
function collectArrayLengths(sourceFile: SourceFile): Map<string, number> {
    const lengths = new Map<string, number>();

    for (const stmt of sourceFile.statements) {
        if (!isVariableStatement(stmt)) {
            continue;
        }

        for (const decl of stmt.declarationList.declarations) {
            if (!isIdentifier(decl.name) || decl.initializer === undefined) {
                continue;
            }

            const inner = unwrapExpression(decl.initializer);

            if (isArrayLiteralExpression(inner)) {
                lengths.set(decl.name.text, inner.elements.length);
            }
        }
    }

    return lengths;
}

/**
 * Resolve the case count for a `.each(arg)` call expression.
 * @param expr - Argument passed to `.each(...)`.
 * @param arrayLengths - Known top-level array lengths in the file.
 * @returns Number of cases represented by the `.each` call.
 */
function eachCount(
    expr: Expression | undefined,
    arrayLengths: ReadonlyMap<string, number>
): number {
    if (expr === undefined) {
        return 1;
    }

    const inner = unwrapExpression(expr);

    if (isArrayLiteralExpression(inner)) {
        return inner.elements.length;
    }

    if (isIdentifier(inner)) {
        return arrayLengths.get(inner.text) ?? 1;
    }

    return 1;
}

/**
 * Check whether an expression is a direct Vitest/Playwright test call callee.
 * @param expr - Call expression callee.
 * @returns True for `test`, `it`, `test.only`, `it.only`, `test.concurrent`, `it.concurrent`.
 */
function isDirectTestCallee(expr: Expression): boolean {
    if (isIdentifier(expr)) {
        return expr.text === 'test' || expr.text === 'it';
    }

    return (
        isPropertyAccessExpression(expr) &&
        isIdentifier(expr.expression) &&
        (expr.expression.text === 'test' || expr.expression.text === 'it') &&
        (expr.name.text === 'only' || expr.name.text === 'concurrent')
    );
}

/**
 * Check whether a call expression is `test.each(...)` or `it.each(...)`.
 * @param expr - Outer call expression callee.
 * @returns True when expr is a `.each(...)` call on `test` or `it`.
 */
function isEachCall(expr: Expression): expr is CallExpression {
    return (
        isCallExpression(expr) &&
        isPropertyAccessExpression(expr.expression) &&
        isIdentifier(expr.expression.expression) &&
        (expr.expression.expression.text === 'test' ||
            expr.expression.expression.text === 'it') &&
        expr.expression.name.text === 'each'
    );
}

/**
 * Count static test cases declared in a TypeScript Vitest or Playwright file.
 * @param filePath - Repo-relative POSIX path for diagnostics.
 * @param text - File source text.
 * @returns Number of test cases declared in the file.
 */
export function countTsTests(filePath: string, text: string): number {
    const sourceFile = createSourceFile(
        filePath,
        text,
        ScriptTarget.Latest,
        true
    );
    const arrayLengths = collectArrayLengths(sourceFile);
    let count = 0;

    const visit = (node: Node): void => {
        if (isCallExpression(node)) {
            if (isDirectTestCallee(node.expression)) {
                count += 1;
            } else if (isEachCall(node.expression)) {
                count += eachCount(node.expression.arguments[0], arrayLengths);
            }
        }

        forEachChild(node, visit);
    };

    visit(sourceFile);

    return count;
}

/**
 * Count Python unittest `def test_*` methods in a Python test module.
 * @param text - Python source text.
 * @returns Number of test methods.
 */
export function countPyTests(text: string): number {
    const matches = text.match(/^\s*def\s+test_[A-Za-z0-9_]+\s*\(/gmu);

    return matches === null ? 0 : matches.length;
}

/**
 * Resolve a relative TypeScript import specifier to a repo-relative `.ts` path.
 * @param fromFile - Repo-relative POSIX path of the importing file.
 * @param specifier - Relative module specifier starting with `.`.
 * @param existing - Set of known repo-relative files.
 * @returns Resolved repo-relative path, or null if not a local `.ts` module.
 */
function resolveLocalModule(
    fromFile: string,
    specifier: string,
    existing: ReadonlySet<string>
): string | null {
    const base = posix.normalize(
        posix.join(posix.dirname(fromFile), specifier)
    );

    if (existing.has(base)) {
        return base;
    }

    const withTs = `${base}.ts`;

    return existing.has(withTs) ? withTs : null;
}

/**
 * Extract all static relative import/export dependencies of a TypeScript file.
 * @param filePath - Repo-relative POSIX path.
 * @param text - File source text.
 * @param existing - Set of known repo-relative files.
 * @returns Resolved local repo-relative module paths.
 */
function extractLocalImports(
    filePath: string,
    text: string,
    existing: ReadonlySet<string>
): readonly string[] {
    const sourceFile = createSourceFile(
        filePath,
        text,
        ScriptTarget.Latest,
        true
    );
    const deps: string[] = [];

    for (const stmt of sourceFile.statements) {
        const spec =
            isImportDeclaration(stmt) || isExportDeclaration(stmt)
                ? stmt.moduleSpecifier
                : undefined;

        if (
            spec !== undefined &&
            isStringLiteral(spec) &&
            spec.text.startsWith('.')
        ) {
            const resolved = resolveLocalModule(filePath, spec.text, existing);

            if (resolved !== null) {
                deps.push(resolved);
            }
        }
    }

    return deps;
}

/**
 * Compute all modules reachable from initial imports within one layer's graph.
 * @param initialDeps - Direct local imports of the suite.
 * @param layerDeps - Intra-layer adjacency map (layer files only).
 * @returns Set of reachable repo-relative module paths.
 */
function reachableWithinLayer(
    initialDeps: readonly string[],
    layerDeps: ReadonlyMap<string, readonly string[]>
): ReadonlySet<string> {
    const visited = new Set<string>();
    const queue: string[] = [...initialDeps];

    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
        if (visited.has(next)) {
            continue;
        }

        visited.add(next);

        const children = layerDeps.get(next);

        if (children !== undefined) {
            queue.push(...children);
        }
    }

    return visited;
}

/**
 * Read the configured Stryker mutation `break` threshold from a config file.
 * @param repoRoot - Repository root directory.
 * @param configFile - Repo-relative Stryker config path.
 * @returns Configured break threshold percentage, or null if absent.
 */
function readStrykerBreakThreshold(
    repoRoot: string,
    configFile: string
): number | null {
    const full = resolve(repoRoot, configFile);

    if (!existsSync(full)) {
        return null;
    }

    const match = /\bbreak:\s*(\d+)/u.exec(readFileSync(full, 'utf8'));

    return match?.[1] === undefined ? null : Number(match[1]);
}

/**
 * Normalize a file basename stem for mirrored test matching.
 * @param filePath - Repo-relative POSIX file path with extension.
 * @returns Lowercase stem before first dot with hyphens replaced by underscores.
 */
function normalizedStem(filePath: string): string {
    const base = posix.basename(filePath);

    return base.slice(0, base.indexOf('.')).replace(/-/gu, '_').toLowerCase();
}

/**
 * Resolve the coverage + mutation floor label for one production unit.
 * @param unit - Repo-relative POSIX unit path.
 * @param baseFloor - Layer default coverage floor.
 * @param domainBreak - Configured domain Stryker break threshold.
 * @param toolsBreak - Configured tools Stryker break threshold.
 * @returns Floor description string.
 */
function floorForUnit(
    unit: string,
    baseFloor: string,
    domainBreak: number | null,
    toolsBreak: number | null
): string {
    if (unit in COVERAGE_EXEMPTIONS) {
        return 'Exempt (see table)';
    }

    if (
        unit.startsWith('src/domain/') &&
        !MUTATION_DOMAIN_EXCLUDES.has(unit) &&
        domainBreak !== null
    ) {
        return `${baseFloor} + >=${domainBreak}% mutation`;
    }

    if (MUTATION_TOOLS_TARGETS.has(unit) && toolsBreak !== null) {
        return `${baseFloor} + >=${toolsBreak}% mutation`;
    }

    return baseFloor;
}

/**
 * Resolve the layer summary floor description.
 * @param spec - Layer specification.
 * @param domainBreak - Configured domain Stryker break threshold.
 * @param toolsBreak - Configured tools Stryker break threshold.
 * @returns Layer floor label.
 */
function floorForLayer(
    spec: LayerSpec,
    domainBreak: number | null,
    toolsBreak: number | null
): string {
    if (spec.name === 'domain' && domainBreak !== null) {
        return `${spec.floor} + >=${domainBreak}% mutation`;
    }

    if (spec.name === 'tools/cast-bridge' && toolsBreak !== null) {
        return `${spec.floor} + >=${toolsBreak}% wire mutation`;
    }

    return spec.floor;
}

/**
 * Index all TypeScript files, their local import graph, and static test counts.
 * @param repoRoot - Absolute path to the repository root.
 * @returns Map from repo-relative POSIX path to indexed file metadata.
 */
function indexTypeScript(repoRoot: string): ReadonlyMap<string, IndexedTsFile> {
    const allTsFiles = [
        ...listFiles(repoRoot, 'src', (rel) => rel.endsWith('.ts')),
        ...listFiles(repoRoot, 'tools', (rel) => rel.endsWith('.ts')),
        ...listFiles(repoRoot, 'e2e', (rel) => rel.endsWith('.ts'))
    ];
    const existingTs = new Set(allTsFiles);
    const byPath = new Map<string, IndexedTsFile>();

    for (const file of allTsFiles) {
        const text = readFileSync(resolve(repoRoot, file), 'utf8');
        const isSuite = file.endsWith('.test.ts') || file.endsWith('.spec.ts');

        byPath.set(file, {
            imports: extractLocalImports(file, text, existingTs),
            path: file,
            testCount: isSuite ? countTsTests(file, text) : 0
        });
    }

    return byPath;
}

/**
 * Collect units, suites, uncovered units and summary for one TypeScript layer.
 * @param spec - Layer definition.
 * @param ctx - Shared repository index and thresholds.
 * @returns Per-layer unit rows, uncovered units and summary.
 */
function collectTsLayer(
    spec: LayerSpec,
    ctx: LayerBuildContext
): {
    readonly summary: LayerSummary;
    readonly uncovered: readonly string[];
    readonly units: readonly UnitRow[];
} {
    const prefix = `${spec.dir}/`;
    const layerUnits = [
        ...listFiles(
            ctx.repoRoot,
            spec.dir,
            (rel) => rel.endsWith('.ts') && !rel.includes('/__tests__/')
        ),
        ...(spec.extraUnits ?? []).filter((rel) => ctx.byPath.has(rel))
    ].sort(compareAscii);
    const layerDeps = new Map<string, readonly string[]>();

    for (const [path, info] of ctx.byPath) {
        if (path.startsWith(prefix)) {
            layerDeps.set(path, info.imports);
        }
    }

    const layerSuites = [...ctx.byPath.values()]
        .filter(
            (info) =>
                info.path.startsWith(prefix) && info.path.endsWith('.test.ts')
        )
        .sort((a, b) => compareAscii(a.path, b.path))
        .map((info) => ({
            ...info,
            reachable: reachableWithinLayer(info.imports, layerDeps)
        }));

    const units: UnitRow[] = [];
    const uncovered: string[] = [];

    for (const unit of layerUnits) {
        const stem = normalizedStem(unit);
        const mirrored = layerSuites.filter((suite) => {
            const suiteBase = posix.basename(suite.path).toLowerCase();

            return (
                suiteBase === `${stem}.test.ts` ||
                suiteBase.startsWith(`${stem}.`)
            );
        });
        const directImporters = layerSuites.filter((suite) =>
            suite.imports.includes(unit)
        );
        const directMatched =
            mirrored.length > 0
                ? [
                      ...new Set([
                          ...mirrored,
                          ...directImporters.filter(
                              (suite) =>
                                  suite.path.endsWith('.fuzz.test.ts') ||
                                  suite.path.endsWith('.property.test.ts')
                          )
                      ])
                  ].sort((a, b) => compareAscii(a.path, b.path))
                : directImporters;
        const matched =
            directMatched.length > 0
                ? directMatched
                : layerSuites.filter((suite) => suite.reachable.has(unit));
        const exemption = COVERAGE_EXEMPTIONS[unit] ?? '';

        if (matched.length === 0 && exemption === '') {
            uncovered.push(unit);
        }

        units.push({
            exemption,
            floor: floorForUnit(
                unit,
                spec.floor,
                ctx.domainBreak,
                ctx.toolsBreak
            ),
            layer: spec.name,
            suites: matched.map((suite) => suite.path),
            testCount: matched.reduce((sum, suite) => sum + suite.testCount, 0),
            unit
        });
    }

    return {
        summary: {
            floor: floorForLayer(spec, ctx.domainBreak, ctx.toolsBreak),
            layer: spec.name,
            suiteCount: layerSuites.length,
            testCount: layerSuites.reduce(
                (sum, suite) => sum + suite.testCount,
                0
            ),
            unitCount: layerUnits.length
        },
        uncovered,
        units
    };
}

/**
 * Collect Python and Node helper script units, tests and summary.
 * @param repoRoot - Absolute repository root directory.
 * @returns Script unit rows, uncovered scripts and layer summary.
 */
function collectScriptsLayer(repoRoot: string): {
    readonly summary: LayerSummary;
    readonly uncovered: readonly string[];
    readonly units: readonly UnitRow[];
} {
    const pyScripts = listFiles(
        repoRoot,
        'scripts',
        (rel) => rel.endsWith('.py') && !rel.endsWith('_test.py')
    );
    const mjsScripts = listFiles(repoRoot, 'scripts', (rel) =>
        rel.endsWith('.mjs')
    );
    const pySuites = listFiles(repoRoot, 'scripts', (rel) =>
        rel.endsWith('_test.py')
    ).map((path) => ({
        path,
        stem: normalizedStem(path),
        testCount: countPyTests(readFileSync(resolve(repoRoot, path), 'utf8'))
    }));
    const units: UnitRow[] = [];
    const uncovered: string[] = [];

    for (const script of [...pyScripts, ...mjsScripts].sort(compareAscii)) {
        const stem = normalizedStem(script);
        const matched = pySuites.filter(
            (suite) => suite.stem === `${stem}_test`
        );
        const exemption = COVERAGE_EXEMPTIONS[script] ?? '';

        if (matched.length === 0 && exemption === '') {
            uncovered.push(script);
        }

        units.push({
            exemption,
            floor:
                exemption !== ''
                    ? 'Exempt (see table)'
                    : '>=95% Python branch (coverage.py)',
            layer: 'scripts',
            suites: matched.map((suite) => suite.path),
            testCount: matched.reduce((sum, suite) => sum + suite.testCount, 0),
            unit: script
        });
    }

    return {
        summary: {
            floor: '>=95% Python branch (coverage.py)',
            layer: 'scripts',
            suiteCount: pySuites.length,
            testCount: pySuites.reduce(
                (sum, suite) => sum + suite.testCount,
                0
            ),
            unitCount: pyScripts.length + mjsScripts.length
        },
        uncovered,
        units
    };
}

/**
 * Build the complete repository test map from static files and ASTs.
 * @param repoRoot - Absolute path to the repository root.
 * @returns Structured map data and Prettier-aligned Markdown text.
 */
export function buildTestMap(repoRoot: string): TestMapResult {
    const ctx: LayerBuildContext = {
        byPath: indexTypeScript(repoRoot),
        domainBreak: readStrykerBreakThreshold(repoRoot, 'stryker.config.mjs'),
        repoRoot,
        toolsBreak: readStrykerBreakThreshold(
            repoRoot,
            'stryker.tools.config.mjs'
        )
    };
    const units: UnitRow[] = [];
    const layerSummaries: LayerSummary[] = [];
    const uncoveredUnits: string[] = [];

    for (const spec of LAYER_SPECS) {
        const layer = collectTsLayer(spec, ctx);

        units.push(...layer.units);
        layerSummaries.push(layer.summary);
        uncoveredUnits.push(...layer.uncovered);
    }

    const contractSuites = [...ctx.byPath.values()]
        .filter(
            (info) =>
                info.path.startsWith('src/__tests__/') &&
                info.path.endsWith('.test.ts')
        )
        .sort((a, b) => compareAscii(a.path, b.path));

    layerSummaries.push({
        floor: 'Architecture, CSP, CSS & docs contracts',
        layer: 'contracts',
        suiteCount: contractSuites.length,
        testCount: contractSuites.reduce(
            (sum, suite) => sum + suite.testCount,
            0
        ),
        unitCount: contractSuites.length
    });

    const scriptsLayer = collectScriptsLayer(repoRoot);

    units.push(...scriptsLayer.units);
    layerSummaries.push(scriptsLayer.summary);
    uncoveredUnits.push(...scriptsLayer.uncovered);

    const e2eSpecs = [...ctx.byPath.values()]
        .filter(
            (info) =>
                info.path.startsWith('e2e/') && info.path.endsWith('.spec.ts')
        )
        .sort((a, b) => compareAscii(a.path, b.path));

    layerSummaries.push({
        floor: 'Real-Chromium dist/ E2E',
        layer: 'e2e',
        suiteCount: e2eSpecs.length,
        testCount: e2eSpecs.reduce((sum, spec) => sum + spec.testCount, 0),
        unitCount: e2eSpecs.length
    });

    const totalUnits = layerSummaries.reduce(
        (sum, row) => sum + row.unitCount,
        0
    );
    const totalSuites = layerSummaries.reduce(
        (sum, row) => sum + row.suiteCount,
        0
    );
    const totalTests = layerSummaries.reduce(
        (sum, row) => sum + row.testCount,
        0
    );

    return {
        layers: layerSummaries,
        markdown: renderTestMapMarkdown({
            contractSuites,
            e2eSpecs,
            exemptions: COVERAGE_EXEMPTIONS,
            layerSummaries,
            totalSuites,
            totalTests,
            totalUnits,
            units
        }),
        totalSuites,
        totalTests,
        totalUnits,
        uncoveredUnits,
        units
    };
}

/**
 * Verify that `docs/TEST_MAP.md` exists, is up to date, and has zero uncovered units.
 * @param repoRoot - Absolute path to the repository root.
 * @returns Verification result and freshly generated Markdown text.
 */
export function verifyTestMap(repoRoot: string): {
    readonly errors: readonly string[];
    readonly markdown: string;
} {
    const result = buildTestMap(repoRoot);
    const errors: string[] = [];

    for (const unit of result.uncoveredUnits) {
        errors.push(`Production unit has no covering test suite: ${unit}`);
    }

    const mapPath = resolve(repoRoot, 'docs/TEST_MAP.md');

    if (!existsSync(mapPath)) {
        errors.push(
            'docs/TEST_MAP.md does not exist; run npm run generate:test-map'
        );
    } else if (
        readFileSync(mapPath, 'utf8').replace(/\r\n/gu, '\n') !==
        result.markdown
    ) {
        errors.push('docs/TEST_MAP.md is stale; run npm run generate:test-map');
    }

    return { errors, markdown: result.markdown };
}
