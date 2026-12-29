import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { DISH_NAMESPACE } from '../src/domain/protocol';
import {
    deliver,
    openReceiver,
    replyTo,
    useReceiverServer
} from './receiver.helpers';
import { DIST_DIR } from './support/server';

const MAX_TOTAL_ASSET_GZIP_BYTES = 38 * 1024;
const MAX_RECEIVER_STREAM_GZIP_BYTES = 32 * 1024;
const MAX_RECEIVER_COLD_BOOT_GZIP_BYTES = 12 * 1024;
const MAX_RECEIVER_HTML_GZIP_BYTES = 2 * 1024;

useReceiverServer();

/**
 * Recursively collect every file path under a directory in sorted order.
 * @param directory - Absolute directory path to walk.
 * @returns Sorted list of absolute file paths.
 */
function listFiles(directory: string): string[] {
    const entries = readdirSync(directory, { withFileTypes: true });
    const files: string[] = [];

    for (const entry of entries) {
        const fullPath = join(directory, entry.name);

        if (entry.isDirectory()) {
            files.push(...listFiles(fullPath));
        } else {
            files.push(fullPath);
        }
    }

    return files.sort();
}

/**
 * Compute the maximum-compression gzip byte length of a buffer.
 * @param content - Raw file bytes.
 * @returns Gzipped byte count.
 */
function gzipByteLength(content: Buffer): number {
    return gzipSync(content, { level: 9 }).byteLength;
}

/**
 * Extract relative asset paths referenced by script and link tags in built HTML.
 * @param html - Built HTML document.
 * @returns Unique relative asset paths starting with "./assets/".
 */
function extractLocalAssetPaths(html: string): string[] {
    const matches = html.matchAll(/(?:href|src)="(\.\/assets\/[^"]+)"/gu);
    const paths = new Set<string>();

    for (const match of matches) {
        const assetPath = match[1];

        if (assetPath !== undefined) {
            paths.add(assetPath);
        }
    }

    return [...paths].sort();
}

test('keeps total gzipped JS+CSS within budget, prunes WebGPU and LightningCSS light-dark vars, and emits zero modulepreload polyfill', () => {
    const assets = listFiles(DIST_DIR).filter(
        (filePath) => filePath.endsWith('.js') || filePath.endsWith('.css')
    );

    expect(assets.length).toBeGreaterThan(0);

    let totalGzipBytes = 0;

    for (const assetPath of assets) {
        const raw = readFileSync(assetPath);
        const relPath = relative(DIST_DIR, assetPath);

        totalGzipBytes += gzipByteLength(raw);

        if (assetPath.endsWith('.js')) {
            const text = raw.toString('utf8');

            expect(
                text,
                `${relPath} must not include the Vite modulepreload polyfill`
            ).not.toContain('link[rel="modulepreload"]');
            expect(
                text,
                `${relPath} must not instantiate a MutationObserver modulepreload polyfill`
            ).not.toContain('MutationObserver');
            expect(
                text,
                `${relPath} must not bundle the pruned WebGPU renderer`
            ).not.toContain('importExternalTexture');
        }

        if (assetPath.endsWith('.css')) {
            expect(
                raw.toString('utf8'),
                `${relPath} must not emit unused LightningCSS light-dark vars`
            ).not.toContain('--lightningcss-light');
        }
    }

    expect(totalGzipBytes).toBeLessThanOrEqual(MAX_TOTAL_ASSET_GZIP_BYTES);
});

test('keeps the receiver page with its inline glyph within budget', () => {
    expect(
        gzipByteLength(readFileSync(join(DIST_DIR, 'index.html')))
    ).toBeLessThanOrEqual(MAX_RECEIVER_HTML_GZIP_BYTES);
});

