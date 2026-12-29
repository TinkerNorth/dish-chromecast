import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    defineConfig,
    minifySync,
    type IndexHtmlTransformContext,
    type Plugin
} from 'vite';
import { pruneTokens } from './tools/design-tokens/pruneTokens.ts';
import { buildNotices } from './tools/notices/notices.ts';

const SCREEN_CSS = resolve(import.meta.dirname, 'src/css/screen.css');
const DYNAMIC_FACADE_RE =
    /^(?:import"[^"]+";)*export\{([A-Za-z0-9_$]+) as ([A-Za-z0-9_$]+)\}from"\.\/([^"]+)";?$/u;
const PASSTHROUGH_PRELOAD_RE =
    /([A-Za-z0-9_$]+)\(async\(\)=>\{let\{([A-Za-z0-9_$]+):([A-Za-z0-9_$]+)\}=await import\(([^)]+)\);return\{\2:\3\}\},\[\],import\.meta\.url\)/gu;
const LIGHTNINGCSS_LIGHT_DARK_RE =
    /--lightningcss-light:\s*;--lightningcss-dark:initial;/gu;
/**
 * Chunk-local private state/helper property names inside index-*.js that never
 * appear on wire JSON, CAF/DOM APIs, Reflect lookups or cross-chunk interfaces.
 */
const INDEX_INTERNAL_PROPS_RE = new RegExp(
    `^(?:${[
        'applicationState',
        'broadcastCustomMessage',
        'broadcastStatus',
        'cachedReport',
        'castRuntime',
        'checkNetwork',
        'cleanups',
        'controllerHint',
        'generation',
        'launchApp',
        'launchAppSenderId',
        'loaded',
        'onReady',
        'onSenderConnected',
        'onSenderDisconnected',
        'onShutdown',
        'ownerId',
        'pcName',
        'probeCancel',
        'probeWaiters',
        'readDisplay',
        'readStreamWords',
        'remainingSenders',
        'screenView',
        'setApp',
        'setHidden',
        'setHint',
        'setNotice',
        'startToken',
        'stopApplication',
        'subscribeSystemEvents',
        'timerIds',
        'unshown',
        'words',
        'yourPc'
    ].join('|')})$`,
    'u'
);
/**
 * Chunk-local private state/helper property names inside stream-*.js that never
 * appear on wire JSON, browser Web APIs, Reflect lookups or cross-chunk interfaces.
 */
const STREAM_INTERNAL_PROPS_RE = new RegExp(
    `^(?:${[
        'EncodedVideoChunkCtor',
        'VideoDecoderCtor',
        'arrivalE2eWindow',
        'audioInitError',
        'audioPipeline',
        'chainBroken',
        'chunkCtor',
        'clockPingFailures',
        'clockSync',
        'configFailures',
        'configGeneration',
        'configSupportCache',
        'configuredChannels',
        'configuredCodec',
        'configuredCodecName',
        'configuredDescription',
        'configuredSampleRate',
        'configuring',
        'configuringCodec',
        'createAndSetOffer',
        'decodeFpsWindow',
        'decodeWindow',
        'decoderConfig',
        'decoderConfiguredCodec',
        'decoderCtor',
        'decoderDescription',
        'decoderFailed',
        'decoderHealthySinceMs',
        'decoderLags',
        'decoderRecoveries',
        'delayedFrames',
        'drainDrops',
        'drawWindow',
        'drawnCount',
        'droppedCount',
        'droppedIncomplete',
        'e2eWindow',
        'explicitDescription',
        'hasRvfc',
        'hdr10Signaled',
        'inFlightDecode',
        'keyframeGate',
        'lastBitrateBytes',
        'lastBitrateKbps',
        'lastBitrateMs',
        'lastSubmittedFrameId',
        'matchDrawMs',
        'metaTable',
        'mountAudio',
        'mountCanvas',
        'mountVideo',
        'needsKeyFrame',
        'observeLiveness',
        'observedFrameId',
        'observedFrameStepUs',
        'onFirstPicture',
        'owedAtMs',
        'owedFrameId',
        'owedReason',
        'pendingDuringConfig',
        'pendingRafFrame',
        'pendingRafHandle',
        'pendingRafHostDrawMs',
        'pingSeq',
        'pingTimeouts',
        'presE2eWindow',
        'presentE2eWindow',
        'prevStats',
        'pruneExpired',
        'rafTracker',
        'reassembler',
        'recordSample',
        'reportFailed',
        'rttMinMs',
        'rvfcFpsWindow',
        'rvfcHandle',
        'rxInternalWindow',
        'setSrcObject',
        'takeNext',
        'timestampAnchor',
        'totalSamples',
        'unmount',
        'useDcAudio',
        'videoBytesReceived',
        'videoTimestampAnchor',
        'waitingSinceMs',
        'watchPeer'
    ].join('|')})$`,
    'u'
);
/** License texts that go out with every build, by their name in dist/. */
const LICENSE_TEXTS = Object.entries({
    'COPYING.GPL3.txt': 'COPYING.GPL3',
    'COPYING.LGPL3.txt': 'COPYING.LGPL3',
    'LICENSE.txt': 'LICENSE.md'
});
/**
 * What both pages load at once, in one chunk: apart, these small modules cost
 * more in requests and gzip headers than they hold.
 */
const PRELOAD_HELPER_ID = '\0vite/preload-helper.js';
const BOTH_PAGES_CHUNK = {
    name: 'screen',
    test: /\/(?:package\.json|src\/(?:domain\/report|probe\/cancel)\.ts)$/u
};
/**
 * Streaming engine, framing and stats HUD loaded only on STREAM_START so
 * streaming TVs stay isolated from probe-*.js (probe still shares three
 * domain helpers from this chunk).
 */
const STREAM_CHUNK = {
    name: 'stream',
    test: /\/src\/(?:app\/stream(?:Bundle|Hud)|domain\/(?:bytes|dhpp|dhwa|dhwc|dhwcReassembly|monotonicTimestamp|opusHead|overlay|rollingStats|serialNumber|streamLiveness|streamWords|webrtcStats)|stream\/|ui\/overlay)/u
};
/**
 * Capability probe modules loaded only by probe.html or an explicit PROBE
 * command on index.html.
 */
const PROBE_CHUNK = {
    name: 'probe',
    test: /\/src\/(?:app\/probePage|domain\/(?:jsonValue|reportTarget)|probe\/(?!cancel\.ts)|ui\/probeScreen)/u
};
const CSP_META_RE =
    /(<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*content=")([^"]*)(")/i;

/**
 * Relaxes a Content Security Policy string for Vite's local dev server by
 * permitting inline dev styles and the localhost HMR WebSocket.
 * @param policy - Strict production CSP directive list.
 * @returns Relaxed CSP directive list for local development.
 */
function relaxProbeDevCsp(policy: string): string {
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
 * @returns Serve-only Vite plugin.
 */
function probeDevCspPlugin(): Plugin {
    return {
        apply: 'serve',
        name: 'probe-dev-csp',
        transformIndexHtml(
            html: string,
            ctx: IndexHtmlTransformContext
        ): string {
            if (!ctx.path.endsWith('/probe.html')) {
                return html;
            }

            return html.replace(
                CSP_META_RE,
                (
                    _match: string,
                    prefix: string,
                    policy: string,
                    suffix: string
                ): string => `${prefix}${relaxProbeDevCsp(policy)}${suffix}`
            );
        }
    };
}

/**
 * Creates a Vite plugin that ships only the design tokens screen.css reads.
 * src/css/dish-tokens.css stays the design system's file, byte for byte.
 * @returns Vite plugin.
 */
function designTokensPlugin(): Plugin {
    return {
        enforce: 'pre',
        name: 'design-tokens',
        transform(code: string, id: string): string | null {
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
function noticesPlugin(): Plugin {
    const read = (path: string): Buffer =>
        readFileSync(resolve(import.meta.dirname, path));

    return {
        apply: 'build',
        generateBundle(): void {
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
function directDynamicImportPlugin(): Plugin {
    return {
        apply: 'build',
        enforce: 'pre',
        generateBundle(_options, bundle): void {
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
function stripEmptyCssCommentsPlugin(): Plugin {
    return {
        apply: 'build',
        enforce: 'post',
        generateBundle(_options, bundle): void {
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
 * Escape special regular expression characters in a literal text fragment.
 * @param text - Literal fragment to match.
 * @returns Escaped regular expression source string.
 */
function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * Tell whether any non-facade chunk statically imports internalAlias (or a
 * namespace import) from targetFile.
 * @param otherChunkCodes - Source code of every other chunk in the bundle.
 * @param targetFile - Target chunk filename inside assets/.
 * @param internalAlias - Minified export alias on targetFile.
 * @returns True when internalAlias must stay exported for static importers.
 */
function isExportImportedElsewhere(
    otherChunkCodes: readonly string[],
    targetFile: string,
    internalAlias: string
): boolean {
    const importRe = new RegExp(
        `import\\s*(?:\\*\\s*as\\s*[A-Za-z0-9_$]+|\\{([^}]*)\\})\\s*from\\s*["']\\./${escapeRegExp(targetFile)}["']`,
        'gu'
    );
    const memberRe = new RegExp(
        `(?:^|,)\\s*${escapeRegExp(internalAlias)}(?:\\s+as\\s+[A-Za-z0-9_$]+)?\\s*(?:,|$)`,
        'u'
    );

    for (const code of otherChunkCodes) {
        for (const match of code.matchAll(importRe)) {
            const specifiers = match[1];

            if (specifiers === undefined || memberRe.test(specifiers)) {
                return true;
            }
        }
    }

    return false;
}

/**
 * Resolve the local identifier inside a chunk's trailing export block for a
 * minified alias, replacing it with the public alias or appending the public
 * alias alongside it when another chunk still imports the internal alias.
 * @param targetCode - Target chunk source code.
 * @param internalAlias - Alias exported by the target chunk.
 * @param publicName - Export name required by callers of the facade chunk.
 * @param keepInternal - True when another non-facade chunk still imports internalAlias.
 * @returns Updated target chunk code, or null if the export block was not found.
 */
function addPublicExport(
    targetCode: string,
    internalAlias: string,
    publicName: string,
    keepInternal: boolean
): string | null {
    const match = /export\{([^}]+)\};?\s*$/u.exec(targetCode);

    if (match === null) {
        return null;
    }

    const list = match[1] ?? '';
    const entries = list.split(',');
    let foundIndex = -1;
    let localName: string | null = null;

    for (const [index, entry] of entries.entries()) {
        const parts = entry.split(' as ');
        const exported = parts[1] ?? parts[0];

        if (exported === internalAlias) {
            foundIndex = index;
            localName = parts[0] ?? null;
            break;
        }
    }

    if (localName === null || foundIndex === -1) {
        return null;
    }

    const aliasEntry =
        localName === publicName ? localName : `${localName} as ${publicName}`;
    const updatedEntries =
        keepInternal && internalAlias !== publicName
            ? [...entries, aliasEntry]
            : entries.map((entry, index) =>
                  index === foundIndex ? aliasEntry : entry
              );

    return `${targetCode.slice(0, match.index)}export{${updatedEntries.join(',')}};`;
}

/**
 * Folds pure 1-line dynamic-entry re-export facades produced by codeSplitting
 * groups directly into their target chunk and rewrites callers to import the
 * target chunk directly.
 * @returns Build-only post Vite plugin.
 */
function inlineDynamicFacadesPlugin(): Plugin {
    return {
        apply: 'build',
        generateBundle: {
            handler(_options, bundle): void {
                const rewrites: [string, string][] = [];

                for (const [key, item] of Object.entries(bundle)) {
                    if (item.type !== 'chunk' || !item.isDynamicEntry) {
                        continue;
                    }

                    const match = DYNAMIC_FACADE_RE.exec(item.code.trim());

                    if (match === null) {
                        continue;
                    }

                    const internalAlias = match[1] ?? '';
                    const publicName = match[2] ?? '';
                    const targetFile = match[3] ?? '';
                    const target = bundle[`assets/${targetFile}`];

                    if (target?.type !== 'chunk') {
                        continue;
                    }

                    const otherChunkCodes = Object.entries(bundle)
                        .filter(
                            ([otherKey, other]) =>
                                otherKey !== key && other.type === 'chunk'
                        )
                        .map(([, other]) =>
                            other.type === 'chunk' ? other.code : ''
                        );
                    const updatedCode = addPublicExport(
                        target.code,
                        internalAlias,
                        publicName,
                        isExportImportedElsewhere(
                            otherChunkCodes,
                            targetFile,
                            internalAlias
                        )
                    );

                    if (updatedCode === null) {
                        continue;
                    }

                    target.code = updatedCode;

                    const facadeBase = key.replace(/^assets\//u, '');

                    rewrites.push([`./${facadeBase}`, `./${targetFile}`]);
                    Reflect.deleteProperty(bundle, key);
                }

                for (const item of Object.values(bundle)) {
                    if (item.type !== 'chunk') {
                        continue;
                    }

                    for (const [fromPath, toPath] of rewrites) {
                        if (item.code.includes(fromPath)) {
                            item.code = item.code.replaceAll(fromPath, toPath);
                        }
                    }

                    const helpers = new Set<string>();

                    item.code = item.code.replace(
                        PASSTHROUGH_PRELOAD_RE,
                        (
                            _match: string,
                            helper: string,
                            _exp: string,
                            _local: string,
                            spec: string
                        ): string => {
                            helpers.add(helper);

                            return `import(${spec})`;
                        }
                    );

                    for (const helper of helpers) {
                        const escaped = escapeRegExp(helper);

                        if (
                            !new RegExp(`\\b${escaped}\\(`, 'u').test(item.code)
                        ) {
                            item.code = item.code
                                .replace(
                                    new RegExp(
                                        `(?:const|let|var) ${escaped}=[A-Za-z0-9_$]+=>[A-Za-z0-9_$]+\\(\\);`,
                                        'u'
                                    ),
                                    ''
                                )
                                .replace(
                                    new RegExp(
                                        `((?:const|let|var)\\s+)${escaped}=[A-Za-z0-9_$]+=>[A-Za-z0-9_$]+\\(\\),`,
                                        'u'
                                    ),
                                    '$1'
                                )
                                .replace(
                                    new RegExp(
                                        `,${escaped}=[A-Za-z0-9_$]+=>[A-Za-z0-9_$]+\\(\\)(?=[,;])`,
                                        'u'
                                    ),
                                    ''
                                );
                        }
                    }
                }

                for (const [key, item] of Object.entries(bundle)) {
                    if (item.type !== 'chunk' || item.isEntry) {
                        continue;
                    }

                    const exportMatch = /export\{([^}]+)\};?\s*$/u.exec(
                        item.code
                    );

                    if (exportMatch === null) {
                        continue;
                    }

                    const targetFile = key.replace(/^assets\//u, '');
                    const otherCodes = Object.entries(bundle)
                        .filter(
                            ([otherKey, other]) =>
                                otherKey !== key && other.type === 'chunk'
                        )
                        .map(([, other]) =>
                            other.type === 'chunk' ? other.code : ''
                        );
                    const dynamicImportRe = new RegExp(
                        `import\\([^)]*${escapeRegExp(targetFile)}`,
                        'u'
                    );
                    const kept = (exportMatch[1] ?? '')
                        .split(',')
                        .filter((entry) => {
                            const parts = entry.split(' as ');
                            const exported = parts[1] ?? parts[0] ?? '';

                            if (
                                exported.length > 2 &&
                                otherCodes.some((code) =>
                                    dynamicImportRe.test(code)
                                )
                            ) {
                                return true;
                            }

                            return isExportImportedElsewhere(
                                otherCodes,
                                targetFile,
                                exported
                            );
                        });

                    if (kept.length > 0) {
                        item.code = `${item.code.slice(0, exportMatch.index)}export{${kept.join(',')}};`;
                    }
                }
            },
            order: 'post'
        },
        name: 'inline-dynamic-facades'
    };
}

/**
 * Select the chunk-local internal property allowlist for one emitted chunk.
 * @param fileName - Emitted chunk path under dist/.
 * @returns Matching allowlist RegExp, or null to leave chunk properties intact.
 */
function internalPropsForChunk(fileName: string): RegExp | null {
    const base = fileName.replace(/^assets\//u, '');

    if (base.startsWith('index-')) {
        return INDEX_INTERNAL_PROPS_RE;
    }

    return base.startsWith('stream-') ? STREAM_INTERNAL_PROPS_RE : null;
}

/**
 * Mangles strictly allowlisted chunk-local private property names inside
 * index-*.js and stream-*.js using Rolldown's built-in OXC minifier so source
 * code stays readable while wire, DOM, CAF and cross-chunk APIs stay untouched.
 * @returns Build-only post Vite plugin.
 */
function mangleInternalPropsPlugin(): Plugin {
    return {
        apply: 'build',
        generateBundle: {
            handler(_options, bundle): void {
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
function stripLightningCssLightDarkPlugin(): Plugin {
    return {
        apply: 'build',
        enforce: 'post',
        generateBundle(_options, bundle): void {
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

export default defineConfig({
    base: './',
    build: {
        assetsInlineLimit: 1024,
        cssTarget: 'chrome90',
        emptyOutDir: true,
        modulePreload: {
            polyfill: false,
            resolveDependencies: (
                _filename: string,
                deps: string[],
                context: { readonly hostType: 'html' | 'js' }
            ): string[] => (context.hostType === 'html' ? deps : [])
        },
        outDir: '../dist',
        rolldownOptions: {
            input: {
                index: resolve(import.meta.dirname, 'src/index.html'),
                probe: resolve(import.meta.dirname, 'src/probe.html')
            },
            optimization: {
                inlineConst: true
            },
            output: {
                codeSplitting: {
                    groups: [BOTH_PAGES_CHUNK, STREAM_CHUNK, PROBE_CHUNK]
                }
            }
        },
        target: 'chrome90'
    },
    cacheDir: '../node_modules/.vite',
    plugins: [
        designTokensPlugin(),
        directDynamicImportPlugin(),
        inlineDynamicFacadesPlugin(),
        mangleInternalPropsPlugin(),
        noticesPlugin(),
        probeDevCspPlugin(),
        stripEmptyCssCommentsPlugin(),
        stripLightningCssLightDarkPlugin()
    ],
    root: 'src',
    server: {
        port: 9000
    }
});
