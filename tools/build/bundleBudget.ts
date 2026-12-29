import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

export const MAX_TOTAL_ASSET_GZIP_BYTES = 38 * 1024;
export const MAX_RECEIVER_STREAM_GZIP_BYTES = 32 * 1024;
export const MAX_RECEIVER_COLD_BOOT_GZIP_BYTES = 12 * 1024;
export const MAX_RECEIVER_HTML_GZIP_BYTES = 2 * 1024;

const FORBIDDEN_ALL_JS_TOKENS: readonly (readonly [string, string])[] = [
    [
        'link[rel="modulepreload"]',
        'must not include the Vite modulepreload polyfill'
    ],
    [
        'MutationObserver',
        'must not instantiate a MutationObserver modulepreload polyfill'
    ],
    ['importExternalTexture', 'must not bundle the pruned WebGPU renderer']
];

const FORBIDDEN_COLD_BOOT_TOKENS: readonly (readonly [string, string])[] = [
    ['isConfigSupported', 'must not eagerly bundle WebCodecs collector'],
    [
        'mediaCapabilities',
        'must not eagerly bundle MediaCapabilities collector'
    ],
    ['WEBGL_debug_renderer_info', 'must not eagerly bundle WebGL collector'],
    ['RTCPeerConnection', 'must not eagerly bundle WebRTC streaming engine'],
    ['importExternalTexture', 'must not eagerly bundle WebGPU video renderer'],
    ['overlayBadge', 'must not eagerly bundle the stats HUD']
];

const FORBIDDEN_STREAM_CHUNK_TOKENS: readonly (readonly [string, string])[] = [
    [
        'WEBGL_debug_renderer_info',
        'stream chunk must not bundle WebGL probe collector'
    ],
    ['encodeReport', 'stream chunk must not bundle probe report encoder']
];

const CAF_SDK_SRC_RE =
    /\bsrc="https:\/\/www\.gstatic\.com\/cast\/sdk\/libs\/caf_receiver\/v3\/cast_receiver_framework\.js"/u;

interface ScriptTagMatch {
    readonly index: number;
    readonly tag: string;
}

export interface BundleBudgetReport {
    readonly coldBootGzipBytes: number;
    readonly errors: readonly string[];
    readonly htmlGzipBytes: number;
    readonly streamAndBootGzipBytes: number;
    readonly totalAssetGzipBytes: number;
}

/**
 * Recursively collect every file path under a directory in sorted order.
 * @param directory - Absolute directory path to walk.
 * @returns Sorted list of absolute file paths.
 */
export function listFiles(directory: string): string[] {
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
export function gzipByteLength(content: Buffer): number {
    return gzipSync(content, { level: 9 }).byteLength;
}

/**
 * Extract relative asset paths referenced by script and link tags in built HTML.
 * @param html - Built HTML document.
 * @returns Unique relative asset paths starting with "./assets/".
 */
export function extractLocalAssetPaths(html: string): string[] {
    const paths = new Set<string>();

    html.replace(
        /(?:href|src)="(\.\/assets\/[^"]+)"/gu,
        (_match: string, assetPath: string): string => {
            paths.add(assetPath);

            return '';
        }
    );

    return [...paths].sort();
}

/**
 * Locate all opening `<script>` tags with their UTF-16 byte offsets.
 * @param html - Built HTML document.
 * @returns Ordered script tag matches.
 */
function findScriptTags(html: string): readonly ScriptTagMatch[] {
    const pattern = /<script\b[^>]*>/giu;
    const tags: ScriptTagMatch[] = [];

    for (
        let match = pattern.exec(html);
        match !== null;
        match = pattern.exec(html)
    ) {
        tags.push({ index: match.index, tag: match[0] });
    }

    return tags;
}

/**
 * Check all emitted JS and CSS assets against total gzip budget and forbidden
 * polyfill/renderer/LightningCSS tokens.
 * @param distDir - Path to the built dist/ directory.
 * @param errors - Mutable violation list.
 * @returns Combined gzip-9 byte size of all JS and CSS assets.
 */
