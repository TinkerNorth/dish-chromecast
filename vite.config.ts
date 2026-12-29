import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { inlineDynamicFacadesPlugin } from './tools/build/inlineDynamicFacades.ts';
import {
    designTokensPlugin,
    directDynamicImportPlugin,
    mangleInternalPropsPlugin,
    noticesPlugin,
    probeDevCspPlugin,
    stripEmptyCssCommentsPlugin,
    stripLightningCssLightDarkPlugin
} from './tools/build/plugins.ts';

/**
 * What both pages load at once, in one chunk: apart, these small modules cost
 * more in requests and gzip headers than they hold.
 */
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
        {
            ...probeDevCspPlugin((ctx): boolean =>
                ctx.path.endsWith('/probe.html')
            ),
            apply: 'serve'
        },
        stripEmptyCssCommentsPlugin(),
        stripLightningCssLightDarkPlugin()
    ],
    root: 'src',
    server: {
        port: 9000
    }
});
