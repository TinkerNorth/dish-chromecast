import { expect, test, type Page } from '@playwright/test';
import {
    DHPP_KIND_PING,
    DHPP_KIND_PONG,
    DHPP_MAGIC_0,
    DHPP_MAGIC_1,
    DHPP_MAGIC_2,
    DHPP_MAGIC_3,
    DHPP_PACKET_BYTES,
    DHWA_CODEC_ID,
    DHWA_FLAG,
    DHWA_HEADER_BYTES,
    DHWA_MAGIC_0,
    DHWA_MAGIC_1,
    DHWA_MAGIC_2,
    DHWA_MAGIC_3,
    DHWC_CODEC_ID,
    DHWC_FLAG,
    DHWC_HEADER_BYTES,
    DHWC_MAGIC_0,
    DHWC_MAGIC_1,
    DHWC_MAGIC_2,
    DHWC_MAGIC_3
} from '../src/domain/dhwc';
import {
    DISH_NAMESPACE,
    type ResolvedAudioRenderMode,
    type WebCodecsAudioRenderMode
} from '../src/domain/protocol';
import { SECTION_NAMES } from '../src/domain/report';
import { SENDER_GRACE_MS } from '../src/domain/senderPresence';
import {
    attachPageGuards,
    CAF_SDK_URL,
    CAF_STUB,
    readReportSections,
    startServer,
    type PageGuards,
    type TestServer
} from './support/server';

const CAF_MAX_MESSAGE_BYTES = 65_536;

interface ExpectedCapabilities {
    readonly capabilities: SentMessage | undefined;
    readonly requestId: string;
    readonly senderId: string;
}

interface ListenerCounts {
    readonly custom: number;
    readonly system: number;
}

interface SentMessage {
    readonly message: Readonly<Record<string, unknown>>;
    readonly namespace: string;
    readonly senderId: string;
}

interface TestCast {
    readonly deliver: (
        namespace: string,
        senderId: string,
        data: unknown
    ) => void;
    readonly emit: (
        type: string,
        fields: Readonly<Record<string, unknown>>
    ) => void;
    readonly listenerAddedAfterStart: () => boolean;
    readonly listenerCounts: () => ListenerCounts;
    readonly sent: () => SentMessage[];
    readonly setSenders: (ids: string[]) => void;
    readonly started: () => unknown;
    readonly stops: () => number;
}

declare global {
    interface Window {
        __testCast?: TestCast;
    }
}

let server: TestServer | undefined;

/**
 * Return the started test server, throwing if beforeAll did not complete.
 * @returns The running test server.
 */
function activeServer(): TestServer {
    if (server === undefined) {
        throw new Error('Test server was not started');
    }

    return server;
}

/**
 * Verify that a capability report contains every expected section with ok: true.
 * @param report - Capability report from a CAPABILITIES message.
 */
function assertAllSectionsOk(report: unknown): void {
    const sections = readReportSections(report);

    expect(sections).not.toBeNull();

    if (sections === null) {
        return;
    }

    expect(Object.keys(sections).sort()).toEqual([...SECTION_NAMES].sort());
    expect(
        Object.entries(sections)
            .filter(([, outcome]) => !outcome.ok)
            .map(([name, outcome]) => `${name}: ${String(outcome.error)}`)
    ).toEqual([]);
}

test.beforeAll(async () => {
    server = await startServer();
});

test.afterAll(async () => {
    if (server !== undefined) {
        await server.close();
    }
});

/**
 * Open the built receiver with the CAF stub in place of Google's script and
 * attach page guards allowing only the stubbed CAF SDK origin.
 * @param page - Playwright page.
 * @returns Page guards attached before navigation.
 */
async function openReceiver(page: Page): Promise<PageGuards> {
    const { baseUrl } = activeServer();
    const guards = attachPageGuards(page, baseUrl, [CAF_SDK_URL]);
    let cafRequested = false;

    await page.route(CAF_SDK_URL, async (route) => {
        cafRequested = true;
        expect(route.request().headers()['referer']).toBeUndefined();
        await route.fulfill({
            body: CAF_STUB,
            contentType: 'application/javascript'
        });
    });
    await page.goto(`${baseUrl}/index.html`);
    await page.waitForFunction(
        () =>
            window.__testCast !== undefined &&
            window.__testCast.started() !== null
    );
    expect(cafRequested).toBe(true);

    return guards;
}

/**
 * Read what the receiver sent so far.
 * @param page - Playwright page.
 * @returns The sent messages.
 */
async function sentMessages(page: Page): Promise<SentMessage[]> {
    return page.evaluate(() => window.__testCast?.sent() ?? []);
}

test('starts CAF on the Dish Cast namespace before start, registers listeners first and shows Ready', async ({
    page
}) => {
    const guards = await openReceiver(page);
    const csp = await page
        .locator('meta[http-equiv="Content-Security-Policy"]')
        .getAttribute('content');

    expect(csp).not.toBeNull();
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self' https://www.gstatic.com");

    expect(await page.evaluate(() => window.__testCast?.started())).toEqual({
        customNamespaces: { [DISH_NAMESPACE]: 'json' },
        disableIdleTimeout: true,
        skipPlayersLoad: true
    });
    expect(
        await page.evaluate(() => window.__testCast?.listenerAddedAfterStart())
    ).toBe(false);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 1,
        system: 4
    });

    await page.evaluate(() => {
        window.__testCast?.emit('ready', {});
    });

    await expect(page.locator('#status')).toHaveText('Ready');
    await expect(page.locator('#version')).toHaveText(
        /^Dish Cast receiver \d+\.\d+\.\d+/u
    );
    expect(
        guards.requestedUrls.filter((url) =>
            /\/assets\/(?:runProbe|streamEngine)-[^/]+\.js$/u.test(url)
        )
    ).toEqual([]);
    guards.assertClean();
});

test('answers PING and overlapping PROBE requests from two senders within CAF payload limits', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.setSenders(['sender-1', 'sender-2']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'ping-1',
            type: 'PING'
        });
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'probe-1',
            type: 'PROBE'
        });
        window.__testCast?.deliver(namespace, 'sender-2', {
            requestId: 'probe-2',
            type: 'PROBE'
        });
    }, DISH_NAMESPACE);

    await expect
        .poll(async () => (await sentMessages(page)).length, {
            timeout: 25_000
        })
        .toBe(3);

    const messages = await sentMessages(page);
    const [status] = messages;
    const firstCapabilities = messages.find(
        (entry) =>
            entry.senderId === 'sender-1' &&
            entry.message['type'] === 'CAPABILITIES'
    );
    const secondCapabilities = messages.find(
        (entry) =>
            entry.senderId === 'sender-2' &&
            entry.message['type'] === 'CAPABILITIES'
    );

    expect(status).toMatchObject({
        message: { phase: 'ready', requestId: 'ping-1', type: 'STATUS' },
        namespace: DISH_NAMESPACE,
        senderId: 'sender-1'
    });
    expect(firstCapabilities).toBeDefined();
    expect(secondCapabilities).toBeDefined();
    expect(firstCapabilities?.message['report']).toEqual(
        secondCapabilities?.message['report']
    );

    const expectedCapabilities: readonly ExpectedCapabilities[] = [
        {
            capabilities: firstCapabilities,
            requestId: 'probe-1',
            senderId: 'sender-1'
        },
        {
            capabilities: secondCapabilities,
            requestId: 'probe-2',
            senderId: 'sender-2'
        }
    ];

    for (const { capabilities, requestId, senderId } of expectedCapabilities) {
        expect(capabilities).toMatchObject({
            message: {
                report: {
                    schema: 1,
                    sections: {
                        identity: { ok: true, value: { secureContext: true } },
                        webCodecs: { ok: true, value: { available: true } }
                    }
                },
                requestId,
                type: 'CAPABILITIES'
            },
            namespace: DISH_NAMESPACE,
            senderId
        });

        if (capabilities !== undefined) {
            const payloadBytes = Buffer.byteLength(
                JSON.stringify(capabilities.message),
                'utf8'
            );

            expect(payloadBytes).toBeLessThan(CAF_MAX_MESSAGE_BYTES);
            assertAllSectionsOk(capabilities.message['report']);
        }
    }

    await expect(page.locator('#rows > li')).toHaveCount(SECTION_NAMES.length);
    await expect(page.locator('#status')).toHaveText('Ready');

    await page.evaluate((namespace) => {
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'probe-cached',
            type: 'PROBE'
        });
    }, DISH_NAMESPACE);

    await expect
        .poll(async () => (await sentMessages(page)).length, {
            timeout: 1_000
        })
        .toBe(4);

    const cachedCapabilities = (await sentMessages(page))[3];

    expect(cachedCapabilities).toMatchObject({
        message: {
            report: firstCapabilities?.message['report'],
            requestId: 'probe-cached',
            type: 'CAPABILITIES'
        },
        namespace: DISH_NAMESPACE,
        senderId: 'sender-1'
    });
    await expect(page.locator('#status')).toHaveText('Ready');
    expect(
        guards.requestedUrls.some((url) =>
            /\/assets\/runProbe-[^/]+\.js$/u.test(url)
        )
    ).toBe(true);
    expect(
        guards.requestedUrls.filter((url) =>
            /\/assets\/streamEngine-[^/]+\.js$/u.test(url)
        )
    ).toEqual([]);
    guards.assertClean();
});

