import eslint from '@eslint/js';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import { importX } from 'eslint-plugin-import-x';
import { jsdoc } from 'eslint-plugin-jsdoc';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import promise from 'eslint-plugin-promise';
import globals from 'globals';
import { configs as tsConfigs, parser as tsParser } from 'typescript-eslint';

const LAYER_ZONES = [
    {
        from: [
            './src/app',
            './src/cast',
            './src/probe',
            './src/stream',
            './src/ui',
            './src/main.ts',
            './src/probe.ts'
        ],
        message: 'src/domain must not import from outer layers.',
        target: './src/domain'
    },
    {
        from: [
            './src/app',
            './src/cast',
            './src/domain',
            './src/probe',
            './src/stream',
            './src/main.ts',
            './src/probe.ts'
        ],
        message: 'src/ui must not import from other application layers.',
        target: './src/ui'
    },
    {
        from: [
            './src/app',
            './src/probe',
            './src/stream',
            './src/ui',
            './src/main.ts',
            './src/probe.ts'
        ],
        message: 'src/cast may only import from src/cast and src/domain.',
        target: './src/cast'
    },
    {
        from: [
            './src/app',
            './src/cast',
            './src/stream',
            './src/ui',
            './src/main.ts',
            './src/probe.ts'
        ],
        message: 'src/probe may only import from src/probe and src/domain.',
        target: './src/probe'
    },
    {
        from: [
            './src/app',
            './src/cast',
            './src/probe',
            './src/ui',
            './src/main.ts',
            './src/probe.ts'
        ],
        message: 'src/stream may only import from src/stream and src/domain.',
        target: './src/stream'
    },
    {
        from: ['./src/main.ts', './src/probe.ts'],
        message: 'src/app must not import composition roots.',
        target: './src/app'
    },
    {
        from: './src/probe.ts',
        message: 'src/main.ts must not import src/probe.ts.',
        target: './src/main.ts'
    },
    {
        from: ['./src/cast', './src/stream', './src/main.ts'],
        message: 'src/probe.ts must not import CAF, stream or src/main.ts.',
        target: './src/probe.ts'
    }
];

const MODULE_BANNED_GLOBALS = [
    'atob',
    'btoa',
    'Buffer',
    'cancelAnimationFrame',
    'cast',
    'clearInterval',
    'clearTimeout',
    'CompressionStream',
    'crypto',
    'DecompressionStream',
    'document',
    'fetch',
    'globalThis',
    'history',
    'indexedDB',
    'localStorage',
    'location',
    'matchMedia',
    'navigator',
    'performance',
    'process',
    'requestAnimationFrame',
    'screen',
    'self',
    'sessionStorage',
    'setInterval',
    'setTimeout',
    'structuredClone',
    'TextDecoder',
    'TextEncoder',
    'window',
    'XMLHttpRequest'
];

