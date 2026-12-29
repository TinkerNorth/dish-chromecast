import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
    designTokensPlugin,
    directDynamicImportPlugin,
    mangleInternalPropsPlugin,
    noticesPlugin,
    probeDevCspPlugin,
    relaxProbeDevCsp,
    stripEmptyCssCommentsPlugin,
    stripLightningCssLightDarkPlugin,
    type CodeChunkBundle,
    type CssAssetBundle,
    type DynamicImportBundle,
    type EmittedAssetSpec
} from '../plugins.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

/**
 * Create a plugin error context that throws an Error with the reported message.
 * @returns ErrorPluginContext whose `error` method throws.
 */
function makeErrorContext(): { readonly error: (message: string) => never } {
    return {
        error(message: string): never {
            throw new Error(message);
        }
    };
}

describe('relaxProbeDevCsp', () => {
    test('permits dev inline styles and localhost HMR socket without weakening other directives', () => {
        const strict =
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; ";

        expect(relaxProbeDevCsp(strict)).toBe(
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'self' ws://localhost:*"
        );
    });

    test('extends an existing connect-src directive instead of duplicating it', () => {
        const withConnect = "style-src 'self'; connect-src 'self'";

        expect(relaxProbeDevCsp(withConnect)).toBe(
            "style-src 'self' 'unsafe-inline'; connect-src 'self' ws://localhost:*"
        );
    });

    test('is idempotent when unsafe-inline and localhost WebSocket are already allowed', () => {
        const alreadyRelaxed =
            "style-src 'self' 'unsafe-inline'; connect-src 'self' ws://localhost:*";

        expect(relaxProbeDevCsp(alreadyRelaxed)).toBe(alreadyRelaxed);
    });
});

describe('probeDevCspPlugin', () => {
    test('relaxes CSP only on served probe.html by default', () => {
        const plugin = probeDevCspPlugin();
        const html =
            '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'self\'" /></head>';

        expect(plugin.apply).toBe('serve');
        expect(plugin.name).toBe('probe-dev-csp');
        expect(plugin.transformIndexHtml(html, { path: '/index.html' })).toBe(
            html
        );
        expect(
            plugin.transformIndexHtml(html, { path: '/probe.html' })
        ).toContain("style-src 'self' 'unsafe-inline'");
        expect(
            plugin.transformIndexHtml(html, { path: '/probe.html' })
        ).toContain("connect-src 'self' ws://localhost:*");
        expect(
            plugin.transformIndexHtml('<head></head>', { path: '/probe.html' })
        ).toBe('<head></head>');
        expect(
            plugin.transformIndexHtml(
                '<head><meta name="referrer" content="no-referrer" /><meta http-equiv="Content-Security-Policy" /></head>',
                { path: '/probe.html' }
            )
        ).toBe(
            '<head><meta name="referrer" content="no-referrer" /><meta http-equiv="Content-Security-Policy" /></head>'
        );
    });

    test('handles reversed attributes, single quotes, and commented-out CSP metas', () => {
        const plugin = probeDevCspPlugin();
        const reversed =
            "<!doctype html><html><head><meta content=\"default-src 'none'; style-src 'self'\" http-equiv='content-security-policy' /></head><body></body></html>";
        const commented =
            '<!doctype html><html><head><!-- <meta http-equiv="Content-Security-Policy" content="style-src \'self\'" /> --></head><body></body></html>';

        const relaxed = plugin.transformIndexHtml(reversed, {
            path: '/probe.html'
        });

        expect(relaxed).toContain("style-src 'self' 'unsafe-inline'");
        expect(relaxed).toContain("connect-src 'self' ws://localhost:*");
        expect(
            plugin.transformIndexHtml(commented, { path: '/probe.html' })
        ).toBe(commented);
    });

    test('supports an explicit path predicate', () => {
        const plugin = probeDevCspPlugin((ctx) => ctx.path === '/custom.html');
        const html =
            '<meta http-equiv="Content-Security-Policy" content="style-src \'self\'" />';

        expect(
            plugin.transformIndexHtml(html, { path: '/custom.html' })
        ).toContain("'unsafe-inline'");
        expect(plugin.transformIndexHtml(html, { path: '/probe.html' })).toBe(
            html
        );
    });
});