test('refuses an unknown message, stops on STOP and unregisters all listeners', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.deliver(namespace, 'sender-1', { type: 'PLAY' });
        window.__testCast?.deliver(namespace, 'sender-1', { type: 'STOP' });
    }, DISH_NAMESPACE);

    expect((await sentMessages(page)).map((sent) => sent.message)).toEqual([
        { message: 'unknown message type', requestId: null, type: 'ERROR' }
    ]);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('closes immediately when the last sender leaves on purpose even if still in getSenders', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate(() => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.emit('senderdisconnected', {
            reason: 'requested_by_sender',
            senderId: 'sender-1'
        });
    });

    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('waits the grace period on unexpected disconnect, cancels on reconnect and closes on expiry', async ({
    page
}) => {
    const initialTime = 1_700_000_000_000;

    await page.clock.install({ time: initialTime });

    const guards = await openReceiver(page);

    await page.clock.pauseAt(initialTime + 3_600_000);
    await page.evaluate(() => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.setSenders([]);
        window.__testCast?.emit('senderdisconnected', {
            reason: 'unknown',
            senderId: 'sender-1'
        });
    });

    await page.clock.runFor(SENDER_GRACE_MS - 1);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);

    await page.evaluate(() => {
        window.__testCast?.setSenders(['sender-2']);
        window.__testCast?.emit('senderconnected', { senderId: 'sender-2' });
    });

    await page.clock.runFor(SENDER_GRACE_MS * 2);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);

    await page.evaluate(() => {
        window.__testCast?.setSenders([]);
        window.__testCast?.emit('senderdisconnected', {
            reason: 'unknown',
            senderId: 'sender-2'
        });
    });

    await page.clock.runFor(SENDER_GRACE_MS - 1);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);

    await page.clock.runFor(1);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('unregisters all listeners on SHUTDOWN', async ({ page }) => {
    const guards = await openReceiver(page);

    await page.evaluate(() => {
        window.__testCast?.emit('shutdown', {});
    });

    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('unregisters all listeners on pagehide', async ({ page }) => {
    const guards = await openReceiver(page);

    await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
    });

    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({
        custom: 0,
        system: 0
    });
    guards.assertClean();
});

test('displays version and failure status without uncaught page errors when CAF SDK fails to load', async ({
    page
}) => {
    const { baseUrl } = activeServer();
    const guards = attachPageGuards(page, baseUrl, [CAF_SDK_URL]);

    await page.route(CAF_SDK_URL, async (route) => {
        await route.abort();
    });
    await page.goto(`${baseUrl}/index.html`);

    await expect(page.locator('#version')).toHaveText(
        /^Dish Cast receiver \d+\.\d+\.\d+/u
    );
    await expect(page.locator('#status')).toHaveText(
        'Receiver failed to start: Cast receiver framework did not load'
    );
    guards.assertClean({
        allowedConsoleErrorPrefixes: ['Failed to load resource:']
    });
});

test('streams live WebRTC Media over loopback PeerConnection, enforces ownership, reports STREAM_METRICS and restores UI on STREAM_STOP', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.setSenders(['sender-1', 'sender-2']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.deliver(namespace, 'sender-1', {
            audio: false,
            hintMs: 0,
            mode: 'webrtc-media',
            requestId: 'media-start',
            type: 'STREAM_START'
        });
    }, DISH_NAMESPACE);

    await expect
        .poll(
            async () =>
                (await sentMessages(page)).some(
                    (entry) => entry.message['type'] === 'STREAM_OFFER'
                ),
            { timeout: 10_000 }
        )
        .toBe(true);

    const offerMessage = (await sentMessages(page)).find(
        (entry) => entry.message['type'] === 'STREAM_OFFER'
    );
    const offerSdp =
        typeof offerMessage?.message['sdp'] === 'string'
            ? offerMessage.message['sdp']
            : '';
    const sessionId =
        typeof offerMessage?.message['sessionId'] === 'string'
            ? offerMessage.message['sessionId']
            : '';

    expect(offerSdp.length).toBeGreaterThan(0);
    expect(sessionId).toBe('s-1');

    await page.evaluate(
        async ({ namespace, sdp, sid }) => {
            const canvas = document.createElement('canvas');

            canvas.width = 320;
            canvas.height = 180;

            const ctx = canvas.getContext('2d');
            let frameIndex = 0;
            let metaChannel: RTCDataChannel | null = null;
            const drawTick = (): void => {
                if (ctx !== null) {
                    ctx.fillStyle =
                        frameIndex % 2 === 0 ? '#112233' : '#224466';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.fillStyle = '#00f5d4';
                    ctx.fillRect((frameIndex * 11) % 280, 40, 40, 100);
                }

                const drawMs = performance.now();

                if (metaChannel?.readyState === 'open') {
                    metaChannel.send(
                        JSON.stringify({
                            drawMs,
                            frameIdx: frameIndex,
                            rtpTs: null,
                            t: 'frame'
                        })
                    );
                }

                frameIndex += 1;
            };

            drawTick();

            const drawTimer = window.setInterval(drawTick, 33);
            const stream = canvas.captureStream(30);
            const senderPc = new RTCPeerConnection({ iceServers: [] });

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
                if (event.channel.label !== 'meta') {
                    return;
                }

                metaChannel = event.channel;
                metaChannel.onmessage = (msgEvent): void => {
                    if (typeof msgEvent.data !== 'string') {
                        return;
                    }

                    const parsed: unknown = JSON.parse(msgEvent.data);

                    if (
                        typeof parsed === 'object' &&
                        parsed !== null &&
                        Reflect.get(parsed, 't') === 'ping'
                    ) {
                        const pingId: unknown = Reflect.get(parsed, 'id');
                        const pingT0: unknown = Reflect.get(parsed, 't0');

                        metaChannel?.send(
                            JSON.stringify({
                                id: pingId,
                                senderNowMs: performance.now(),
                                t: 'pong',
                                t0: pingT0
                            })
                        );
                    }
                };
            };

            await senderPc.setRemoteDescription({ sdp, type: 'offer' });

            for (const track of stream.getVideoTracks()) {
                senderPc.addTrack(track, stream);
            }

            const answer = await senderPc.createAnswer();

            await senderPc.setLocalDescription(answer);
            window.__testCast?.deliver(namespace, 'sender-1', {
                requestId: 'media-answer',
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

                        if (typeof cand === 'string') {
                            void senderPc.addIceCandidate({
                                candidate: cand,
                                sdpMid:
                                    typeof sdpMid === 'string' ? sdpMid : null,
                                sdpMLineIndex:
                                    typeof sdpMLineIndex === 'number'
                                        ? sdpMLineIndex
                                        : null
                            });
                        } else {
                            void senderPc.addIceCandidate(null);
                        }
                    }
                }
            }, 20);

            Reflect.set(window, '__stopMediaSender', () => {
                window.clearInterval(drawTimer);
                window.clearInterval(icePump);

                for (const track of stream.getTracks()) {
                    track.stop();
                }

                senderPc.close();
            });
        },
        { namespace: DISH_NAMESPACE, sdp: offerSdp, sid: sessionId }
    );

    await expect(page.locator('#screen')).toBeHidden({ timeout: 10_000 });
    await expect(
        page.locator('#streamStage > video.streamSurface')
    ).toBeVisible({ timeout: 10_000 });

    await expect
        .poll(
            async () => {
                await page.evaluate((namespace) => {
                    window.__testCast?.deliver(namespace, 'sender-1', {
                        requestId: 'media-stats',
                        type: 'STREAM_STATS'
                    });
                }, DISH_NAMESPACE);

                const all = await sentMessages(page);
                const latest = [...all]
                    .reverse()
                    .find(
                        (entry) => entry.message['type'] === 'STREAM_METRICS'
                    );
                const metrics = latest?.message['metrics'];

                if (typeof metrics !== 'object' || metrics === null) {
                    return false;
                }

                const decoded: unknown = Reflect.get(metrics, 'framesDecoded');
                const rtt: unknown = Reflect.get(metrics, 'rttMs');
                const hasTelemetryKeys =
                    'e2eP95Ms' in metrics &&
                    'e2eMinMs' in metrics &&
                    'presE2eP50Ms' in metrics &&
                    'audioPlayoutDelayMs' in metrics &&
                    'audioJbMinDelayMs' in metrics &&
                    'audioPacketsReceived' in metrics &&
                    'audioPacketsLost' in metrics &&
                    'audioConcealedSamples' in metrics;

                return (
                    latest?.message['state'] === 'connected' &&
                    typeof decoded === 'number' &&
                    decoded > 0 &&
                    typeof rtt === 'number' &&
                    hasTelemetryKeys
                );
            },
            { timeout: 15_000 }
        )
        .toBe(true);

    await page.evaluate((namespace) => {
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'media-sync',
            type: 'STREAM_SYNC_DELAY',
            videoSyncDelayMs: 40
        });
        window.__testCast?.deliver(namespace, 'sender-2', {
            mode: 'webrtc-media',
            requestId: 'hijack-attempt',
            type: 'STREAM_START'
        });
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'media-stop',
            type: 'STREAM_STOP'
        });

        const stopFn: unknown = Reflect.get(window, '__stopMediaSender');

        if (typeof stopFn === 'function') {
            Reflect.apply(stopFn, window, []);
        }
    }, DISH_NAMESPACE);

    const finalMessages = await sentMessages(page);

    expect(
        finalMessages.some(
            (entry) =>
                entry.senderId === 'sender-1' &&
                entry.message['type'] === 'STREAM_ACK' &&
                entry.message['requestId'] === 'media-sync'
        )
    ).toBe(true);

    expect(
        finalMessages.some(
            (entry) =>
                entry.senderId === 'sender-2' &&
                entry.message['type'] === 'ERROR' &&
                entry.message['requestId'] === 'hijack-attempt'
        )
    ).toBe(true);
    expect(
        finalMessages.some(
            (entry) =>
                entry.senderId === 'sender-1' &&
                entry.message['type'] === 'STATUS' &&
                entry.message['phase'] === 'ready' &&
                entry.message['requestId'] === 'media-stop'
        )
    ).toBe(true);
    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#status')).toHaveText('Ready');
    await expect(page.locator('#streamStage')).toBeHidden();
    guards.assertClean();
});

