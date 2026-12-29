import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { minifySync, type Plugin } from 'vite';
import { pruneTokens } from '../design-tokens/pruneTokens.ts';
import { buildNotices } from '../notices/notices.ts';
import { findCspMetaElement, transformHtmlDocument } from './htmlDoc.ts';
import { internalPropsForChunk } from './mangleAllowlist.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const SCREEN_CSS = resolve(REPO_ROOT, 'src/css/screen.css');
const PRELOAD_HELPER_ID = '\0vite/preload-helper.js';
const LIGHTNINGCSS_LIGHT_DARK_RE =
    /--lightningcss-light:\s*;--lightningcss-dark:initial;/gu;

/** License texts that go out with every build, by their name in dist/. */
const LICENSE_TEXTS = Object.entries({
    'COPYING.GPL3.txt': 'COPYING.GPL3',
    'COPYING.LGPL3.txt': 'COPYING.LGPL3',
    'LICENSE.txt': 'LICENSE.md'
});

export interface HtmlPathContext {
    readonly path: string;
}

export interface WatchFileContext {
    readonly addWatchFile: (id: string) => void;
}

export interface EmittedAssetSpec {
    readonly fileName: string;
    readonly source: Buffer | string;
    readonly type: 'asset';
}

export interface EmitAssetContext {
    readonly emitFile: (asset: EmittedAssetSpec) => unknown;
}

export interface ErrorPluginContext {
    readonly error: (message: string) => never;
}

export interface DynamicImportChunkItem {
    readonly fileName: string;
    readonly isDynamicEntry: boolean;
    readonly type: 'chunk';
    readonly viteMetadata?: {
        readonly importedCss: ReadonlySet<string>;
    };
}

export interface GenericAssetItem {
    readonly type: 'asset';
}

export type DynamicImportBundle = Readonly<
    Record<string, DynamicImportChunkItem | GenericAssetItem>
>;

export interface MutableCodeChunkItem {
    code: string;
    readonly fileName: string;
    readonly type: 'chunk';
}

export type CodeChunkBundle = Readonly<
    Record<string, GenericAssetItem | MutableCodeChunkItem>
>;

export interface MutableCssAssetItem {
    readonly fileName: string;
    source: string | Uint8Array;
    readonly type: 'asset';
}

export interface GenericChunkItem {
    readonly type: 'chunk';
}

export type CssAssetBundle = Readonly<
    Record<string, GenericChunkItem | MutableCssAssetItem>
>;

export interface ProbeDevCspPlugin extends Pick<Plugin, 'apply' | 'name'> {
    readonly transformIndexHtml: (html: string, ctx: HtmlPathContext) => string;
}

export interface DesignTokensPlugin extends Pick<Plugin, 'enforce' | 'name'> {
    readonly transform: (
        this: WatchFileContext,
        code: string,
        id: string
    ) => string | null;
}

export interface NoticesPlugin extends Pick<Plugin, 'apply' | 'name'> {
    readonly generateBundle: (this: EmitAssetContext) => void;
}

export interface DirectDynamicImportPlugin extends Pick<
    Plugin,
    'apply' | 'enforce' | 'name'
> {
    readonly generateBundle: (
        this: ErrorPluginContext,
        _options: unknown,
        bundle: DynamicImportBundle
    ) => void;
    readonly load: (id: string) => string | null;
}

export interface StripEmptyCssCommentsPlugin extends Pick<
    Plugin,
    'apply' | 'enforce' | 'name'
> {
    readonly generateBundle: (
        _options: unknown,
        bundle: CodeChunkBundle
    ) => void;
}

export interface MangleInternalPropsPlugin extends Pick<
    Plugin,
    'apply' | 'name'
> {
    readonly generateBundle: {
        readonly handler: (
            this: ErrorPluginContext,
            _options: unknown,
            bundle: CodeChunkBundle
        ) => void;
        readonly order: 'post';
    };
}

export interface StripLightningCssLightDarkPlugin extends Pick<
    Plugin,
    'apply' | 'enforce' | 'name'
