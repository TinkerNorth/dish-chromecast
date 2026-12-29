import { expect, test } from '@playwright/test';
import {
    DHWC_CODEC_ID,
    DHWC_FLAG,
    DHWC_HEADER_BYTES,
    DHWC_MAGIC_0,
    DHWC_MAGIC_1,
    DHWC_MAGIC_2,
    DHWC_MAGIC_3
} from '../src/domain/dhwc';
import { DISH_NAMESPACE } from '../src/domain/protocol';
import { STREAM_NOTICE_MS } from '../src/domain/receiverState';
import {
    activeServer,
    deliver,
    expectClosed,
    openReceiver,
    replyTo,
    sentMessages,
    useReceiverServer
} from './receiver.helpers';
import { attachPageGuards, CAF_SDK_URL, CAF_STUB } from './support/server';

const TINY_PNG_DATA_URL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

useReceiverServer();

test('probes cold-boot 4K 120 Hz and HDR formats (hdr10, hlg, dv) into STATUS.display', async ({
    page
}) => {
    const { baseUrl } = activeServer();
    const guards = attachPageGuards(page, baseUrl, [CAF_SDK_URL]);
    const extendedCafStub = `${CAF_STUB}
(() => {
    const ctx = window.cast.framework.CastReceiverContext.getInstance();
    window.cast.__platform__ = { canDisplayType: () => true };
    ctx.getDeviceCapabilities = () => ({});
    ctx.canDisplayType = (mime, codec, width, height, framerate) => {
        if (
            mime === 'video/mp4' &&
            width === 3840 &&
            height === 2160 &&
            ((codec === 'hev1.1.6.L150.B0' && framerate === undefined) ||
                (codec === 'hev1.1.6.L156.B0' && framerate === 120))
        ) {
            return true;
        }
        if (mime === 'video/mp4; eotf=smpte2084' && codec === 'hvc1.2.4.L153.B0') {
            return true;
        }
        if (mime === 'video/mp4; eotf=arib-std-b67' && codec === 'hvc1.2.4.L153.B0') {
            return true;
        }
        if (mime === 'video/mp4' && codec === 'dvh1.05.06') {
            return true;
        }
        return false;
    };
})();
`;

    await page.route(CAF_SDK_URL, async (route) => {
        await route.fulfill({
            body: extendedCafStub,
            contentType: 'application/javascript'
        });
    });
    await page.goto(`${baseUrl}/index.html`);
    await page.waitForFunction(
        () =>
            window.__testCast !== undefined &&
            window.__testCast.started() !== null
    );

    await page.evaluate(() => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
    });

    const broadcasts = await page.evaluate(
        () => window.__testCast?.broadcasts() ?? []
    );

    expect(broadcasts.slice(-1)[0]?.message['display']).toEqual({
        hdr10: true,
        hdrFormats: ['hdr10', 'hlg', 'dv'],
        height: 2160,
        maxRefreshRateHz: 120,
        width: 3840
    });
    guards.assertClean();
});