test('streams live WebCodecs-over-DataChannel (DHWC + DHPP) in webgl2 mode and tears down on bound sender disconnect', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.setSenders(['sender-1', 'sender-2']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.deliver(namespace, 'sender-1', {
            mode: 'webcodecs-dc',
            present: 'immediate',
            render: 'webgl2',
            requestId: 'wc-start',
            type: 'STREAM_START'
        });
    }, DISH_NAMESPACE);

    await expect
        .poll(
            async () =>
                (await sentMessages(page)).some(
                    (entry) => entry.message['type'] === 'STREAM_OFFER'
                ),
            { timeout: 10_000 }
        )
        .toBe(true);

    const offerMessage = (await sentMessages(page)).find(
        (entry) => entry.message['type'] === 'STREAM_OFFER'
    );
    const offerSdp =
        typeof offerMessage?.message['sdp'] === 'string'
            ? offerMessage.message['sdp']
            : '';
    const sessionId =
        typeof offerMessage?.message['sessionId'] === 'string'
            ? offerMessage.message['sessionId']
            : '';

    expect(offerSdp.length).toBeGreaterThan(0);
    expect(sessionId).toBe('s-1');

    await page.evaluate(
        async ({ constants, namespace, sdp, sid }) => {
            const canvas = document.createElement('canvas');

            canvas.width = 320;
            canvas.height = 180;

            const ctx = canvas.getContext('2d');
            const senderPc = new RTCPeerConnection({ iceServers: [] });
            let videoDc: RTCDataChannel | null = null;
            let stopped = false;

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
                const channel = event.channel;

                channel.binaryType = 'arraybuffer';

                if (channel.label === 'video') {
                    videoDc = channel;
                } else if (channel.label === 'clock') {
                    channel.onmessage = (msgEvent): void => {
                        if (!(msgEvent.data instanceof ArrayBuffer)) {
                            return;
                        }

                        const input = new DataView(msgEvent.data);

                        if (
                            msgEvent.data.byteLength <
                                constants.dhppPacketBytes ||
                            input.getUint8(0) !== constants.dhppMagic0 ||
                            input.getUint8(1) !== constants.dhppMagic1 ||
                            input.getUint8(2) !== constants.dhppMagic2 ||
                            input.getUint8(3) !== constants.dhppMagic3 ||
                            input.getUint8(4) !== constants.dhppPing
                        ) {
                            return;
                        }

                        const pong = new Uint8Array(constants.dhppPacketBytes);
                        const out = new DataView(pong.buffer);

                        out.setUint8(0, constants.dhppMagic0);
                        out.setUint8(1, constants.dhppMagic1);
                        out.setUint8(2, constants.dhppMagic2);
                        out.setUint8(3, constants.dhppMagic3);
                        out.setUint8(4, constants.dhppPong);
                        out.setUint32(8, input.getUint32(8, true), true);
                        out.setFloat64(16, input.getFloat64(16, true), true);
                        out.setFloat64(24, performance.now(), true);

                        if (channel.readyState === 'open') {
                            channel.send(pong);
                        }
                    };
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
                        chunk.type === 'key' ? constants.flagKey : 0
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
                bitrate: 1_000_000,
                codec: 'vp09.00.41.08',
                framerate: 30,
                height: 180,
                latencyMode: 'realtime',
                width: 320
            });

            await senderPc.setRemoteDescription({ sdp, type: 'offer' });

            const answer = await senderPc.createAnswer();

            await senderPc.setLocalDescription(answer);
            window.__testCast?.deliver(namespace, 'sender-1', {
                requestId: 'wc-answer',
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

                        if (typeof cand === 'string') {
                            void senderPc.addIceCandidate({
                                candidate: cand,
                                sdpMid:
                                    typeof sdpMid === 'string' ? sdpMid : null,
                                sdpMLineIndex:
                                    typeof sdpMLineIndex === 'number'
                                        ? sdpMLineIndex
                                        : null
                            });
                        } else {
                            void senderPc.addIceCandidate(null);
                        }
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
                        frameCounter % 2 === 0 ? '#182436' : '#263850';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.fillStyle = '#4ade80';
                    ctx.fillRect((frameCounter * 13) % 280, 30, 40, 120);
                }

                const vf = new VideoFrame(canvas, {
                    timestamp: frameCounter * 33_333
                });

                try {
                    encoder.encode(vf, { keyFrame: frameCounter % 15 === 0 });
                } finally {
                    vf.close();
                }

                frameCounter += 1;
            }, 33);

            Reflect.set(window, '__stopWcSender', () => {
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
                dhppMagic0: DHPP_MAGIC_0,
                dhppMagic1: DHPP_MAGIC_1,
                dhppMagic2: DHPP_MAGIC_2,
                dhppMagic3: DHPP_MAGIC_3,
                dhppPacketBytes: DHPP_PACKET_BYTES,
                dhppPing: DHPP_KIND_PING,
                dhppPong: DHPP_KIND_PONG,
                dhwcHeaderBytes: DHWC_HEADER_BYTES,
                dhwcMagic0: DHWC_MAGIC_0,
                dhwcMagic1: DHWC_MAGIC_1,
                dhwcMagic2: DHWC_MAGIC_2,
                dhwcMagic3: DHWC_MAGIC_3,
                flagKey: DHWC_FLAG.KEY,
                vp9CodecId: DHWC_CODEC_ID.VP9
            },
            namespace: DISH_NAMESPACE,
            sdp: offerSdp,
            sid: sessionId
        }
    );

    await expect(page.locator('#screen')).toBeHidden({ timeout: 10_000 });
    await expect(
        page.locator('#streamStage > canvas.streamSurface')
    ).toBeVisible({ timeout: 10_000 });
    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const canvas = document.querySelector(
                        '#streamStage > canvas.streamSurface'
                    );

                    if (!(canvas instanceof HTMLCanvasElement)) {
                        return null;
                    }

                    return { height: canvas.height, width: canvas.width };
                }),
            { timeout: 10_000 }
        )
        .toEqual({ height: 180, width: 320 });

    await expect
        .poll(
            async () => {
                await page.evaluate((namespace) => {
                    window.__testCast?.deliver(namespace, 'sender-1', {
                        requestId: 'wc-stats',
                        type: 'STREAM_STATS'
                    });
                }, DISH_NAMESPACE);

                const all = await sentMessages(page);
                const latest = [...all]
                    .reverse()
                    .find(
                        (entry) => entry.message['type'] === 'STREAM_METRICS'
                    );
                const metrics = latest?.message['metrics'];

                if (typeof metrics !== 'object' || metrics === null) {
                    return false;
                }

                const decoded: unknown = Reflect.get(metrics, 'framesDecoded');
                const render: unknown = Reflect.get(metrics, 'render');
                const rtt: unknown = Reflect.get(metrics, 'rttMs');

                return (
                    latest?.message['mode'] === 'webcodecs-dc' &&
                    latest.message['state'] === 'connected' &&
                    render === 'webgl2' &&
                    typeof decoded === 'number' &&
                    decoded > 0 &&
                    typeof rtt === 'number'
                );
            },
            { timeout: 15_000 }
        )
        .toBe(true);

    await page.evaluate((namespace) => {
        const stopFn: unknown = Reflect.get(window, '__stopWcSender');

        if (typeof stopFn === 'function') {
            Reflect.apply(stopFn, window, []);
        }

        window.__testCast?.setSenders(['sender-2']);
        window.__testCast?.emit('senderdisconnected', {
            reason: 'unknown',
            senderId: 'sender-1'
        });
        window.__testCast?.deliver(namespace, 'sender-2', {
            requestId: 'stats-after-disconnect',
            type: 'STREAM_STATS'
        });
    }, DISH_NAMESPACE);

    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#status')).toHaveText('Ready');
    await expect(page.locator('#streamStage')).toBeHidden();

    await expect
        .poll(async () => {
            const all = await sentMessages(page);

            return all.some(
                (entry) =>
                    entry.message['type'] === 'STREAM_METRICS' &&
                    entry.message['requestId'] === 'stats-after-disconnect' &&
                    entry.message['state'] === 'idle'
            );
        })
        .toBe(true);

    guards.assertClean();
});