test('keeps receiver HTML non-blocking with matching non-CORS preconnect, deferred CAF SDK and lazy-loaded probe + stream chunks', () => {
    const html = readFileSync(join(DIST_DIR, 'index.html'), 'utf8');
    const linkTags = [...html.matchAll(/<link\b[^>]*>/gu)].map(
        (match) => match[0]
    );
    const preconnectTag = linkTags.find(
        (tag) =>
            /\brel="preconnect"/u.test(tag) &&
            /\bhref="https:\/\/www\.gstatic\.com"/u.test(tag)
    );

    expect(preconnectTag).toBeDefined();
    expect(preconnectTag).not.toMatch(/\bcrossorigin\b/u);

    const scriptMatches = [...html.matchAll(/<script\b[^>]*>/gu)];
    const cafScript = scriptMatches.find((match) =>
        /\bsrc="https:\/\/www\.gstatic\.com\/cast\/sdk\/libs\/caf_receiver\/v3\/cast_receiver_framework\.js"/u.test(
            match[0]
        )
    );
    const moduleScript = scriptMatches.find((match) =>
        /\btype="module"/u.test(match[0])
    );

    expect(cafScript).toBeDefined();
    expect(cafScript?.[0]).toMatch(/\bdefer\b/u);
    expect(cafScript?.[0]).toMatch(/\breferrerpolicy="no-referrer"/u);
    expect(cafScript?.[0]).not.toMatch(/\bcrossorigin\b/u);
    expect(moduleScript).toBeDefined();
    expect(cafScript?.index ?? -1).toBeLessThan(moduleScript?.index ?? -1);

    const coldBootAssets = extractLocalAssetPaths(html);

    expect(coldBootAssets.length).toBeGreaterThan(0);

    let coldBootGzipBytes = 0;

    for (const relAsset of coldBootAssets) {
        const raw = readFileSync(resolve(DIST_DIR, relAsset));

        coldBootGzipBytes += gzipByteLength(raw);

        if (relAsset.endsWith('.js')) {
            const text = raw.toString('utf8');

            expect(
                text,
                `cold-boot chunk ${relAsset} must not eagerly bundle WebCodecs collector`
            ).not.toContain('isConfigSupported');
            expect(
                text,
                `cold-boot chunk ${relAsset} must not eagerly bundle MediaCapabilities collector`
            ).not.toContain('mediaCapabilities');
            expect(
                text,
                `cold-boot chunk ${relAsset} must not eagerly bundle WebGL collector`
            ).not.toContain('WEBGL_debug_renderer_info');
            expect(
                text,
                `cold-boot chunk ${relAsset} must not eagerly bundle WebRTC streaming engine`
            ).not.toContain('RTCPeerConnection');
            expect(
                text,
                `cold-boot chunk ${relAsset} must not eagerly bundle WebGPU video renderer`
            ).not.toContain('importExternalTexture');
            expect(
                text,
                `cold-boot chunk ${relAsset} must not eagerly bundle the stats HUD`
            ).not.toContain('overlayBadge');
        }
    }

    expect(coldBootGzipBytes).toBeLessThanOrEqual(
        MAX_RECEIVER_COLD_BOOT_GZIP_BYTES
    );

    const streamChunks = listFiles(join(DIST_DIR, 'assets')).filter(
        (filePath) => /[/\\]stream-[^/\\]+\.js$/u.test(filePath)
    );

    expect(streamChunks).toHaveLength(1);

    const [streamChunkPath] = streamChunks;
    const streamRaw =
        streamChunkPath === undefined
            ? Buffer.alloc(0)
            : readFileSync(streamChunkPath);
    const streamText = streamRaw.toString('utf8');

    expect(streamText).not.toContain('WEBGL_debug_renderer_info');
    expect(streamText).not.toContain('encodeReport');
    expect(coldBootGzipBytes + gzipByteLength(streamRaw)).toBeLessThanOrEqual(
        MAX_RECEIVER_STREAM_GZIP_BYTES
    );
});

test('STREAM_START downloads the split stream chunk and never fetches probe assets', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate(() => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
    });

    await deliver(page, 'sender-1', {
        mode: 'webrtc-media',
        requestId: 'stream-only-start',
        type: 'STREAM_START'
    });
    expect((await replyTo(page, 'stream-only-start')).message['type']).toBe(
        'STREAM_OFFER'
    );
    expect(
        guards.requestedUrls.some((url) =>
            /\/assets\/stream-[^/]+\.js$/u.test(url)
        )
    ).toBe(true);
    expect(
        guards.requestedUrls.filter((url) =>
            /\/assets\/probe-[^/]+\.(?:js|css)$/u.test(url)
        )
    ).toEqual([]);

    await page.evaluate((namespace) => {
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'stream-only-stop',
            type: 'STREAM_STOP'
        });
    }, DISH_NAMESPACE);
    guards.assertClean();
});