> {
    readonly generateBundle: (
        _options: unknown,
        bundle: CssAssetBundle
    ) => void;
}

/**
 * Default HTML path predicate matching Vite's served probe page.
 * @param ctx - Index HTML transform context.
 * @returns True when the served path targets probe.html.
 */
function isProbeHtmlPath(ctx: HtmlPathContext): boolean {
    return ctx.path.endsWith('/probe.html');
}

/**
 * Relaxes a Content Security Policy string for Vite's local dev server by
 * permitting inline dev styles and the localhost HMR WebSocket.
 * @param policy - Strict production CSP directive list.
 * @returns Relaxed CSP directive list for local development.
 */
export function relaxProbeDevCsp(policy: string): string {
    const directives = policy
        .split(';')
        .map((directive: string): string => directive.trim())
        .filter((directive: string): boolean => directive.length > 0);
    const hasConnectSrc = directives.some((directive: string): boolean =>
        directive.startsWith('connect-src ')
    );
    const updated = directives.map((directive: string): string => {
        if (directive.startsWith('style-src ')) {
            return directive.includes("'unsafe-inline'")
                ? directive
                : `${directive} 'unsafe-inline'`;
        }

        if (directive.startsWith('connect-src ')) {
            return directive.includes('ws://localhost:*')
                ? directive
                : `${directive} ws://localhost:*`;
        }

        return directive;
    });

    if (!hasConnectSrc) {
        updated.push("connect-src 'self' ws://localhost:*");
    }

    return updated.join('; ');
}

/**
 * Creates a serve-only Vite plugin that relaxes probe.html's strict CSP during
 * `npm start` for Vite's injected dev CSS and HMR socket, while leaving
 * production builds untouched.
 * @param isTarget - Predicate selecting HTML pages whose CSP is relaxed.
 * @returns Serve-only Vite plugin.
 */
export function probeDevCspPlugin(
    isTarget: (ctx: HtmlPathContext) => boolean = isProbeHtmlPath
): ProbeDevCspPlugin {
    return {
        apply: 'serve',
        name: 'probe-dev-csp',
        transformIndexHtml(html: string, ctx: HtmlPathContext): string {
            if (!isTarget(ctx)) {
                return html;
            }

            return transformHtmlDocument(html, (document) => {
                const meta = findCspMetaElement(document);

                if (meta === null) {
                    return false;
                }

                const policy = meta.getAttribute('content');

                if (policy === null) {
                    return false;
                }

                meta.setAttribute('content', relaxProbeDevCsp(policy));

                return true;
            });
        }
    };
}

/**
 * Creates a Vite plugin that ships only the design tokens screen.css reads.
 * src/css/dish-tokens.css stays the design system's file, byte for byte.
 * @returns Vite plugin.
 */
export function designTokensPlugin(): DesignTokensPlugin {
    return {
        enforce: 'pre',
        name: 'design-tokens',
        transform(
            this: WatchFileContext,
            code: string,
            id: string
        ): string | null {
            if (!id.replace(/\\/gu, '/').endsWith('/dish-tokens.css')) {
                return null;
            }

            this.addWatchFile(SCREEN_CSS);

            return pruneTokens(code, readFileSync(SCREEN_CSS, 'utf8'));
        }
    };
}

/**
 * Creates a build-only Vite plugin that puts the license texts and the notices
 * beside the pages. No page refers to them.
 * @returns Build-only Vite plugin.
 */
export function noticesPlugin(): NoticesPlugin {
    const read = (path: string): Buffer =>
        readFileSync(resolve(REPO_ROOT, path));

    return {
        apply: 'build',
        generateBundle(this: EmitAssetContext): void {
            for (const [fileName, path] of LICENSE_TEXTS) {
                this.emitFile({ fileName, source: read(path), type: 'asset' });
            }

            this.emitFile({
                fileName: 'NOTICES.txt',
                source: buildNotices(
                    read('package.json').toString('utf8'),
                    read('src/css/dish-tokens.css').toString('utf8')
                ),
                type: 'asset'
            });
        },
        name: 'notices'
    };
}