/**
 * Run a full real-Chromium WebCodecs-over-DataChannel loopback session with
 * live VP9 video (DHWC) and live Opus stereo audio (DHWA) over the unordered
 * 'audio' DataChannel, verifying decoded audio metrics and clean teardown.
 * @param page - Playwright page.
 * @param requestedAudioRender - Requested audioRender option on STREAM_START.
 * @param expectedAudioRender - Expected resolved audioRender reported in STREAM_METRICS.
 */
async function verifyWebCodecsAudioLoopback(
    page: Page,
    requestedAudioRender: WebCodecsAudioRenderMode,
    expectedAudioRender: ResolvedAudioRenderMode
): Promise<void> {
    const guards = await openReceiver(page);

    await page.evaluate(
        ({ audioRender, namespace }) => {
            window.__testCast?.setSenders(['sender-1']);
            window.__testCast?.emit('ready', {});
            window.__testCast?.deliver(namespace, 'sender-1', {
                audio: true,
                audioRender,
                mode: 'webcodecs-dc',
                present: 'immediate',
                render: '2d',
                requestId: `wc-audio-${audioRender}`,
                type: 'STREAM_START'
            });
        },
        {
            audioRender: requestedAudioRender,
            namespace: DISH_NAMESPACE
        }
    );

    await expect
        .poll(
            async () =>
                (await sentMessages(page)).some(
                    (entry) => entry.message['type'] === 'STREAM_OFFER'
                ),
            { timeout: 10_000 }
        )
        .toBe(true);

    const offerMessage = (await sentMessages(page)).find(
        (entry) => entry.message['type'] === 'STREAM_OFFER'
    );
    const offerSdp =
        typeof offerMessage?.message['sdp'] === 'string'
            ? offerMessage.message['sdp']
            : '';
    const sessionId =
        typeof offerMessage?.message['sessionId'] === 'string'
            ? offerMessage.message['sessionId']
            : '';

    expect(offerSdp.length).toBeGreaterThan(0);
    expect(sessionId).toBe('s-1');

    await page.evaluate(
        async ({ constants, namespace, sdp, sid }) => {
            const canvas = document.createElement('canvas');

            canvas.width = 320;
            canvas.height = 180;

            const ctx = canvas.getContext('2d');
            const senderPc = new RTCPeerConnection({ iceServers: [] });
            let audioDc: RTCDataChannel | null = null;
            let stopped = false;
            let videoDc: RTCDataChannel | null = null;

            const buildDhwa = (
                flags: number,
                frameId: number,
                hostCaptureMs: number,
                payload: Uint8Array
            ): Uint8Array<ArrayBuffer> => {
                const packet = new Uint8Array(
                    constants.dhwaHeaderBytes + payload.byteLength
                );
                const view = new DataView(packet.buffer);

                view.setUint8(0, constants.dhwaMagic0);
                view.setUint8(1, constants.dhwaMagic1);
                view.setUint8(2, constants.dhwaMagic2);
                view.setUint8(3, constants.dhwaMagic3);
                view.setUint8(4, constants.opusCodecId);
                view.setUint8(5, flags);
                view.setUint8(6, 2);
                view.setUint8(7, 0);
                view.setUint16(8, 48_000, true);
                view.setUint16(10, payload.byteLength, true);
                view.setUint32(12, frameId, true);
                view.setFloat64(16, hostCaptureMs, true);
                packet.set(payload, constants.dhwaHeaderBytes);

                return packet;
            };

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
                const channel = event.channel;

                channel.binaryType = 'arraybuffer';

                if (channel.label === 'video') {
                    videoDc = channel;
                } else if (channel.label === 'audio') {
                    audioDc = channel;
                } else if (channel.label === 'clock') {
                    channel.onmessage = (msgEvent): void => {
                        if (!(msgEvent.data instanceof ArrayBuffer)) {
                            return;
                        }

                        const input = new DataView(msgEvent.data);

                        if (
                            msgEvent.data.byteLength <
                                constants.dhppPacketBytes ||
                            input.getUint8(0) !== constants.dhppMagic0 ||
                            input.getUint8(1) !== constants.dhppMagic1 ||
                            input.getUint8(2) !== constants.dhppMagic2 ||
                            input.getUint8(3) !== constants.dhppMagic3 ||
                            input.getUint8(4) !== constants.dhppPing
                        ) {
                            return;
                        }

                        const pong = new Uint8Array(constants.dhppPacketBytes);
                        const out = new DataView(pong.buffer);

                        out.setUint8(0, constants.dhppMagic0);
                        out.setUint8(1, constants.dhppMagic1);
                        out.setUint8(2, constants.dhppMagic2);
                        out.setUint8(3, constants.dhppMagic3);
                        out.setUint8(4, constants.dhppPong);
                        out.setUint32(8, input.getUint32(8, true), true);
                        out.setFloat64(16, input.getFloat64(16, true), true);
                        out.setFloat64(24, performance.now(), true);

                        if (channel.readyState === 'open') {
                            channel.send(pong);
                        }
                    };
                }
            };

            let encodedVideoSeq = 0;
            const videoEncoder = new VideoEncoder({
                error: (): void => undefined,
                output: (chunk): void => {
                    if (stopped || videoDc?.readyState !== 'open') {
                        return;
                    }

                    const payload = new Uint8Array(chunk.byteLength);

                    chunk.copyTo(payload);

                    const frameId = encodedVideoSeq;

                    encodedVideoSeq += 1;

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
                        chunk.type === 'key' ? constants.flagKey : 0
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

            videoEncoder.configure({
                bitrate: 1_000_000,
                codec: 'vp09.00.41.08',
                framerate: 30,
                height: 180,
                latencyMode: 'realtime',
                width: 320
            });

            let encodedAudioSeq = 0;
            let sentAudioDesc = false;
            const audioEncoder = new AudioEncoder({
                error: (): void => undefined,
                output: (chunk, metadata): void => {
                    if (stopped || audioDc?.readyState !== 'open') {
                        return;
                    }

                    const desc = metadata?.decoderConfig?.description;

                    if (!sentAudioDesc && desc !== undefined) {
                        const descBytes =
                            desc instanceof ArrayBuffer
                                ? new Uint8Array(desc)
                                : ArrayBuffer.isView(desc)
                                  ? new Uint8Array(
                                        desc.buffer,
                                        desc.byteOffset,
                                        desc.byteLength
                                    )
                                  : null;

                        if (descBytes !== null && descBytes.byteLength > 0) {
                            sentAudioDesc = true;
                            audioDc.send(
                                buildDhwa(
                                    constants.dhwaFlagDesc,
                                    0,
                                    performance.now(),
                                    descBytes
                                )
                            );
                        }
                    }

                    const payload = new Uint8Array(chunk.byteLength);

                    chunk.copyTo(payload);

                    const frameId = encodedAudioSeq;

                    encodedAudioSeq += 1;
                    audioDc.send(
                        buildDhwa(
                            chunk.type === 'key' ? constants.dhwaFlagKey : 0,
                            frameId,
                            performance.now(),
                            payload
                        )
                    );
                }
            });

            audioEncoder.configure({
                bitrate: 128_000,
                codec: 'opus',
                numberOfChannels: 2,
                sampleRate: 48_000
            });

            await senderPc.setRemoteDescription({ sdp, type: 'offer' });

            const answer = await senderPc.createAnswer();

            await senderPc.setLocalDescription(answer);
            window.__testCast?.deliver(namespace, 'sender-1', {
                requestId: 'wc-audio-answer',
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

                        if (typeof cand === 'string') {
                            void senderPc.addIceCandidate({
                                candidate: cand,
                                sdpMid:
                                    typeof sdpMid === 'string' ? sdpMid : null,
                                sdpMLineIndex:
                                    typeof sdpMLineIndex === 'number'
                                        ? sdpMLineIndex
                                        : null
                            });
                        } else {
                            void senderPc.addIceCandidate(null);
                        }
                    }
                }
            }, 20);

            let videoCounter = 0;
            const videoTimer = window.setInterval(() => {
                if (
                    stopped ||
                    videoDc?.readyState !== 'open' ||
                    videoEncoder.state !== 'configured'
                ) {
                    return;
                }

                if (ctx !== null) {
                    ctx.fillStyle =
                        videoCounter % 2 === 0 ? '#182436' : '#263850';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.fillStyle = '#38bdf8';
                    ctx.fillRect((videoCounter * 13) % 280, 30, 40, 120);
                }

                const vf = new VideoFrame(canvas, {
                    timestamp: videoCounter * 33_333
                });

                try {
                    videoEncoder.encode(vf, {
                        keyFrame: videoCounter % 15 === 0
                    });
                } finally {
                    vf.close();
                }

                videoCounter += 1;
            }, 33);

            let audioCounter = 0;
            const audioTimer = window.setInterval(() => {
                if (
                    stopped ||
                    audioDc?.readyState !== 'open' ||
                    audioEncoder.state !== 'configured'
                ) {
                    return;
                }

                const framesPerChunk = 960;
                const samples = new Float32Array(framesPerChunk * 2);

                for (let idx = 0; idx < framesPerChunk; idx += 1) {
                    const sample =
                        Math.sin(
                            (2 *
                                Math.PI *
                                440 *
                                (audioCounter * framesPerChunk + idx)) /
                                48_000
                        ) * 0.1;

                    samples[idx] = sample;
                    samples[framesPerChunk + idx] = sample;
                }

                const audioData = new AudioData({
                    data: samples,
                    format: 'f32-planar',
                    numberOfChannels: 2,
                    numberOfFrames: framesPerChunk,
                    sampleRate: 48_000,
                    timestamp: audioCounter * 20_000
                });

                try {
                    audioEncoder.encode(audioData);
                } finally {
                    audioData.close();
                }

                audioCounter += 1;
            }, 20);

            Reflect.set(window, '__stopWcAudioSender', () => {
                stopped = true;
                window.clearInterval(videoTimer);
                window.clearInterval(audioTimer);
                window.clearInterval(icePump);

                if (videoEncoder.state !== 'closed') {
                    videoEncoder.close();
                }

                if (audioEncoder.state !== 'closed') {
                    audioEncoder.close();
                }

                senderPc.close();
            });
        },
        {
            constants: {
                dhppMagic0: DHPP_MAGIC_0,
                dhppMagic1: DHPP_MAGIC_1,
                dhppMagic2: DHPP_MAGIC_2,
                dhppMagic3: DHPP_MAGIC_3,
                dhppPacketBytes: DHPP_PACKET_BYTES,
                dhppPing: DHPP_KIND_PING,
                dhppPong: DHPP_KIND_PONG,
                dhwaFlagDesc: DHWA_FLAG.DESC,
                dhwaFlagKey: DHWA_FLAG.KEY,
                dhwaHeaderBytes: DHWA_HEADER_BYTES,
                dhwaMagic0: DHWA_MAGIC_0,
                dhwaMagic1: DHWA_MAGIC_1,
                dhwaMagic2: DHWA_MAGIC_2,
                dhwaMagic3: DHWA_MAGIC_3,
                dhwcHeaderBytes: DHWC_HEADER_BYTES,
                dhwcMagic0: DHWC_MAGIC_0,
                dhwcMagic1: DHWC_MAGIC_1,
                dhwcMagic2: DHWC_MAGIC_2,
                dhwcMagic3: DHWC_MAGIC_3,
                flagKey: DHWC_FLAG.KEY,
                opusCodecId: DHWA_CODEC_ID.OPUS,
                vp9CodecId: DHWC_CODEC_ID.VP9
            },
            namespace: DISH_NAMESPACE,
            sdp: offerSdp,
            sid: sessionId
        }
    );

    await expect(page.locator('#screen')).toBeHidden({ timeout: 10_000 });
    await expect(
        page.locator('#streamStage > canvas.streamSurface')
    ).toBeVisible({ timeout: 10_000 });

    await expect
        .poll(
            async () => {
                await page.evaluate((namespace) => {
                    window.__testCast?.deliver(namespace, 'sender-1', {
                        requestId: 'wc-audio-stats',
                        type: 'STREAM_STATS'
                    });
                }, DISH_NAMESPACE);

                const all = await sentMessages(page);
                const latest = [...all]
                    .reverse()
                    .find(
                        (entry) => entry.message['type'] === 'STREAM_METRICS'
                    );
                const metrics = latest?.message['metrics'];

                if (typeof metrics !== 'object' || metrics === null) {
                    return false;
                }

                const audioFrames: unknown = Reflect.get(
                    metrics,
                    'audioFramesDecoded'
                );
                const audioCodec: unknown = Reflect.get(metrics, 'audioCodec');
                const audioChannels: unknown = Reflect.get(
                    metrics,
                    'audioChannels'
                );
                const audioRender: unknown = Reflect.get(
                    metrics,
                    'audioRender'
                );
                const audioError: unknown = Reflect.get(metrics, 'audioError');

                return (
                    latest?.message['mode'] === 'webcodecs-dc' &&
                    latest.message['state'] === 'connected' &&
                    typeof audioFrames === 'number' &&
                    audioFrames > 0 &&
                    audioCodec === 'opus' &&
                    audioChannels === 2 &&
                    audioRender === expectedAudioRender &&
                    audioError === null
                );
            },
            { timeout: 15_000 }
        )
        .toBe(true);

    await page.evaluate((namespace) => {
        const stopFn: unknown = Reflect.get(window, '__stopWcAudioSender');

        if (typeof stopFn === 'function') {
            Reflect.apply(stopFn, window, []);
        }

        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'wc-audio-stop',
            type: 'STREAM_STOP'
        });
    }, DISH_NAMESPACE);

    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#status')).toHaveText('Ready');
    await expect(page.locator('#streamStage')).toBeHidden();
    guards.assertClean();
}

