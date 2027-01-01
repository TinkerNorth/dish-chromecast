export default {
    checkers: ['typescript'],
    coverageAnalysis: 'perTest',
    incrementalFile: 'reports/mutation/domain-incremental.json',
    jsonReporter: {
        fileName: 'reports/mutation/domain.json'
    },
    mutate: [
        'src/domain/**/*.ts',
        '!src/domain/**/__tests__/**',
        // Exclude localized UI copy tables (noisy string-literal mutants);
        // words.ts language matching (chooseScreenWords) is covered by words.test.ts at 100% V8.
        '!src/domain/words.ts',
        '!src/domain/streamWords.ts'
    ],
    reporters: ['clear-text', 'progress', 'json'],
    tempDirName: '.stryker-tmp/domain',
    testRunner: 'vitest',
    thresholds: {
        break: 90,
        high: 95,
        low: 90
    },
    timeoutFactor: 2.5,
    timeoutMS: 5000,
    tsconfigFile: 'tsconfig.test.json',
    vitest: {
        configFile: 'vitest.config.ts',
        related: true
    }
};