function checkAllAssets(distDir: string, errors: string[]): number {
    const assets = listFiles(distDir).filter(
        (filePath) => filePath.endsWith('.js') || filePath.endsWith('.css')
    );

    if (assets.length === 0) {
        errors.push('No JS or CSS assets found in dist/');

        return 0;
    }

    let totalGzipBytes = 0;

    for (const assetPath of assets) {
        const raw = readFileSync(assetPath);
        const relPath = relative(distDir, assetPath);

        totalGzipBytes += gzipByteLength(raw);

        if (assetPath.endsWith('.js')) {
            const text = raw.toString('utf8');

            for (const [token, reason] of FORBIDDEN_ALL_JS_TOKENS) {
                if (text.includes(token)) {
                    errors.push(`${relPath} ${reason}`);
                }
            }
        } else if (raw.toString('utf8').includes('--lightningcss-light')) {
            errors.push(
                `${relPath} must not emit unused LightningCSS light-dark vars`
            );
        }
    }

    if (totalGzipBytes > MAX_TOTAL_ASSET_GZIP_BYTES) {
        errors.push(
            `Total JS+CSS gzip size ${totalGzipBytes} B exceeds ${MAX_TOTAL_ASSET_GZIP_BYTES} B`
        );
    }

    return totalGzipBytes;
}

/**
 * Verify that receiver index.html keeps a non-CORS gstatic preconnect,
 * deferred no-referrer non-CORS CAF SDK script, and module script after CAF.
 * @param html - Built dist/index.html text.
 * @param errors - Mutable violation list.
 */
function checkReceiverHtmlMarkup(html: string, errors: string[]): void {
    const linkTags = [...html.matchAll(/<link\b[^>]*>/giu)].map(
        (match) => match[0]
    );
    const preconnectTag = linkTags.find(
        (tag) =>
            /\brel="preconnect"/u.test(tag) &&
            /\bhref="https:\/\/www\.gstatic\.com"/u.test(tag)
    );

    if (preconnectTag === undefined) {
        errors.push('index.html is missing https://www.gstatic.com preconnect');
    } else if (/\bcrossorigin\b/u.test(preconnectTag)) {
        errors.push('index.html preconnect must not set crossorigin');
    }

    const scriptTags = findScriptTags(html);
    const cafScript = scriptTags.find((entry) =>
        CAF_SDK_SRC_RE.test(entry.tag)
    );
    const moduleScript = scriptTags.find((entry) =>
        /\btype="module"/u.test(entry.tag)
    );

    if (cafScript === undefined) {
        errors.push('index.html is missing the CAF v3 SDK script tag');
    } else {
        if (!/\bdefer\b/u.test(cafScript.tag)) {
            errors.push('CAF SDK script must be deferred');
        }

        if (!/\breferrerpolicy="no-referrer"/u.test(cafScript.tag)) {
            errors.push('CAF SDK script must set referrerpolicy="no-referrer"');
        }

        if (/\bcrossorigin\b/u.test(cafScript.tag)) {
            errors.push('CAF SDK script must not set crossorigin');
        }
    }

    if (moduleScript === undefined) {
        errors.push('index.html is missing the module entry script tag');
    } else if (
        cafScript !== undefined &&
        cafScript.index >= moduleScript.index
    ) {
        errors.push(
            'CAF SDK script must appear before the module entry script'
        );
    }
}

/**
 * Verify cold-boot asset gzip size and isolation from lazy probe/stream/HUD
 * modules.
 * @param distDir - Path to the built dist/ directory.
 * @param html - Built dist/index.html text.
 * @param errors - Mutable violation list.
 * @returns Cold-boot gzip-9 byte total.
 */