test('streams live WebCodecs Opus audio (DHWA) over loopback DataChannel with audioRender auto resolving to mstg', async ({
    page
}) => {
    await verifyWebCodecsAudioLoopback(page, 'auto', 'mstg');
});

test('streams live WebCodecs Opus audio (DHWA) over loopback DataChannel with audioRender webaudio', async ({
    page
}) => {
    await verifyWebCodecsAudioLoopback(page, 'webaudio', 'webaudio');
});

test('streams WebCodecs DC with render auto, unordered video-u, pinned HUD, STREAM_KEYFRAME on timeout and mid-stream 320x180 to 640x360 switch', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.deliver(namespace, 'sender-1', {
            mode: 'webcodecs-dc',
            overlay: 'pinned',
            present: 'immediate',
            render: 'auto',
            requestId: 'wc-v05-start',
            type: 'STREAM_START',
            unorderedVideo: true
        });
    }, DISH_NAMESPACE);

    await expect
        .poll(
            async () =>
                (await sentMessages(page)).some(
                    (entry) => entry.message['type'] === 'STREAM_OFFER'
                ),
            { timeout: 10_000 }
        )
        .toBe(true);

    const offerMessage = (await sentMessages(page)).find(
        (entry) => entry.message['type'] === 'STREAM_OFFER'
    );
    const offerSdp =
        typeof offerMessage?.message['sdp'] === 'string'
            ? offerMessage.message['sdp']
            : '';
    const sessionId =
        typeof offerMessage?.message['sessionId'] === 'string'
            ? offerMessage.message['sessionId']
            : '';

    expect(offerSdp.length).toBeGreaterThan(0);
    expect(sessionId).toBe('s-1');

    await page.evaluate(
        async ({ constants, namespace, sdp, sid }) => {
            const canvas = document.createElement('canvas');

            canvas.width = 320;
            canvas.height = 180;

            const ctx = canvas.getContext('2d');
            const senderPc = new RTCPeerConnection({ iceServers: [] });
            let forceNextKey = true;
            let stopped = false;
            let videoDc: RTCDataChannel | null = null;
            let videoUDc: RTCDataChannel | null = null;

            const encodePacket = (
                flags: number,
                chunkIdx: number,
                chunkCount: number,
                frameId: number,
                payload: Uint8Array
            ): Uint8Array<ArrayBuffer> => {
                const packet = new Uint8Array(
                    constants.dhwcHeaderBytes + payload.byteLength
                );
                const view = new DataView(packet.buffer);

                view.setUint8(0, constants.dhwcMagic0);
                view.setUint8(1, constants.dhwcMagic1);
                view.setUint8(2, constants.dhwcMagic2);
                view.setUint8(3, constants.dhwcMagic3);
                view.setUint8(4, constants.vp9CodecId);
                view.setUint8(5, flags);
                view.setUint8(6, chunkIdx);
                view.setUint8(7, chunkCount);
                view.setUint32(8, frameId, true);
                view.setUint32(12, payload.byteLength, true);
                view.setFloat64(16, performance.now(), true);
                packet.set(payload, constants.dhwcHeaderBytes);

                return packet;
            };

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
                const channel = event.channel;

                channel.binaryType = 'arraybuffer';

                if (channel.label === 'video') {
                    videoDc = channel;
                } else if (channel.label === 'video-u') {
                    videoUDc = channel;
                } else if (channel.label === 'clock') {
                    channel.onmessage = (msgEvent): void => {
                        if (!(msgEvent.data instanceof ArrayBuffer)) {
                            return;
                        }

                        const input = new DataView(msgEvent.data);

                        if (
                            msgEvent.data.byteLength <
                                constants.dhppPacketBytes ||
                            input.getUint8(0) !== constants.dhppMagic0 ||
                            input.getUint8(1) !== constants.dhppMagic1 ||
                            input.getUint8(2) !== constants.dhppMagic2 ||
                            input.getUint8(3) !== constants.dhppMagic3 ||
                            input.getUint8(4) !== constants.dhppPing
                        ) {
                            return;
                        }

                        const pong = new Uint8Array(constants.dhppPacketBytes);
                        const out = new DataView(pong.buffer);

                        out.setUint8(0, constants.dhppMagic0);
                        out.setUint8(1, constants.dhppMagic1);
                        out.setUint8(2, constants.dhppMagic2);
                        out.setUint8(3, constants.dhppMagic3);
                        out.setUint8(4, constants.dhppPong);
                        out.setUint32(8, input.getUint32(8, true), true);
                        out.setFloat64(16, input.getFloat64(16, true), true);
                        out.setFloat64(24, performance.now(), true);

                        if (channel.readyState === 'open') {
                            channel.send(pong);
                        }
                    };
                }
            };

            let encodedSeq = 0;
            const encoder = new VideoEncoder({
                error: (): void => undefined,
                output: (chunk): void => {
                    if (stopped) {
                        return;
                    }

                    const isKey = chunk.type === 'key';
                    const target =
                        !isKey && videoUDc?.readyState === 'open'
                            ? videoUDc
                            : videoDc;

                    if (target?.readyState !== 'open') {
                        return;
                    }

                    const payload = new Uint8Array(chunk.byteLength);

                    chunk.copyTo(payload);

                    const frameId = encodedSeq;

                    encodedSeq += 1;
                    target.send(
                        encodePacket(
                            isKey ? constants.flagKey : 0,
                            0,
                            1,
                            frameId,
                            payload
                        )
                    );
                }
            });

            encoder.configure({
                bitrate: 1_000_000,
                codec: 'vp09.00.41.08',
                framerate: 30,
                height: 180,
                latencyMode: 'realtime',
                width: 320
            });

            await senderPc.setRemoteDescription({ sdp, type: 'offer' });

            const answer = await senderPc.createAnswer();

            await senderPc.setLocalDescription(answer);
            window.__testCast?.deliver(namespace, 'sender-1', {
                requestId: 'wc-v05-answer',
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

                        if (typeof cand === 'string') {
                            void senderPc.addIceCandidate({
                                candidate: cand,
                                sdpMid:
                                    typeof sdpMid === 'string' ? sdpMid : null,
                                sdpMLineIndex:
                                    typeof sdpMLineIndex === 'number'
                                        ? sdpMLineIndex
                                        : null
                            });
                        } else {
                            void senderPc.addIceCandidate(null);
                        }
                    }
                }
            }, 20);

            let frameCounter = 0;
            const encodeTimer = window.setInterval(() => {
                if (
                    stopped ||
                    videoDc?.readyState !== 'open' ||
                    videoUDc?.readyState !== 'open' ||
                    encoder.state !== 'configured'
                ) {
                    return;
                }

                if (ctx !== null) {
                    ctx.fillStyle =
                        frameCounter % 2 === 0 ? '#122030' : '#243a54';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.fillStyle = '#38bdf8';
                    ctx.fillRect(
                        (frameCounter * 17) % Math.max(1, canvas.width - 40),
                        24,
                        40,
                        Math.max(40, canvas.height - 48)
                    );
                }

                const vf = new VideoFrame(canvas, {
                    timestamp: frameCounter * 33_333
                });
                const keyFrame = forceNextKey || frameCounter % 30 === 0;

                forceNextKey = false;

                try {
                    encoder.encode(vf, { keyFrame });
                } finally {
                    vf.close();
                }

                frameCounter += 1;
            }, 33);

            Reflect.set(window, '__sendIncompleteUnordered', () => {
                if (videoUDc?.readyState !== 'open') {
                    return false;
                }

                videoUDc.send(
                    encodePacket(0, 0, 2, 900_000, new Uint8Array([1, 2, 3, 4]))
                );

                return true;
            });

            Reflect.set(window, '__switchResolution640', () => {
                canvas.width = 640;
                canvas.height = 360;
                encoder.configure({
                    bitrate: 2_000_000,
                    codec: 'vp09.00.41.08',
                    framerate: 30,
                    height: 360,
                    latencyMode: 'realtime',
                    width: 640
                });
                forceNextKey = true;
            });

            Reflect.set(window, '__stopV05Sender', () => {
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
                dhppMagic0: DHPP_MAGIC_0,
                dhppMagic1: DHPP_MAGIC_1,
                dhppMagic2: DHPP_MAGIC_2,
                dhppMagic3: DHPP_MAGIC_3,
                dhppPacketBytes: DHPP_PACKET_BYTES,
                dhppPing: DHPP_KIND_PING,
                dhppPong: DHPP_KIND_PONG,
                dhwcHeaderBytes: DHWC_HEADER_BYTES,
                dhwcMagic0: DHWC_MAGIC_0,
                dhwcMagic1: DHWC_MAGIC_1,
                dhwcMagic2: DHWC_MAGIC_2,
                dhwcMagic3: DHWC_MAGIC_3,
                flagKey: DHWC_FLAG.KEY,
                vp9CodecId: DHWC_CODEC_ID.VP9
            },
            namespace: DISH_NAMESPACE,
            sdp: offerSdp,
            sid: sessionId
        }
    );

    await expect(page.locator('#screen')).toBeHidden({ timeout: 10_000 });
    await expect(
        page.locator('#streamStage > video.streamSurface')
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('#streamOverlay')).toBeVisible({
        timeout: 10_000
    });

    let decodedBeforeSwitch = 0;

    await expect
        .poll(
            async () => {
                await page.evaluate((namespace) => {
                    window.__testCast?.deliver(namespace, 'sender-1', {
                        requestId: 'v05-stats-1',
                        type: 'STREAM_STATS'
                    });
                }, DISH_NAMESPACE);

                const all = await sentMessages(page);
                const latest = [...all]
                    .reverse()
                    .find(
                        (entry) =>
                            entry.message['type'] === 'STREAM_METRICS' &&
                            entry.message['requestId'] === 'v05-stats-1'
                    );
                const metrics = latest?.message['metrics'];

                if (typeof metrics !== 'object' || metrics === null) {
                    return false;
                }

                const decoded: unknown = Reflect.get(metrics, 'framesDecoded');
                const render: unknown = Reflect.get(metrics, 'render');
                const unordered: unknown = Reflect.get(
                    metrics,
                    'unorderedVideo'
                );
                const fw: unknown = Reflect.get(metrics, 'frameWidth');
                const fh: unknown = Reflect.get(metrics, 'frameHeight');
                const playbackDropped: unknown = Reflect.get(
                    metrics,
                    'videoPlaybackDropped'
                );
                const playbackTotal: unknown = Reflect.get(
                    metrics,
                    'videoPlaybackTotal'
                );

                if (typeof decoded === 'number') {
                    decodedBeforeSwitch = decoded;
                }

                return (
                    render === 'mstg' &&
                    unordered === true &&
                    fw === 320 &&
                    fh === 180 &&
                    typeof decoded === 'number' &&
                    decoded > 0 &&
                    typeof playbackDropped === 'number' &&
                    typeof playbackTotal === 'number'
                );
            },
            { timeout: 15_000 }
        )
        .toBe(true);

    await expect(page.locator('#streamOverlay')).toContainText('WC-DC U');
    await expect(page.locator('#streamOverlay')).toContainText('MSTG');
    await expect(page.locator('#streamOverlay')).toContainText('320x180');
    expect(
        await page.locator('#streamOverlay script, #streamOverlay img').count()
    ).toBe(0);

    // Send chunk 0 of a 2-chunk frame on 'video-u' without chunk 1 -> receiver emits STREAM_KEYFRAME.
    const sentIncomplete = await page.evaluate((): boolean => {
        const fn: unknown = Reflect.get(window, '__sendIncompleteUnordered');

        if (typeof fn !== 'function') {
            return false;
        }

        const result: unknown = Reflect.apply(fn, window, []);

        return result === true;
    });

    expect(sentIncomplete).toBe(true);

    await expect
        .poll(
            async () =>
                (await sentMessages(page)).some(
                    (entry) =>
                        entry.senderId === 'sender-1' &&
                        entry.message['type'] === 'STREAM_KEYFRAME' &&
                        entry.message['reason'] === 'reassembly-timeout' &&
                        entry.message['frameId'] === 900_000 &&
                        entry.message['sessionId'] === 's-1'
                ),
            { timeout: 5000 }
        )
        .toBe(true);

    // Reconfigure sender encoder mid-stream from 320x180 -> 640x360 with a new keyframe.
    await page.evaluate(() => {
        const fn: unknown = Reflect.get(window, '__switchResolution640');

        if (typeof fn === 'function') {
            Reflect.apply(fn, window, []);
        }
    });

    await expect
        .poll(
            async () => {
                await page.evaluate((namespace) => {
                    window.__testCast?.deliver(namespace, 'sender-1', {
                        requestId: 'v05-stats-2',
                        type: 'STREAM_STATS'
                    });
                }, DISH_NAMESPACE);

                const all = await sentMessages(page);
                const latest = [...all]
                    .reverse()
                    .find(
                        (entry) =>
                            entry.message['type'] === 'STREAM_METRICS' &&
                            entry.message['requestId'] === 'v05-stats-2'
                    );
                const metrics = latest?.message['metrics'];

                if (typeof metrics !== 'object' || metrics === null) {
                    return false;
                }

                const decoded: unknown = Reflect.get(metrics, 'framesDecoded');
                const fw: unknown = Reflect.get(metrics, 'frameWidth');
                const fh: unknown = Reflect.get(metrics, 'frameHeight');

                return (
                    fw === 640 &&
                    fh === 360 &&
                    typeof decoded === 'number' &&
                    decoded > decodedBeforeSwitch
                );
            },
            { timeout: 15_000 }
        )
        .toBe(true);

    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const video = document.querySelector(
                        '#streamStage > video.streamSurface'
                    );

                    if (!(video instanceof HTMLVideoElement)) {
                        return null;
                    }

                    return {
                        height: video.videoHeight,
                        width: video.videoWidth
                    };
                }),
            { timeout: 10_000 }
        )
        .toEqual({ height: 360, width: 640 });
    await expect(page.locator('#streamOverlay')).toContainText('640x360');

    await page.evaluate((namespace) => {
        const stopFn: unknown = Reflect.get(window, '__stopV05Sender');

        if (typeof stopFn === 'function') {
            Reflect.apply(stopFn, window, []);
        }

        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'v05-stop',
            type: 'STREAM_STOP'
        });
    }, DISH_NAMESPACE);

    await expect(page.locator('#streamOverlay')).toBeHidden();
    await expect(page.locator('#streamStage')).toBeHidden();
    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#status')).toHaveText('Ready');
    guards.assertClean();
});