export default [
    {
        ignores: [
            'dist/**',
            'coverage/**',
            'test-results/**',
            'playwright-report/**'
        ]
    },
    {
        linterOptions: {
            noInlineConfig: true,
            reportUnusedDisableDirectives: 'error'
        }
    },
    eslint.configs.recommended,
    jsdoc({ config: 'flat/recommended-typescript-error' }),
    ...tsConfigs.strictTypeChecked,
    ...tsConfigs.stylisticTypeChecked,
    promise.configs['flat/recommended'],
    importX.flatConfigs.recommended,
    importX.flatConfigs.typescript,
    eslintPluginPrettierRecommended,
    {
        settings: {
            'import-x/resolver-next': [
                createTypeScriptImportResolver({
                    alwaysTryTypes: true
                })
            ]
        }
    },
    {
        files: ['eslint.config.mjs'],
        ...tsConfigs.disableTypeChecked
    },
    {
        files: ['**/*.ts'],
        languageOptions: {
            globals: {
                ...globals.browser,
                ...globals.es2021
            },
            parser: tsParser,
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname
            }
        },
        rules: {
            '@typescript-eslint/consistent-type-assertions': [
                'error',
                { assertionStyle: 'never' }
            ],
            '@typescript-eslint/consistent-type-imports': 'error',
            '@typescript-eslint/explicit-function-return-type': 'error',
            '@typescript-eslint/no-explicit-any': 'error',
            '@typescript-eslint/no-shadow': 'error',
            '@typescript-eslint/no-unnecessary-type-assertion': 'error',
            '@typescript-eslint/no-unused-expressions': 'error',
            '@typescript-eslint/no-unused-vars': [
                'error',
                { argsIgnorePattern: '^_' }
            ],
            '@typescript-eslint/restrict-template-expressions': [
                'error',
                { allowBoolean: true, allowNumber: true }
            ],
            '@typescript-eslint/switch-exhaustiveness-check': 'error',
            curly: 'error',
            eqeqeq: ['error', 'always'],
            'import-x/newline-after-import': 'error',
            'import-x/no-cycle': 'error',
            'import-x/order': 'error',
            'jsdoc/check-indentation': 'error',
            'jsdoc/check-syntax': 'error',
            'jsdoc/require-description': 'error',
            'jsdoc/require-hyphen-before-param-description': 'error',
            'no-console': 'error',
            'no-eval': 'error',
            'no-param-reassign': 'error',
            'no-restricted-properties': [
                'error',
                {
                    message:
                        'Use textContent, createElement, replaceChildren or append instead of innerHTML.',
                    property: 'innerHTML'
                },
                {
                    message:
                        'Use textContent, createElement, replaceChildren or append instead of outerHTML.',
                    property: 'outerHTML'
                },
                {
                    message:
                        'Use createElement with append or replaceChildren instead of insertAdjacentHTML.',
                    property: 'insertAdjacentHTML'
                },
                {
                    message: 'Do not assign HTML strings to srcdoc.',
                    property: 'srcdoc'
                },
                {
                    message: 'Do not use document.write.',
                    object: 'document',
                    property: 'write'
                },
                {
                    message: 'Do not use document.writeln.',
                    object: 'document',
                    property: 'writeln'
                }
            ],
            'padding-line-between-statements': [
                'error',
                { blankLine: 'always', next: '*', prev: 'directive' },
                { blankLine: 'any', next: 'directive', prev: 'directive' },
                { blankLine: 'always', next: '*', prev: 'import' },
                { blankLine: 'any', next: 'import', prev: 'import' },
                {
                    blankLine: 'always',
                    next: ['const', 'let', 'var', 'export'],
                    prev: '*'
                },
                {
                    blankLine: 'always',
                    next: '*',
                    prev: ['const', 'let', 'var', 'export']
                },
                {
                    blankLine: 'any',
                    next: ['const', 'let', 'var', 'export'],
                    prev: ['const', 'let', 'var', 'export']
                },
                {
                    blankLine: 'always',
                    next: [
                        'if',
                        'class',
                        'for',
                        'do',
                        'while',
                        'switch',
                        'try'
                    ],
                    prev: '*'
                },
                {
                    blankLine: 'always',
                    next: '*',
                    prev: ['if', 'class', 'for', 'do', 'while', 'switch', 'try']
                },
                { blankLine: 'always', next: 'return', prev: '*' }
            ],
            'prefer-template': 'error',
            'promise/no-nesting': 'error',
            'promise/no-return-in-finally': 'error',
            'promise/prefer-await-to-callbacks': 'error',
            'promise/prefer-await-to-then': 'error',
            'sort-keys': [
                'error',
                'asc',
                { caseSensitive: false, minKeys: 2, natural: true }
            ],
            'sort-vars': 'error'
        }
    },
    {
        files: ['src/**/*.ts'],
        rules: {
            'import-x/no-restricted-paths': [
                'error',
                {
                    basePath: import.meta.dirname,
                    zones: LAYER_ZONES
                }
            ]
        }
    },
    {
        files: ['src/**/*.ts'],
        ignores: ['**/__tests__/**', 'src/test/**'],
        rules: {
            'import-x/no-extraneous-dependencies': [
                'error',
                { devDependencies: false }
            ],
            'import-x/no-restricted-paths': [
                'error',
                {
                    basePath: import.meta.dirname,
                    zones: [
                        ...LAYER_ZONES,
                        {
                            from: './src/test',
                            message:
                                'Runtime modules must not import from src/test.',
                            target: './src'
                        }
                    ]
                }
            ]
        }
    },
    {
        files: ['src/**/*.ts'],
        ignores: [
            '**/__tests__/**',
            'src/test/**',
            'src/main.ts',
            'src/probe.ts'
        ],
        rules: {
            'no-restricted-globals': ['error', ...MODULE_BANNED_GLOBALS]
        }
    },
    {
        files: ['src/main.ts'],
        rules: {
            'no-restricted-globals': [
                'error',
                'structuredClone',
                'process',
                'Buffer'
            ]
        }
    },
    {
        files: ['src/probe.ts'],
        rules: {
            'no-restricted-globals': [
                'error',
                'cast',
                'structuredClone',
                'process',
                'Buffer'
            ]
        }
    }
];
