export default {
    checkers: ['typescript'],
    coverageAnalysis: 'perTest',
    incrementalFile: 'reports/mutation/tools-incremental.json',
    jsonReporter: {
        fileName: 'reports/mutation/tools.json'
    },
    mutate: [
        'tools/cast-bridge/castMessage.ts',
        'tools/cast-bridge/deviceAuth.ts',
        'tools/cast-bridge/dns.ts',
        'tools/cast-bridge/frames.ts',
        'tools/cast-bridge/protobuf.ts'
    ],
    reporters: ['clear-text', 'progress', 'json'],
    tempDirName: '.stryker-tmp/tools',
    testRunner: 'vitest',
    thresholds: {
        break: 90,
        high: 95,
        low: 90
    },
    timeoutFactor: 2.5,
    timeoutMS: 5000,
    tsconfigFile: 'tsconfig.node.json',
    vitest: {
        configFile: 'vitest.tools.mutation.config.ts',
        related: true
    }
};