test('shows intro overlay HUD on render, fades and auto-hides cleanly with zero page errors', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.deliver(namespace, 'sender-1', {
            mode: 'webcodecs-dc',
            overlay: 'intro',
            present: 'immediate',
            render: 'auto',
            requestId: 'wc-intro-start',
            type: 'STREAM_START'
        });
    }, DISH_NAMESPACE);

    await expect
        .poll(
            async () =>
                (await sentMessages(page)).some(
                    (entry) => entry.message['type'] === 'STREAM_OFFER'
                ),
            { timeout: 10_000 }
        )
        .toBe(true);

    const offerMessage = (await sentMessages(page)).find(
        (entry) => entry.message['type'] === 'STREAM_OFFER'
    );
    const offerSdp =
        typeof offerMessage?.message['sdp'] === 'string'
            ? offerMessage.message['sdp']
            : '';
    const sessionId =
        typeof offerMessage?.message['sessionId'] === 'string'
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
                        chunk.type === 'key' ? constants.flagKey : 0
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
                requestId: 'wc-intro-answer',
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

                        if (typeof cand === 'string') {
                            void senderPc.addIceCandidate({
                                candidate: cand,
                                sdpMid:
                                    typeof sdpMid === 'string' ? sdpMid : null,
                                sdpMLineIndex:
                                    typeof sdpMLineIndex === 'number'
                                        ? sdpMLineIndex
                                        : null
                            });
                        } else {
                            void senderPc.addIceCandidate(null);
                        }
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
                    ctx.fillStyle = '#182436';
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

            Reflect.set(window, '__stopIntroSender', () => {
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
                flagKey: DHWC_FLAG.KEY,
                vp9CodecId: DHWC_CODEC_ID.VP9
            },
            namespace: DISH_NAMESPACE,
            sdp: offerSdp,
            sid: sessionId
        }
    );

    await expect(page.locator('#streamOverlay')).toBeVisible({
        timeout: 10_000
    });
    await expect(page.locator('#streamOverlay')).toContainText('Dish');
    await expect(page.locator('#streamOverlay')).toBeHidden({
        timeout: 12_000
    });
    await expect(page.locator('#screen')).toBeHidden();

    await page.evaluate((namespace) => {
        const stopFn: unknown = Reflect.get(window, '__stopIntroSender');

        if (typeof stopFn === 'function') {
            Reflect.apply(stopFn, window, []);
        }

        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'wc-intro-stop',
            type: 'STREAM_STOP'
        });
    }, DISH_NAMESPACE);

    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#streamStage')).toBeHidden();
    guards.assertClean();
});

