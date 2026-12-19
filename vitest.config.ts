import { defineConfig } from 'vitest/config';

export default defineConfig({
    root: 'src',
    test: {
        coverage: {
            exclude: [
                '**/__tests__/**',
                'cast/types.ts',
                'probe/types.ts',
                'stream/types.ts',
                'main.ts',
                'probe.ts',
                'test/**'
            ],
            include: ['**/*.ts'],
            provider: 'v8',
            reporter: ['text', 'lcov', 'json-summary'],
            reportsDirectory: '../coverage',
            thresholds: {
                branches: 100,
                functions: 100,
                lines: 100,
                statements: 100
            }
        }
    }
});
