import { resolve } from 'node:path';
import {
    defineConfig,
    type IndexHtmlTransformContext,
    type Plugin
} from 'vite';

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

export default defineConfig({
    base: './',
    build: {
        assetsInlineLimit: 1024,
        cssTarget: 'chrome90',
        emptyOutDir: true,
        modulePreload: { polyfill: false },
        outDir: '../dist',
        rolldownOptions: {
            input: {
                index: resolve(import.meta.dirname, 'src/index.html'),
                probe: resolve(import.meta.dirname, 'src/probe.html')
            }
        },
        target: 'chrome90'
    },
    cacheDir: '../node_modules/.vite',
    plugins: [probeDevCspPlugin()],
    root: 'src',
    server: {
        port: 9000
    }
});
