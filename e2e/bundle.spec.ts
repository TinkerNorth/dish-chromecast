import { expect, test } from '@playwright/test';
import { DISH_NAMESPACE } from '../src/domain/protocol';
import {
    MAX_RECEIVER_COLD_BOOT_GZIP_BYTES,
    MAX_RECEIVER_HTML_GZIP_BYTES,
    MAX_RECEIVER_STREAM_GZIP_BYTES,
    MAX_TOTAL_ASSET_GZIP_BYTES,
    verifyBundleBudget
} from '../tools/build/bundleBudget';
import {
    deliver,
    openReceiver,
    replyTo,
    useReceiverServer
} from './receiver.helpers';
import { DIST_DIR } from './support/server';

useReceiverServer();

test('satisfies all static gzip budgets, HTML non-blocking markup, and split chunk isolation contracts', () => {
    const report = verifyBundleBudget(DIST_DIR);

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