test('streams hybrid webrtc-media video with dcAudio Opus DHWA over unordered audio DC, pinned HUD and live STREAM_SYNC_DELAY', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.setSenders(['sender-1']);
        window.__testCast?.emit('ready', {});
        window.__testCast?.deliver(namespace, 'sender-1', {
            audio: true,
            audioRender: 'auto',
            dcAudio: true,
            hintMs: 0,
            mode: 'webrtc-media',
            overlay: 'pinned',
            requestId: 'hybrid-start',
            type: 'STREAM_START',
            videoSyncDelayMs: 30
        });
    }, DISH_NAMESPACE);

    await expect
        .poll(
            async () =>
                (await sentMessages(page)).some(
                    (entry) => entry.message['type'] === 'STREAM_OFFER'
                ),
            { timeout: 10_000 }
        )
        .toBe(true);

    const offerMessage = (await sentMessages(page)).find(
        (entry) => entry.message['type'] === 'STREAM_OFFER'
    );
    const offerSdp =
        typeof offerMessage?.message['sdp'] === 'string'
            ? offerMessage.message['sdp']
            : '';
    const sessionId =
        typeof offerMessage?.message['sessionId'] === 'string'
            ? offerMessage.message['sessionId']
            : '';

    expect(offerSdp.length).toBeGreaterThan(0);
    expect(sessionId).toBe('s-1');

    await page.evaluate(
        async ({ constants, namespace, sdp, sid }) => {
            const canvas = document.createElement('canvas');

            canvas.width = 320;
            canvas.height = 180;

            const ctx = canvas.getContext('2d');
            let frameIndex = 0;
            let audioDc: RTCDataChannel | null = null;
            let stopped = false;

            const buildDhwa = (
                flags: number,
                frameId: number,
                hostCaptureMs: number,
                payload: Uint8Array
            ): Uint8Array<ArrayBuffer> => {
                const packet = new Uint8Array(
                    constants.dhwaHeaderBytes + payload.byteLength
                );
                const view = new DataView(packet.buffer);

                view.setUint8(0, constants.dhwaMagic0);
                view.setUint8(1, constants.dhwaMagic1);
                view.setUint8(2, constants.dhwaMagic2);
                view.setUint8(3, constants.dhwaMagic3);
                view.setUint8(4, constants.opusCodecId);
                view.setUint8(5, flags);
                view.setUint8(6, 2);
                view.setUint8(7, 0);
                view.setUint16(8, 48_000, true);
                view.setUint16(10, payload.byteLength, true);
                view.setUint32(12, frameId, true);
                view.setFloat64(16, hostCaptureMs, true);
                packet.set(payload, constants.dhwaHeaderBytes);

                return packet;
            };

            const drawTick = (): void => {
                if (ctx !== null) {
                    ctx.fillStyle =
                        frameIndex % 2 === 0 ? '#112233' : '#224466';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.fillStyle = '#00f5d4';
                    ctx.fillRect((frameIndex * 11) % 280, 40, 40, 100);
                }

                frameIndex += 1;
            };

            drawTick();

            const drawTimer = window.setInterval(drawTick, 33);
            const stream = canvas.captureStream(30);
            const senderPc = new RTCPeerConnection({ iceServers: [] });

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
                if (event.channel.label === 'audio') {
                    event.channel.binaryType = 'arraybuffer';
                    audioDc = event.channel;
                } else if (event.channel.label === 'meta') {
                    event.channel.onmessage = (msgEvent): void => {
                        if (typeof msgEvent.data !== 'string') {
                            return;
                        }

                        const parsed: unknown = JSON.parse(msgEvent.data);

                        if (
                            typeof parsed === 'object' &&
                            parsed !== null &&
                            Reflect.get(parsed, 't') === 'ping'
                        ) {
                            const pingId: unknown = Reflect.get(parsed, 'id');
                            const pingT0: unknown = Reflect.get(parsed, 't0');

                            event.channel.send(
                                JSON.stringify({
                                    id: pingId,
                                    senderNowMs: performance.now(),
                                    t: 'pong',
                                    t0: pingT0
                                })
                            );
                        }
                    };
                }
            };

            let encodedAudioSeq = 0;
            const audioEncoder = new AudioEncoder({
                error: (): void => undefined,
                output: (chunk): void => {
                    if (stopped || audioDc?.readyState !== 'open') {
                        return;
                    }

                    const payload = new Uint8Array(chunk.byteLength);

                    chunk.copyTo(payload);

                    const frameId = encodedAudioSeq;

                    encodedAudioSeq += 1;
                    audioDc.send(
                        buildDhwa(
                            chunk.type === 'key' ? constants.dhwaFlagKey : 0,
                            frameId,
                            performance.now(),
                            payload
                        )
                    );
                }
            });

            audioEncoder.configure({
                bitrate: 128_000,
                codec: 'opus',
                numberOfChannels: 2,
                sampleRate: 48_000
            });

            await senderPc.setRemoteDescription({ sdp, type: 'offer' });

            for (const track of stream.getVideoTracks()) {
                senderPc.addTrack(track, stream);
            }

            const answer = await senderPc.createAnswer();

            await senderPc.setLocalDescription(answer);
            window.__testCast?.deliver(namespace, 'sender-1', {
                requestId: 'hybrid-answer',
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

                        if (typeof cand === 'string') {
                            void senderPc.addIceCandidate({
                                candidate: cand,
                                sdpMid:
                                    typeof sdpMid === 'string' ? sdpMid : null,
                                sdpMLineIndex:
                                    typeof sdpMLineIndex === 'number'
                                        ? sdpMLineIndex
                                        : null
                            });
                        } else {
                            void senderPc.addIceCandidate(null);
                        }
                    }
                }
            }, 20);

            let audioCounter = 0;
            const audioTimer = window.setInterval(() => {
                if (
                    stopped ||
                    audioDc?.readyState !== 'open' ||
                    audioEncoder.state !== 'configured'
                ) {
                    return;
                }

                const framesPerChunk = 960;
                const samples = new Float32Array(framesPerChunk * 2);
                const audioData = new AudioData({
                    data: samples,
                    format: 'f32-planar',
                    numberOfChannels: 2,
                    numberOfFrames: framesPerChunk,
                    sampleRate: 48_000,
                    timestamp: audioCounter * 20_000
                });

                try {
                    audioEncoder.encode(audioData);
                } finally {
                    audioData.close();
                }

                audioCounter += 1;
            }, 20);

            Reflect.set(window, '__stopHybridSender', () => {
                stopped = true;
                window.clearInterval(drawTimer);
                window.clearInterval(audioTimer);
                window.clearInterval(icePump);

                if (audioEncoder.state !== 'closed') {
                    audioEncoder.close();
                }

                for (const track of stream.getTracks()) {
                    track.stop();
                }

                senderPc.close();
            });
        },
        {
            constants: {
                dhwaFlagKey: DHWA_FLAG.KEY,
                dhwaHeaderBytes: DHWA_HEADER_BYTES,
                dhwaMagic0: DHWA_MAGIC_0,
                dhwaMagic1: DHWA_MAGIC_1,
                dhwaMagic2: DHWA_MAGIC_2,
                dhwaMagic3: DHWA_MAGIC_3,
                opusCodecId: DHWA_CODEC_ID.OPUS
            },
            namespace: DISH_NAMESPACE,
            sdp: offerSdp,
            sid: sessionId
        }
    );

    await expect(page.locator('#screen')).toBeHidden({ timeout: 10_000 });
    await expect(page.locator('#streamOverlay')).toBeVisible({
        timeout: 10_000
    });

    await expect
        .poll(
            async () => {
                await page.evaluate((namespace) => {
                    window.__testCast?.deliver(namespace, 'sender-1', {
                        requestId: 'hybrid-stats',
                        type: 'STREAM_STATS'
                    });
                }, DISH_NAMESPACE);

                const all = await sentMessages(page);
                const latest = [...all]
                    .reverse()
                    .find(
                        (entry) =>
                            entry.message['type'] === 'STREAM_METRICS' &&
                            entry.message['requestId'] === 'hybrid-stats'
                    );
                const metrics = latest?.message['metrics'];

                if (typeof metrics !== 'object' || metrics === null) {
                    return false;
                }

                const videoDecoded: unknown = Reflect.get(
                    metrics,
                    'framesDecoded'
                );
                const audioFrames: unknown = Reflect.get(
                    metrics,
                    'audioFramesDecoded'
                );
                const audioCodec: unknown = Reflect.get(metrics, 'audioCodec');
                const audioRender: unknown = Reflect.get(
                    metrics,
                    'audioRender'
                );

                return (
                    latest?.message['mode'] === 'webrtc-media' &&
                    latest.message['state'] === 'connected' &&
                    typeof videoDecoded === 'number' &&
                    videoDecoded > 0 &&
                    typeof audioFrames === 'number' &&
                    audioFrames > 0 &&
                    audioCodec === 'opus' &&
                    audioRender === 'mstg'
                );
            },
            { timeout: 15_000 }
        )
        .toBe(true);

    await expect(page.locator('#streamOverlay')).toContainText('WEBRTC');
    await expect(page.locator('#streamOverlay')).toContainText('OPUS 2.0');
    await expect(page.locator('#streamOverlay')).toContainText('MSTG');

    await page.evaluate((namespace) => {
        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'hybrid-sync',
            type: 'STREAM_SYNC_DELAY',
            videoSyncDelayMs: 60
        });

        const stopFn: unknown = Reflect.get(window, '__stopHybridSender');

        if (typeof stopFn === 'function') {
            Reflect.apply(stopFn, window, []);
        }

        window.__testCast?.deliver(namespace, 'sender-1', {
            requestId: 'hybrid-stop',
            type: 'STREAM_STOP'
        });
    }, DISH_NAMESPACE);

    const finalMessages = await sentMessages(page);

    expect(
        finalMessages.some(
            (entry) =>
                entry.senderId === 'sender-1' &&
                entry.message['type'] === 'STREAM_ACK' &&
                entry.message['requestId'] === 'hybrid-sync'
        )
    ).toBe(true);
    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#streamStage')).toBeHidden();
    guards.assertClean();
});