test('renders inline hero launch splash on APP_PREPARE, rejects external URLs, shows accurate HDR->SDR and bitrate in HUD, and clears on stop', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate(() => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
    });

    // Reject external artDataUrl cleanly with zero CSP violation or network request.
    await deliver(page, 'sender-1', {
        app: {
            artDataUrl: 'https://example.com/cover.webp',
            title: 'Blocked'
        },
        requestId: 'prep-bad',
        type: 'APP_PREPARE'
    });
    expect((await replyTo(page, 'prep-bad')).message).toEqual({
        code: 'invalid-command',
        message: 'invalid app.artDataUrl',
        requestId: 'prep-bad',
        type: 'ERROR'
    });

    // Accept valid inline data:image/png launch splash and mirror title to Cast card.
    await deliver(page, 'sender-1', {
        app: {
            artDataUrl: TINY_PNG_DATA_URL,
            badge: 'LIVING-ROOM-PC',
            subtitle: '4K \u00b7 60 Hz \u00b7 HDR10',
            title: 'Hades II'
        },
        requestId: 'prep-ok',
        type: 'APP_PREPARE'
    });
    expect((await replyTo(page, 'prep-ok')).message['type']).toBe('STATUS');

    await expect(page.locator('#screen')).toHaveClass(/hasHero/u);
    await expect(page.locator('.heroTitle')).toHaveText('Hades II');
    await expect(page.locator('.heroSubtitle')).toHaveText(
        '4K \u00b7 60 Hz \u00b7 HDR10'
    );
    await expect(page.locator('.heroBadge')).toHaveText('LIVING-ROOM-PC');
    await expect(page.locator('#status')).toHaveText('Starting\u2026');
    await expect(page.locator('#hint')).toHaveText('Use Dish for controllers');

    const statusBox = await page.locator('#status').boundingBox();
    const hintBox = await page.locator('#hint').boundingBox();

    expect(Number(hintBox?.y)).toBeGreaterThanOrEqual(
        Number(statusBox?.y) + Number(statusBox?.height)
    );
    await expect
        .poll(async () =>
            page.evaluate(() => {
                const img = document.querySelector('img.heroArt');

                return img instanceof HTMLImageElement ? img.naturalWidth : 0;
            })
        )
        .toBe(1);
    expect(
        (
            await page.evaluate(() => window.__testCast?.applicationStates())
        )?.slice(-1)
    ).toEqual(['Hades II']);

    // Idle STREAM_STOP clears hero splash and hint cleanly.
    await deliver(page, 'sender-1', {
        requestId: 'idle-stop',
        type: 'STREAM_STOP'
    });
    expect((await replyTo(page, 'idle-stop')).message['type']).toBe('STATUS');
    await expect(page.locator('#screen')).not.toHaveClass(/hasHero/u);
    await expect(page.locator('.heroSplash')).toHaveCount(0);
    await expect(page.locator('#hint')).toBeHidden();

    // Start a real 2D WebCodecs-DC stream with inline app metadata + DHWC_FLAG.HDR10 + pinned HUD.
    await deliver(page, 'sender-1', {
        app: {
            artDataUrl: TINY_PNG_DATA_URL,
            subtitle: '4K \u00b7 60 Hz \u00b7 HDR10',
            title: 'Hades II'
        },
        hdr10: true,
        mode: 'webcodecs-dc',
        overlay: 'pinned',
        present: 'immediate',
        render: '2d',
        requestId: 'wc-hdr-start',
        type: 'STREAM_START'
    });
    await expect(page.locator('.heroTitle')).toHaveText('Hades II');

    const offerMessage = await replyTo(page, 'wc-hdr-start');
    const offerSdp =
        typeof offerMessage.message['sdp'] === 'string'
            ? offerMessage.message['sdp']
            : '';
    const sessionId =
        typeof offerMessage.message['sessionId'] === 'string'
            ? offerMessage.message['sessionId']
            : '';

    await page.evaluate(
        async ({ constants, namespace, sdp, sid }) => {
            const canvas = document.createElement('canvas');

            canvas.width = 320;
            canvas.height = 180;

            const ctx = canvas.getContext('2d');
            const senderPc = new RTCPeerConnection({ iceServers: [] });
            let stopped = false;
            let videoDc: RTCDataChannel | null = null;

            senderPc.onicecandidate = (event): void => {
                const candidate = event.candidate;

                window.__testCast?.deliver(namespace, 'sender-1', {
                    candidate:
                        candidate === null || candidate.candidate === ''
                            ? null
                            : candidate.candidate,
                    sdpMid: candidate?.sdpMid ?? null,
                    sdpMLineIndex: candidate?.sdpMLineIndex ?? null,
                    sessionId: sid,
                    type: 'STREAM_ICE'
                });
            };
            senderPc.ondatachannel = (event): void => {
                if (event.channel.label === 'video') {
                    event.channel.binaryType = 'arraybuffer';
                    videoDc = event.channel;
                }
            };

            let encodedSeq = 0;
            const encoder = new VideoEncoder({
                error: (): void => undefined,
                output: (chunk): void => {
                    if (stopped || videoDc?.readyState !== 'open') {
                        return;
                    }

                    const payload = new Uint8Array(chunk.byteLength);

                    chunk.copyTo(payload);

                    const frameId = encodedSeq;

                    encodedSeq += 1;

                    const packet = new Uint8Array(
                        constants.dhwcHeaderBytes + payload.byteLength
                    );
                    const view = new DataView(packet.buffer);

                    view.setUint8(0, constants.dhwcMagic0);
                    view.setUint8(1, constants.dhwcMagic1);
                    view.setUint8(2, constants.dhwcMagic2);
                    view.setUint8(3, constants.dhwcMagic3);
                    view.setUint8(4, constants.vp9CodecId);
                    view.setUint8(
                        5,
                        chunk.type === 'key'
                            ? constants.flagKey | constants.flagHdr10
                            : 0
                    );
                    view.setUint8(6, 0);
                    view.setUint8(7, 1);
                    view.setUint32(8, frameId, true);
                    view.setUint32(12, payload.byteLength, true);
                    view.setFloat64(16, performance.now(), true);
                    packet.set(payload, constants.dhwcHeaderBytes);
                    videoDc.send(packet);
                }
            });

            encoder.configure({
                bitrate: 800_000,
                codec: 'vp09.00.41.08',
                framerate: 15,
                height: 180,
                latencyMode: 'realtime',
                width: 320
            });

            await senderPc.setRemoteDescription({ sdp, type: 'offer' });

            const answer = await senderPc.createAnswer();

            await senderPc.setLocalDescription(answer);
            window.__testCast?.deliver(namespace, 'sender-1', {
                requestId: 'wc-hdr-answer',
                sdp: answer.sdp ?? '',
                sessionId: sid,
                type: 'STREAM_ANSWER'
            });

            let iceCursor = 0;
            const icePump = window.setInterval(() => {
                const all = window.__testCast?.sent() ?? [];

                while (iceCursor < all.length) {
                    const entry = all[iceCursor];

                    iceCursor += 1;

                    if (entry?.message['type'] === 'STREAM_ICE') {
                        const cand = entry.message['candidate'];
                        const sdpMid = entry.message['sdpMid'];
                        const sdpMLineIndex = entry.message['sdpMLineIndex'];

                        void senderPc.addIceCandidate(
                            typeof cand === 'string'
                                ? {
                                      candidate: cand,
                                      sdpMid:
                                          typeof sdpMid === 'string'
                                              ? sdpMid
                                              : null,
                                      sdpMLineIndex:
                                          typeof sdpMLineIndex === 'number'
                                              ? sdpMLineIndex
                                              : null
                                  }
                                : null
                        );
                    }
                }
            }, 20);

            let frameCounter = 0;
            const encodeTimer = window.setInterval(() => {
                if (
                    stopped ||
                    videoDc?.readyState !== 'open' ||
                    encoder.state !== 'configured'
                ) {
                    return;
                }

                if (ctx !== null) {
                    ctx.fillStyle =
                        frameCounter % 2 === 0 ? '#1d3557' : '#457b9d';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                }

                const vf = new VideoFrame(canvas, {
                    timestamp: frameCounter * 66_667
                });

                try {
                    encoder.encode(vf, { keyFrame: frameCounter % 15 === 0 });
                } finally {
                    vf.close();
                }

                frameCounter += 1;
            }, 66);

            Reflect.set(window, '__stopD103Sender', () => {
                stopped = true;
                window.clearInterval(encodeTimer);
                window.clearInterval(icePump);

                if (encoder.state !== 'closed') {
                    encoder.close();
                }

                senderPc.close();
            });
        },
        {
            constants: {
                dhwcHeaderBytes: DHWC_HEADER_BYTES,
                dhwcMagic0: DHWC_MAGIC_0,
                dhwcMagic1: DHWC_MAGIC_1,
                dhwcMagic2: DHWC_MAGIC_2,
                dhwcMagic3: DHWC_MAGIC_3,
                flagHdr10: DHWC_FLAG.HDR10,
                flagKey: DHWC_FLAG.KEY,
                vp9CodecId: DHWC_CODEC_ID.VP9
            },
            namespace: DISH_NAMESPACE,
            sdp: offerSdp,
            sid: sessionId
        }
    );

    // First frame hides hero splash and shows HUD with live bitrate + accurate HDR->SDR badge.
    await expect(page.locator('#screen')).toBeHidden({ timeout: 10_000 });
    await expect(page.locator('#hint')).toBeHidden();
    await expect(page.locator('#streamOverlay')).toBeVisible({
        timeout: 10_000
    });
    await expect(page.locator('#streamOverlay')).toContainText(
        /BIT \d+(?:\.\d)?(?:kbps|Mbps)/u,
        { timeout: 10_000 }
    );
    await expect(page.locator('#streamOverlay')).toContainText('HDR->SDR');

    // Cold-path STREAM_NOTICE renders over live video and auto-hides cleanly after STREAM_NOTICE_MS.
    await page.clock.pauseAt(await page.evaluate(() => Date.now()));
    await deliver(page, 'sender-1', {
        kind: 'audio-phone',
        label: 'Pixel 9',
        requestId: 'notice-audio',
        type: 'STREAM_NOTICE'
    });
    expect((await replyTo(page, 'notice-audio')).message).toEqual({
        requestId: 'notice-audio',
        sessionId,
        type: 'STREAM_ACK'
    });
    await expect(page.locator('#streamNotice')).toBeVisible();
    await expect(page.locator('#streamNotice')).toHaveText(
        'Private listening \u00b7 TV muted'
    );

    await page.clock.fastForward(STREAM_NOTICE_MS - 1);
    await expect(page.locator('#streamNotice')).toBeVisible();

    await page.clock.fastForward(1);
    await expect(page.locator('#streamNotice')).toBeHidden();
    await page.clock.resume();
    expect(
        (await sentMessages(page)).some(
            (entry) => entry.message['type'] === 'STREAM_OFFER'
        )
    ).toBe(true);

    await page.evaluate((namespace) => {
        const stopFn: unknown = Reflect.get(window, '__stopD103Sender');

        if (typeof stopFn === 'function') {
            Reflect.apply(stopFn, window, []);
        }

        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'wc-hdr-stop',
            type: 'STREAM_STOP'
        });
    }, DISH_NAMESPACE);

    await expectClosed(page);
    guards.assertClean();
});