describe('designTokensPlugin', () => {
    test('prunes dish-tokens.css on POSIX and Windows paths and watches screen.css', () => {
        const plugin = designTokensPlugin();
        const watched: string[] = [];
        const ctx = {
            addWatchFile(id: string): void {
                watched.push(id);
            }
        };
        const tokens = readFileSync(
            resolve(REPO_ROOT, 'src/css/dish-tokens.css'),
            'utf8'
        );

        expect(
            plugin.transform.call(ctx, 'body{}', '/src/css/screen.css')
        ).toBeNull();

        const prunedPosix = plugin.transform.call(
            ctx,
            tokens,
            '/repo/src/css/dish-tokens.css'
        );
        const prunedWin = plugin.transform.call(
            ctx,
            tokens,
            'D:\\repo\\src\\css\\dish-tokens.css'
        );

        expect(prunedPosix).not.toBeNull();
        expect(prunedPosix).toBe(prunedWin);
        expect(prunedPosix).not.toContain('color-scheme: light');
        expect(watched).toHaveLength(2);
    });
});

describe('noticesPlugin', () => {
    test('emits license texts and generated NOTICES.txt', () => {
        const plugin = noticesPlugin();
        const emitted: EmittedAssetSpec[] = [];

        plugin.generateBundle.call({
            emitFile(asset: EmittedAssetSpec): string {
                emitted.push(asset);

                return asset.fileName;
            }
        });

        expect(emitted.map((item) => item.fileName)).toEqual([
            'COPYING.GPL3.txt',
            'COPYING.LGPL3.txt',
            'LICENSE.txt',
            'NOTICES.txt'
        ]);

        const notices = emitted.find((item) => item.fileName === 'NOTICES.txt');

        expect(notices?.source).toContain('dish-chromecast');
    });
});

describe('directDynamicImportPlugin', () => {
    test('replaces Vite preload helper and rejects dynamic chunks importing CSS', () => {
        const plugin = directDynamicImportPlugin();
        const errCtx = makeErrorContext();

        expect(plugin.load('\0vite/preload-helper.js')).toBe(
            'export const __vitePreload = (baseModule) => baseModule();'
        );
        expect(plugin.load('src/main.ts')).toBeNull();

        const okBundle: DynamicImportBundle = {
            'assets/a.css': { type: 'asset' },
            'assets/entry.js': {
                fileName: 'assets/entry.js',
                isDynamicEntry: false,
                type: 'chunk'
            },
            'assets/lazy-empty.js': {
                fileName: 'assets/lazy-empty.js',
                isDynamicEntry: true,
                type: 'chunk',
                viteMetadata: { importedCss: new Set() }
            },
            'assets/lazy-nometa.js': {
                fileName: 'assets/lazy-nometa.js',
                isDynamicEntry: true,
                type: 'chunk'
            }
        };

        expect(() => {
            plugin.generateBundle.call(errCtx, {}, okBundle);
        }).not.toThrow();

        const badBundle: DynamicImportBundle = {
            'assets/lazy-css.js': {
                fileName: 'assets/lazy-css.js',
                isDynamicEntry: true,
                type: 'chunk',
                viteMetadata: { importedCss: new Set(['assets/lazy.css']) }
            }
        };

        expect(() => {
            plugin.generateBundle.call(errCtx, {}, badBundle);
        }).toThrow('Dynamic chunk assets/lazy-css.js imports CSS');
    });
});

