import { expect, test, type Page } from '@playwright/test';
import {
    deliver,
    openReceiver,
    replyTo,
    sentMessages,
    useReceiverServer
} from './receiver.helpers';
import {
    addSenderCandidate,
    answerOffer,
    readCandidate,
    stopSender
} from './support/loopbackSender';

const TV_SIZES = [
    { height: 720, width: 1280 },
    { height: 1080, width: 1920 }
] as const;

useReceiverServer();

/**
 * Start a live WebRTC media stream with an optional pinned HUD and return the
 * session identifier.
 * @param page - Playwright page.
 * @param overlay - Requested HUD overlay mode.
 * @returns Active stream sessionId.
 */
async function startLiveMediaStream(
    page: Page,
    overlay: 'off' | 'pinned'
): Promise<string> {
    await deliver(page, 'sender-1', {
        app: {
            badge: 'LIVING-ROOM-PC',
            subtitle: '1080p \u00b7 60 Hz',
            title: 'Hades II'
        },
        audio: true,
        mode: 'webrtc-media',
        overlay,
        requestId: 'ov-start',
        type: 'STREAM_START'
    });

    const offerMessage = await replyTo(page, 'ov-start');
    const sdp =
        typeof offerMessage.message['sdp'] === 'string'
            ? offerMessage.message['sdp']
            : '';
    const sessionId =
        typeof offerMessage.message['sessionId'] === 'string'
            ? offerMessage.message['sessionId']
            : '';
    const answer = await answerOffer(page, sdp);

    await deliver(page, 'sender-1', {
        requestId: 'ov-answer',
        sdp: answer.sdp,
        sessionId,
        type: 'STREAM_ANSWER'
    });
    await replyTo(page, 'ov-answer');

    await expect
        .poll(
            async () => {
                for (const entry of await sentMessages(page)) {
                    const candidate = readCandidate(entry.message);

                    if (candidate !== null) {
                        await addSenderCandidate(page, candidate);
                    }
                }

                return page.locator('#screen').isHidden();
            },
            { timeout: 10_000 }
        )
        .toBe(true);

    return sessionId;
}