/**
 * Replaces Vite's runtime __vitePreload helper with a direct passthrough when
 * dynamic imports carry no JS preload deps and no lazy CSS assets. Fails the
 * build if any dynamically imported chunk ever acquires CSS so styles can
 * never be silently skipped.
 * @returns Build-only Vite plugin.
 */
export function directDynamicImportPlugin(): DirectDynamicImportPlugin {
    return {
        apply: 'build',
        enforce: 'pre',
        generateBundle(
            this: ErrorPluginContext,
            _options: unknown,
            bundle: DynamicImportBundle
        ): void {
            for (const item of Object.values(bundle)) {
                if (
                    item.type === 'chunk' &&
                    item.isDynamicEntry &&
                    (item.viteMetadata?.importedCss.size ?? 0) > 0
                ) {
                    this.error(
                        `Dynamic chunk ${item.fileName} imports CSS; directDynamicImportPlugin cannot strip preload helper`
                    );
                }
            }
        },
        load(id: string): string | null {
            if (id !== PRELOAD_HELPER_ID) {
                return null;
            }

            return 'export const __vitePreload = (baseModule) => baseModule();';
        },
        name: 'direct-dynamic-import'
    };
}

/**
 * Strips Vite's empty-CSS placeholder comments emitted after CSS extraction.
 * @returns Build-only post Vite plugin.
 */
export function stripEmptyCssCommentsPlugin(): StripEmptyCssCommentsPlugin {
    return {
        apply: 'build',
        enforce: 'post',
        generateBundle(_options: unknown, bundle: CodeChunkBundle): void {
            for (const item of Object.values(bundle)) {
                if (
                    item.type === 'chunk' &&
                    item.code.includes('/* empty css')
                ) {
                    item.code = item.code.replace(
                        /\/\* empty css\s*\*\//gu,
                        ''
                    );
                }
            }
        },
        name: 'strip-empty-css-comments'
    };
}

/**
 * Mangles strictly allowlisted chunk-local private property names inside
 * index-*.js and stream-*.js using Rolldown's built-in OXC minifier so source
 * code stays readable while wire, DOM, CAF and cross-chunk APIs stay untouched.
 * @returns Build-only post Vite plugin.
 */
export function mangleInternalPropsPlugin(): MangleInternalPropsPlugin {
    return {
        apply: 'build',
        generateBundle: {
            handler(
                this: ErrorPluginContext,
                _options: unknown,
                bundle: CodeChunkBundle
            ): void {
                for (const item of Object.values(bundle)) {
                    if (item.type !== 'chunk') {
                        continue;
                    }

                    const include = internalPropsForChunk(item.fileName);

                    if (include === null) {
                        continue;
                    }

                    const result = minifySync(item.fileName, item.code, {
                        compress: { target: 'chrome90' },
                        mangle: { toplevel: true },
                        mangleProps: { include },
                        module: true
                    });

                    if (result.errors.length > 0) {
                        this.error(
                            `mangleInternalPropsPlugin failed on ${item.fileName}`
                        );
                    }

                    item.code = result.code;
                }
            },
            order: 'post'
        },
        name: 'mangle-internal-props'
    };
}

/**
 * Strips LightningCSS's unused light-dark helper custom properties emitted
 * alongside color-scheme declarations when targeting Chrome 90.
 * @returns Build-only post Vite plugin.
 */
export function stripLightningCssLightDarkPlugin(): StripLightningCssLightDarkPlugin {
    return {
        apply: 'build',
        enforce: 'post',
        generateBundle(_options: unknown, bundle: CssAssetBundle): void {
            for (const item of Object.values(bundle)) {
                if (
                    item.type === 'asset' &&
                    item.fileName.endsWith('.css') &&
                    typeof item.source === 'string' &&
                    item.source.includes('--lightningcss-light:')
                ) {
                    item.source = item.source.replace(
                        LIGHTNINGCSS_LIGHT_DARK_RE,
                        ''
                    );
                }
            }
        },
        name: 'strip-lightningcss-light-dark'
    };
}