describe('stripEmptyCssCommentsPlugin', () => {
    test('removes empty CSS placeholder comments from chunks only', () => {
        const plugin = stripEmptyCssCommentsPlugin();
        const withComment = {
            code: '/* empty css */const a=1;/* empty css   */',
            fileName: 'assets/index-1.js',
            type: 'chunk' as const
        };
        const clean = {
            code: 'const b=2;',
            fileName: 'assets/stream-1.js',
            type: 'chunk' as const
        };
        const bundle: CodeChunkBundle = {
            'assets/index-1.js': withComment,
            'assets/screen.css': { type: 'asset' },
            'assets/stream-1.js': clean
        };

        plugin.generateBundle({}, bundle);

        expect(withComment.code).toBe('const a=1;');
        expect(clean.code).toBe('const b=2;');
    });
});

describe('mangleInternalPropsPlugin', () => {
    test('mangles allowlisted properties in index and stream chunks and fails on syntax errors', () => {
        const plugin = mangleInternalPropsPlugin();
        const errCtx = makeErrorContext();
        const indexChunk = {
            code: 'export function f(x){return x.screenView+x.requestId;}',
            fileName: 'assets/index-1.js',
            type: 'chunk' as const
        };
        const streamChunk = {
            code: 'export function g(x){return x.audioPipeline+x.sessionId;}',
            fileName: 'assets/stream-1.js',
            type: 'chunk' as const
        };
        const probeChunk = {
            code: 'export function h(x){return x.screenView;}',
            fileName: 'assets/probe-1.js',
            type: 'chunk' as const
        };
        const bundle: CodeChunkBundle = {
            'assets/index-1.js': indexChunk,
            'assets/probe-1.js': probeChunk,
            'assets/screen.css': { type: 'asset' },
            'assets/stream-1.js': streamChunk
        };

        plugin.generateBundle.handler.call(errCtx, {}, bundle);

        expect(indexChunk.code).not.toContain('screenView');
        expect(indexChunk.code).toContain('requestId');
        expect(streamChunk.code).not.toContain('audioPipeline');
        expect(streamChunk.code).toContain('sessionId');
        expect(probeChunk.code).toContain('screenView');

        const brokenBundle: CodeChunkBundle = {
            'assets/index-bad.js': {
                code: 'export function ( {',
                fileName: 'assets/index-bad.js',
                type: 'chunk'
            }
        };

        expect(() => {
            plugin.generateBundle.handler.call(errCtx, {}, brokenBundle);
        }).toThrow('mangleInternalPropsPlugin failed on assets/index-bad.js');
    });
});

describe('stripLightningCssLightDarkPlugin', () => {
    test('strips unused LightningCSS light-dark custom properties from string CSS assets only', () => {
        const plugin = stripLightningCssLightDarkPlugin();
        const cssWithVar = {
            fileName: 'assets/screen-1.css',
            source: ':root{color-scheme:dark;--lightningcss-light: ;--lightningcss-dark:initial;color:#fff}',
            type: 'asset' as const
        };
        const cssClean = {
            fileName: 'assets/other.css',
            source: ':root{color:#fff}',
            type: 'asset' as const
        };
        const cssBytes = {
            fileName: 'assets/raw.css',
            source: new Uint8Array([1, 2, 3]),
            type: 'asset' as const
        };
        const txtAsset = {
            fileName: 'NOTICES.txt',
            source: '--lightningcss-light: ;--lightningcss-dark:initial;',
            type: 'asset' as const
        };
        const bundle: CssAssetBundle = {
            'assets/index.js': { type: 'chunk' },
            'assets/other.css': cssClean,
            'assets/raw.css': cssBytes,
            'assets/screen-1.css': cssWithVar,
            'NOTICES.txt': txtAsset
        };

        plugin.generateBundle({}, bundle);

        expect(cssWithVar.source).toBe(':root{color-scheme:dark;color:#fff}');
        expect(cssClean.source).toBe(':root{color:#fff}');
        expect(cssBytes.source).toEqual(new Uint8Array([1, 2, 3]));
        expect(txtAsset.source).toContain('--lightningcss-light:');
    });
});
