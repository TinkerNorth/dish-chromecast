import { expect, test, type Page } from '@playwright/test';
import {
    NLPP_KIND_PING,
    NLPP_KIND_PONG,
    NLPP_MAGIC_0,
    NLPP_MAGIC_1,
    NLPP_MAGIC_2,
    NLPP_MAGIC_3,
    NLPP_PACKET_BYTES,
    NLWC_CODEC_ID,
    NLWC_FLAG,
    NLWC_HEADER_BYTES,
    NLWC_MAGIC_0,
    NLWC_MAGIC_1,
    NLWC_MAGIC_2,
    NLWC_MAGIC_3
} from '../src/domain/nlwc';
import { NORTHERN_LIGHT_NAMESPACE } from '../src/domain/protocol';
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

test('starts CAF on the Northern Light namespace before start, registers listeners first and shows Ready', async ({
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
        customNamespaces: { [NORTHERN_LIGHT_NAMESPACE]: 'json' },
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
        /^Northern Light Cast receiver \d+\.\d+\.\d+/u
    );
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
    }, NORTHERN_LIGHT_NAMESPACE);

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
        namespace: NORTHERN_LIGHT_NAMESPACE,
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
            namespace: NORTHERN_LIGHT_NAMESPACE,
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
    guards.assertClean();
});

test('refuses an unknown message, stops on STOP and unregisters all listeners', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate((namespace) => {
        window.__testCast?.deliver(namespace, 'sender-1', { type: 'PLAY' });
        window.__testCast?.deliver(namespace, 'sender-1', { type: 'STOP' });
    }, NORTHERN_LIGHT_NAMESPACE);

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
        /^Northern Light Cast receiver \d+\.\d+\.\d+/u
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
    }, NORTHERN_LIGHT_NAMESPACE);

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
        { namespace: NORTHERN_LIGHT_NAMESPACE, sdp: offerSdp, sid: sessionId }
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
                }, NORTHERN_LIGHT_NAMESPACE);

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

                return (
                    latest?.message['state'] === 'connected' &&
                    typeof decoded === 'number' &&
                    decoded > 0 &&
                    typeof rtt === 'number'
                );
            },
            { timeout: 15_000 }
        )
        .toBe(true);

    await page.evaluate((namespace) => {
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
    }, NORTHERN_LIGHT_NAMESPACE);

    const finalMessages = await sentMessages(page);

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

test('streams live WebCodecs-over-DataChannel (NLWC + NLPP) in webgl2 mode and tears down on bound sender disconnect', async ({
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
    }, NORTHERN_LIGHT_NAMESPACE);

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
                                constants.nlppPacketBytes ||
                            input.getUint8(0) !== constants.nlppMagic0 ||
                            input.getUint8(1) !== constants.nlppMagic1 ||
                            input.getUint8(2) !== constants.nlppMagic2 ||
                            input.getUint8(3) !== constants.nlppMagic3 ||
                            input.getUint8(4) !== constants.nlppPing
                        ) {
                            return;
                        }

                        const pong = new Uint8Array(constants.nlppPacketBytes);
                        const out = new DataView(pong.buffer);

                        out.setUint8(0, constants.nlppMagic0);
                        out.setUint8(1, constants.nlppMagic1);
                        out.setUint8(2, constants.nlppMagic2);
                        out.setUint8(3, constants.nlppMagic3);
                        out.setUint8(4, constants.nlppPong);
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
                        constants.nlwcHeaderBytes + payload.byteLength
                    );
                    const view = new DataView(packet.buffer);

                    view.setUint8(0, constants.nlwcMagic0);
                    view.setUint8(1, constants.nlwcMagic1);
                    view.setUint8(2, constants.nlwcMagic2);
                    view.setUint8(3, constants.nlwcMagic3);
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
                    packet.set(payload, constants.nlwcHeaderBytes);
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
                flagKey: NLWC_FLAG.KEY,
                nlppMagic0: NLPP_MAGIC_0,
                nlppMagic1: NLPP_MAGIC_1,
                nlppMagic2: NLPP_MAGIC_2,
                nlppMagic3: NLPP_MAGIC_3,
                nlppPacketBytes: NLPP_PACKET_BYTES,
                nlppPing: NLPP_KIND_PING,
                nlppPong: NLPP_KIND_PONG,
                nlwcHeaderBytes: NLWC_HEADER_BYTES,
                nlwcMagic0: NLWC_MAGIC_0,
                nlwcMagic1: NLWC_MAGIC_1,
                nlwcMagic2: NLWC_MAGIC_2,
                nlwcMagic3: NLWC_MAGIC_3,
                vp9CodecId: NLWC_CODEC_ID.VP9
            },
            namespace: NORTHERN_LIGHT_NAMESPACE,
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
                        requestId: 'wc-stats',
                        type: 'STREAM_STATS'
                    });
                }, NORTHERN_LIGHT_NAMESPACE);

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
    }, NORTHERN_LIGHT_NAMESPACE);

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