function checkColdBootAssets(
    distDir: string,
    html: string,
    errors: string[]
): number {
    const coldBootAssets = extractLocalAssetPaths(html);

    if (coldBootAssets.length === 0) {
        errors.push('index.html references no local ./assets/ files');

        return 0;
    }

    let coldBootGzipBytes = 0;

    for (const relAsset of coldBootAssets) {
        const raw = readFileSync(resolve(distDir, relAsset));

        coldBootGzipBytes += gzipByteLength(raw);

        if (relAsset.endsWith('.js')) {
            const text = raw.toString('utf8');

            for (const [token, reason] of FORBIDDEN_COLD_BOOT_TOKENS) {
                if (text.includes(token)) {
                    errors.push(`cold-boot chunk ${relAsset} ${reason}`);
                }
            }
        }
    }

    if (coldBootGzipBytes > MAX_RECEIVER_COLD_BOOT_GZIP_BYTES) {
        errors.push(
            `Cold-boot gzip size ${coldBootGzipBytes} B exceeds ${MAX_RECEIVER_COLD_BOOT_GZIP_BYTES} B`
        );
    }

    return coldBootGzipBytes;
}

/**
 * Verify the single split stream chunk stays isolated from probe modules and
 * within the combined stream + cold-boot gzip budget.
 * @param distDir - Path to the built dist/ directory.
 * @param coldBootGzipBytes - Cold-boot gzip-9 byte total.
 * @param errors - Mutable violation list.
 * @returns Combined cold-boot + stream chunk gzip-9 byte total.
 */
function checkStreamChunk(
    distDir: string,
    coldBootGzipBytes: number,
    errors: string[]
): number {
    const streamChunks = listFiles(join(distDir, 'assets')).filter((filePath) =>
        /[/\\]stream-[^/\\]+\.js$/u.test(filePath)
    );
    const [streamChunkPath, extraStreamChunk] = streamChunks;

    if (streamChunkPath === undefined || extraStreamChunk !== undefined) {
        errors.push(
            `Expected exactly 1 stream chunk in assets/, found ${streamChunks.length}`
        );

        return coldBootGzipBytes;
    }

    const streamRaw = readFileSync(streamChunkPath);
    const streamText = streamRaw.toString('utf8');

    for (const [token, reason] of FORBIDDEN_STREAM_CHUNK_TOKENS) {
        if (streamText.includes(token)) {
            errors.push(reason);
        }
    }

    const streamAndBootGzipBytes =
        coldBootGzipBytes + gzipByteLength(streamRaw);

    if (streamAndBootGzipBytes > MAX_RECEIVER_STREAM_GZIP_BYTES) {
        errors.push(
            `Stream+boot gzip size ${streamAndBootGzipBytes} B exceeds ${MAX_RECEIVER_STREAM_GZIP_BYTES} B`
        );
    }

    return streamAndBootGzipBytes;
}

/**
 * Verify all static production bundle gzip budgets, receiver HTML ordering and
 * split chunk isolation contracts against a built dist/ directory.
 * @param distDir - Path to the built dist/ directory.
 * @returns Measured gzip-9 byte totals and any contract violations.
 */
export function verifyBundleBudget(distDir: string): BundleBudgetReport {
    const errors: string[] = [];
    const totalAssetGzipBytes = checkAllAssets(distDir, errors);
    const htmlBuffer = readFileSync(join(distDir, 'index.html'));
    const htmlGzipBytes = gzipByteLength(htmlBuffer);

    if (htmlGzipBytes > MAX_RECEIVER_HTML_GZIP_BYTES) {
        errors.push(
            `Receiver index.html gzip size ${htmlGzipBytes} B exceeds ${MAX_RECEIVER_HTML_GZIP_BYTES} B`
        );
    }

    const html = htmlBuffer.toString('utf8');

    checkReceiverHtmlMarkup(html, errors);

    const coldBootGzipBytes = checkColdBootAssets(distDir, html, errors);
    const streamAndBootGzipBytes = checkStreamChunk(
        distDir,
        coldBootGzipBytes,
        errors
    );

    return {
        coldBootGzipBytes,
        errors,
        htmlGzipBytes,
        streamAndBootGzipBytes,
        totalAssetGzipBytes
    };
}
