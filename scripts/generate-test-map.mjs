import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildTestMap, verifyTestMap } from '../tools/build/testMap.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const checkOnly = process.argv.includes('--check');

if (checkOnly) {
    const { errors } = verifyTestMap(repoRoot);

    if (errors.length > 0) {
        for (const error of errors) {
            process.stderr.write(`test-map error: ${error}\n`);
        }

        process.exit(1);
    }

    process.stdout.write('docs/TEST_MAP.md is up to date.\n');
} else {
    const result = buildTestMap(repoRoot);

    if (result.uncoveredUnits.length > 0) {
        for (const unit of result.uncoveredUnits) {
            process.stderr.write(
                `test-map error: production unit has no covering test suite: ${unit}\n`
            );
        }

        process.exit(1);
    }

    writeFileSync(
        resolve(repoRoot, 'docs/TEST_MAP.md'),
        result.markdown,
        'utf8'
    );
    process.stdout.write(
        `Generated docs/TEST_MAP.md (${result.totalUnits} units, ${result.totalSuites} suites, ${result.totalTests} tests).\n`
    );
}
