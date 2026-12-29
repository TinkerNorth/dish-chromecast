import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
    extractLocalAssetPaths,
    gzipByteLength,
    listFiles,
    MAX_RECEIVER_COLD_BOOT_GZIP_BYTES,
    MAX_RECEIVER_HTML_GZIP_BYTES,
    MAX_RECEIVER_STREAM_GZIP_BYTES,
    MAX_TOTAL_ASSET_GZIP_BYTES,
    verifyBundleBudget
} from '../bundleBudget.ts';

const VALID_HTML = [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<link rel="preconnect" href="https://www.gstatic.com" />',
    '<link rel="stylesheet" href="./assets/screen-a.css" />',
    '<script defer referrerpolicy="no-referrer" src="https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js"></script>',
    '<script type="module" src="./assets/index-a.js"></script>',
    '</head>',
    '<body></body>',
    '</html>'
].join('');

const tempDirs: string[] = [];

/**
 * Create a temporary directory tracked for cleanup after each test.
 * @returns Absolute temporary directory path.
 */
function createTempDist(): string {
    const dir = mkdtempSync(join(tmpdir(), 'dish-cast-budget-'));

    tempDirs.push(dir);
    mkdirSync(join(dir, 'assets'), { recursive: true });

    return dir;
}

interface SeedDistOverrides {
    readonly css?: string;
    readonly html?: string;
    readonly indexJs?: string;
    readonly streamJs?: string;
}

/**
 * Populate a temporary dist/ directory with valid baseline receiver assets.
 * @param dir - Temporary dist/ directory path.
 * @param overrides - Optional per-file text overrides.
 */
function seedValidDist(dir: string, overrides: SeedDistOverrides = {}): void {
    writeFileSync(join(dir, 'index.html'), overrides.html ?? VALID_HTML);
    writeFileSync(
        join(dir, 'assets', 'screen-a.css'),
        overrides.css ?? ':root{color:#fff}'
    );
    writeFileSync(
        join(dir, 'assets', 'index-a.js'),
        overrides.indexJs ?? 'export const boot=1;'
    );
    writeFileSync(
        join(dir, 'assets', 'stream-a.js'),
        overrides.streamJs ?? 'export const stream=1;'
    );
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();

        if (dir !== undefined) {
            rmSync(dir, { force: true, recursive: true });
        }
    }
});

describe('bundleBudget helpers', () => {
    test('lists files recursively in sorted order and computes gzip-9 byte length', () => {
        const dir = createTempDist();

        seedValidDist(dir);

        const files = listFiles(dir);

        expect(files).toHaveLength(4);
        expect(gzipByteLength(Buffer.from('hello world'))).toBeGreaterThan(0);
        expect(extractLocalAssetPaths(VALID_HTML)).toEqual([
            './assets/index-a.js',
            './assets/screen-a.css'
        ]);
        expect(
            extractLocalAssetPaths(
                [
                    '<!-- <script src="./assets/commented.js"></script><link href="./assets/commented.css"> -->',
                    "<link rel=stylesheet href='./assets/screen-a.css'>",
                    '<script>/* inline */</script>',
                    '<script type=module src=./assets/index-a.js></script>'
                ].join('')
            )
        ).toEqual(['./assets/index-a.js', './assets/screen-a.css']);
    });
});