for (const size of TV_SIZES) {
    test(`enforces 5% overscan, 720p telemetry floor, design-token fonts, D-66 privacy and multi-viewer HUD at ${size.width}x${size.height}`, async ({
        browser
    }) => {
        const context = await browser.newContext({
            locale: 'en-US',
            viewport: size
        });
        const page = await context.newPage();
        const guards = await openReceiver(page);

        await page.evaluate(() => {
            window.__testCast?.setSenders(['sender-1']);
            window.__testCast?.emit('ready', {});
        });

        // Body font resolves design-token sans stack with zero hardcoded Roboto.
        const bodyFont = await page.evaluate(
            () => window.getComputedStyle(document.body).fontFamily
        );

        expect(bodyFont).not.toContain('Roboto');

        // APP_PREPARE hero splash respects 5% bottom overscan safe zone and keeps status above hint.
        await deliver(page, 'sender-1', {
            app: {
                badge: 'LIVING-ROOM-PC',
                subtitle: '1080p \u00b7 60 Hz',
                title: 'Hades II'
            },
            requestId: 'prep-overscan',
            type: 'APP_PREPARE'
        });
        await expect(page.locator('#screen')).toHaveClass(/hasHero/u);
        await expect(page.locator('#hint')).toBeVisible();

        const hintBox = await page.locator('#hint').boundingBox();
        const statusBox = await page.locator('#status').boundingBox();

        expect(hintBox).not.toBeNull();
        expect(statusBox).not.toBeNull();

        const bottomInset =
            size.height - (Number(hintBox?.y) + Number(hintBox?.height));

        expect(bottomInset).toBeGreaterThanOrEqual(size.height * 0.05 - 0.5);
        expect(Number(statusBox?.y) + Number(statusBox?.height)).toBeLessThan(
            Number(hintBox?.y)
        );

        // Live stream with pinned HUD: 720p >= 12px / >= 13px floor, tabular-nums, token mono font.
        const sessionId = await startLiveMediaStream(page, 'pinned');
        const overlay = page.locator('#streamOverlay');

        await expect(overlay).toBeVisible({ timeout: 10_000 });
        await expect(page.locator('.overlayBadge').first()).toBeVisible();
        await expect(page.locator('.overlayLine').first()).toBeVisible();

        const hudStyles = await page.evaluate(() => {
            const ov = document.getElementById('streamOverlay');
            const badge = document.querySelector('.overlayBadge');
            const line = document.querySelector('.overlayLine');
            const read = (el: Element | null): CSSStyleDeclaration | null =>
                el === null ? null : window.getComputedStyle(el);

            return {
                badgeSize: Number.parseFloat(read(badge)?.fontSize ?? '0'),
                lineFont: read(line)?.fontFamily ?? '',
                lineSize: Number.parseFloat(read(line)?.fontSize ?? '0'),
                overlayNumeric: read(ov)?.fontVariantNumeric ?? ''
            };
        });

        expect(hudStyles.badgeSize).toBeGreaterThanOrEqual(12);
        expect(hudStyles.lineSize).toBeGreaterThanOrEqual(13);
        expect(hudStyles.lineFont).not.toContain('Roboto Mono');
        expect(hudStyles.overlayNumeric).toContain('tabular-nums');

        // D-66 privacy: audio-phone strips peer label; viewer-joined / viewer-left update HUD badge.
        await deliver(page, 'sender-1', {
            kind: 'audio-phone',
            label: 'Pixel 9',
            requestId: 'n-phone',
            type: 'STREAM_NOTICE'
        });
        await expect(page.locator('#streamNotice')).toHaveText(
            'Private listening \u00b7 TV muted'
        );

        await deliver(page, 'sender-1', {
            kind: 'viewer-joined',
            label: 'Living Room iPad',
            requestId: 'n-join',
            type: 'STREAM_NOTICE',
            viewerCount: 2
        });
        await expect(page.locator('#streamNotice')).toHaveText('Viewer joined');
        await expect(overlay).toContainText('2 VIEWERS', { timeout: 5_000 });

        await deliver(page, 'sender-1', {
            kind: 'viewer-left',
            label: 'Living Room iPad',
            requestId: 'n-left',
            type: 'STREAM_NOTICE',
            viewerCount: 1
        });
        await expect(page.locator('#streamNotice')).toHaveText('Viewer left');
        await expect(overlay).not.toContainText('VIEWERS', { timeout: 5_000 });

        // Unrequested owner drop shows State-5 error card with PC name and zero hardcoded UDP 9880.
        await stopSender(page);
        await page.evaluate(() => {
            window.__testCast?.setSenders([]);
            window.__testCast?.emit('senderdisconnected', {
                reason: 'TRANSPORT_CLOSED',
                senderId: 'sender-1'
            });
        });
        await expect(page.locator('#screen')).toBeVisible();
        await expect(page.locator('#status')).toHaveText('Connection lost');
        await expect(page.locator('#hint')).toHaveText(
            'Check Wi-Fi and Satellite on LIVING-ROOM-PC'
        );
        expect(sessionId.length).toBeGreaterThan(0);

        guards.assertClean();
        await context.close();
    });
}

for (const trigger of ['beforeunload', 'shutdown'] as const) {
    test(`broadcasts RECEIVER_LEAVE on ${trigger} while streaming`, async ({
        page
    }) => {
        const guards = await openReceiver(page);

        await page.evaluate(() => {
            window.__testCast?.setSenders(['sender-1']);
            window.__testCast?.emit('ready', {});
        });

        const sessionId = await startLiveMediaStream(page, 'off');

        await stopSender(page);
        await page.evaluate((kind) => {
            if (kind === 'beforeunload') {
                window.dispatchEvent(new Event('beforeunload'));
            } else {
                window.__testCast?.emit('shutdown', {});
            }
        }, trigger);

        const allBroadcasts = await page.evaluate(
            () => window.__testCast?.broadcasts() ?? []
        );
        const leaveMessages = allBroadcasts.filter(
            (entry) => entry.message['type'] === 'RECEIVER_LEAVE'
        );

        expect(leaveMessages).toHaveLength(1);
        expect(leaveMessages[0]?.message).toEqual({
            sessionId,
            type: 'RECEIVER_LEAVE'
        });
        guards.assertClean();
    });
}