describe('verifyBundleBudget', () => {
    test('accepts a valid dist fixture within all four gzip budgets', () => {
        const dir = createTempDist();

        seedValidDist(dir);

        const report = verifyBundleBudget(dir);

        expect(report.errors).toEqual([]);
        expect(report.totalAssetGzipBytes).toBeLessThanOrEqual(
            MAX_TOTAL_ASSET_GZIP_BYTES
        );
        expect(report.streamAndBootGzipBytes).toBeLessThanOrEqual(
            MAX_RECEIVER_STREAM_GZIP_BYTES
        );
        expect(report.coldBootGzipBytes).toBeLessThanOrEqual(
            MAX_RECEIVER_COLD_BOOT_GZIP_BYTES
        );
        expect(report.htmlGzipBytes).toBeLessThanOrEqual(
            MAX_RECEIVER_HTML_GZIP_BYTES
        );
    });

    test('reports missing JS/CSS assets, missing local asset refs, and missing/duplicate stream chunks', () => {
        const emptyDir = createTempDist();

        writeFileSync(join(emptyDir, 'index.html'), '<head></head>');

        const emptyReport = verifyBundleBudget(emptyDir);

        expect(emptyReport.errors).toEqual(
            expect.arrayContaining([
                'No JS or CSS assets found in dist/',
                'index.html is missing https://www.gstatic.com preconnect',
                'index.html is missing the CAF v3 SDK script tag',
                'index.html is missing the module entry script tag',
                'index.html references no local ./assets/ files',
                'Expected exactly 1 stream chunk in assets/, found 0'
            ])
        );

        const dupDir = createTempDist();

        seedValidDist(dupDir);
        writeFileSync(
            join(dupDir, 'assets', 'stream-b.js'),
            'export const s=2;'
        );

        expect(verifyBundleBudget(dupDir).errors).toContain(
            'Expected exactly 1 stream chunk in assets/, found 2'
        );
    });

    test('detects forbidden polyfill, WebGPU, LightningCSS, cold-boot, and stream-chunk tokens', () => {
        const dir = createTempDist();

        seedValidDist(dir, {
            css: ':root{--lightningcss-light: ;}',
            indexJs: [
                'link[rel="modulepreload"]',
                'MutationObserver',
                'importExternalTexture',
                'isConfigSupported',
                'mediaCapabilities',
                'WEBGL_debug_renderer_info',
                'RTCPeerConnection',
                'overlayBadge'
            ].join(';'),
            streamJs: 'WEBGL_debug_renderer_info;encodeReport;'
        });

        const { errors } = verifyBundleBudget(dir);

        expect(errors).toEqual(
            expect.arrayContaining([
                expect.stringContaining('Vite modulepreload polyfill'),
                expect.stringContaining('MutationObserver'),
                expect.stringContaining('pruned WebGPU renderer'),
                expect.stringContaining('LightningCSS light-dark vars'),
                expect.stringContaining('WebCodecs collector'),
                expect.stringContaining('MediaCapabilities collector'),
                expect.stringContaining('WebGL collector'),
                expect.stringContaining('WebRTC streaming engine'),
                expect.stringContaining('WebGPU video renderer'),
                expect.stringContaining('stats HUD'),
                'stream chunk must not bundle WebGL probe collector',
                'stream chunk must not bundle probe report encoder'
            ])
        );
    });

    test('detects HTML preconnect, CAF script attributes, and script ordering regressions', () => {
        const dir = createTempDist();
        const badHtml = [
            '<link rel="preconnect" href="https://www.gstatic.com" crossorigin />',
            '<script type="module" src="./assets/index-a.js"></script>',
            '<script crossorigin src="https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js"></script>'
        ].join('');

        seedValidDist(dir, { html: badHtml });

        expect(verifyBundleBudget(dir).errors).toEqual(
            expect.arrayContaining([
                'index.html preconnect must not set crossorigin',
                'CAF SDK script must be deferred',
                'CAF SDK script must set referrerpolicy="no-referrer"',
                'CAF SDK script must not set crossorigin',
                'CAF SDK script must appear before the module entry script'
            ])
        );
    });

    test('ignores commented-out tags and accepts single-quoted and unquoted attributes', () => {
        const commentedDir = createTempDist();
        const commentedHtml = [
            '<!doctype html><html><head>',
            '<!-- <link rel="preconnect" href="https://www.gstatic.com" /> -->',
            '<!-- <script defer referrerpolicy="no-referrer" src="https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js"></script> -->',
            '<link href="./assets/screen-a.css" />',
            '<script type="module" src="./assets/index-a.js"></script>',
            '</head><body></body></html>'
        ].join('');

        seedValidDist(commentedDir, { html: commentedHtml });

        expect(verifyBundleBudget(commentedDir).errors).toEqual([
            'index.html is missing https://www.gstatic.com preconnect',
            'index.html is missing the CAF v3 SDK script tag'
        ]);

        const quotedDir = createTempDist();
        const quotedHtml = [
            '<!doctype html><html><head>',
            "<link href='https://www.gstatic.com' rel=preconnect>",
            "<link rel='stylesheet' href='./assets/screen-a.css'>",
            "<script src='https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js' referrerpolicy=no-referrer defer></script>",
            '<script src=./assets/index-a.js type=module></script>',
            '</head><body></body></html>'
        ].join('');

        seedValidDist(quotedDir, { html: quotedHtml });

        expect(verifyBundleBudget(quotedDir).errors).toEqual([]);
    });

    test('enforces all four gzip byte caps', () => {
        const dir = createTempDist();
        const bigHtml = `${VALID_HTML}<!--${randomBytes(3 * 1024).toString('hex')}-->`;
        const bigIndex = `export const a="${randomBytes(14 * 1024).toString('base64')}";`;
        const bigStream = `export const b="${randomBytes(26 * 1024).toString('base64')}";`;

        seedValidDist(dir, {
            html: bigHtml,
            indexJs: bigIndex,
            streamJs: bigStream
        });

        const { errors } = verifyBundleBudget(dir);

        expect(errors).toEqual(
            expect.arrayContaining([
                expect.stringContaining('Total JS+CSS gzip size'),
                expect.stringContaining('Receiver index.html gzip size'),
                expect.stringContaining('Cold-boot gzip size'),
                expect.stringContaining('Stream+boot gzip size')
            ])
        );
    });
});
