/**
 * The flow of the PC's sender, played by the browser's own WebRTC in the same
 * page: that sender does not exist yet. Until it does, these tests show that
 * the receiver keeps its side of the protocol, not that the two work together.
 */
import { expect, test, type Page } from '@playwright/test';
import { PROTOCOL_VERSION } from '../src/domain/protocol';
import { STREAM_STALL_FAIL_AFTER_MS } from '../src/domain/receiverState';
import { SENDER_GRACE_MS } from '../src/domain/senderPresence';
import { STREAM_STALL_AFTER_MS } from '../src/domain/streamLiveness';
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
    countAnsweredPings,
    readCandidate,
    showPicture,
    stopSender
} from './support/loopbackSender';
import { declineDataChannel } from './support/sdpAnswer';
import type { PageGuards } from './support/server';

const OWNER = 'pc-sender';
const OTHER = 'other-sender';

/** End-to-end figures: they need the sender's clock, which pongs carry. */
const NULL_WITHOUT_PINGS = [
    'audioArrivalE2eP50Ms',
    'e2eMinMs',
    'e2eP50Ms',
    'e2eP95Ms',
    'presE2eP50Ms'
];

/** rttMs is among them: without pongs it is the round trip ICE measured. */
const PRESENT_WITHOUT_PINGS = [
    'audioConcealedSamples',
    'audioJbDelayMs',
    'audioPacketsLost',
    'decodeMs',
    'fps',
    'framesDropped',
    'framesReceived',
    'jbDelayMs',
    'playbackDropped',
    'playbackTotal',
    'processingDelayMs',
    'rafFps',
    'rttMs',
    'rvfcFps',
    'rxInternalMs'
];

test.use({
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] }
});

useReceiverServer();

/**
 * Ask for metrics as the owner until they show decoded pictures, received
 * sound and every rate that needs two readings.
 * @param page - Playwright page.
 * @returns The metrics.
 */
async function streamingMetrics(
    page: Page
): Promise<Readonly<Record<string, unknown>>> {
    let attempt = 0;
    let latest: Readonly<Record<string, unknown>> = {};

    await expect
        .poll(
            async () => {
                attempt += 1;

                const requestId = `stats-${attempt}`;

                await deliver(page, OWNER, { requestId, type: 'STREAM_STATS' });

                const { message } = await replyTo(page, requestId);
                const metrics = message['metrics'];

                if (typeof metrics !== 'object' || metrics === null) {
                    return false;
                }

                latest = Object.fromEntries(Object.entries(metrics));

                return (
                    Number(latest['framesDecoded']) > 0 &&
                    Number(latest['audioPacketsReceived']) > 0 &&
                    Number(latest['fps']) > 0 &&
                    PRESENT_WITHOUT_PINGS.every(
                        (field) => typeof latest[field] === 'number'
                    )
                );
            },
            { timeout: 15_000 }
        )
        .toBe(true);

    return latest;
}

/**
 * Open the receiver, connect the senders and play the PC sender's start: a
 * webrtc-media stream with sound, answered by a sender without SCTP. It has
 * no data channel, so its answer rejects the application section, and its
 * picture and sound are sendonly.
 * @param page - Playwright page.
 * @param senders - Ids of the connected senders.
 * @param options - Fields to add to STREAM_START.
 * @returns Page guards, session id and the video codec of the answer.
 */
async function startPcStream(
    page: Page,
    senders: readonly string[],
    options: Readonly<Record<string, unknown>> = {}
): Promise<{
    readonly guards: PageGuards;
    readonly sessionId: unknown;
    readonly videoCodec: string;
}> {
    const guards = await openReceiver(page);

    await page.evaluate(
        (ids) => {
            window.__testCast?.setSenders(ids);
            window.__testCast?.emit('ready', {});
        },
        [...senders]
    );
    await deliver(page, OWNER, {
        audio: true,
        hintMs: 0,
        mode: 'webrtc-media',
        overlay: 'off',
        requestId: 'start',
        type: 'STREAM_START',
        videoSyncDelayMs: 0,
        ...options
    });

    const { message: offer } = await replyTo(page, 'start');

    expect(offer['type']).toBe('STREAM_OFFER');

    const sessionId = offer['sessionId'];
    const { sdp, videoCodec } = await answerOffer(page, String(offer['sdp']));
    const answer = declineDataChannel(sdp);

    expect(answer).toContain('\r\na=group:BUNDLE 0 1\r\n');
    expect(answer).toContain('\r\nm=application 0 ');
    expect(answer.match(/^a=sendonly$/gmu)).toHaveLength(2);

    await deliver(page, OWNER, {
        requestId: 'answer',
        sdp: answer,
        sessionId,
        type: 'STREAM_ANSWER'
    });
    expect((await replyTo(page, 'answer')).message).toEqual({
        requestId: 'answer',
        sessionId,
        type: 'STREAM_ACK'
    });

    for (const { message } of await sentMessages(page)) {
        const candidate = readCandidate(message);

        if (candidate !== null) {
            await addSenderCandidate(page, candidate);
        }
    }

    await expect(page.locator('#screen')).toBeHidden({ timeout: 10_000 });
    await deliver(page, OWNER, { requestId: 'live', type: 'PING' });
    expect((await replyTo(page, 'live')).message).toMatchObject({
        phase: 'streaming',
        stream: { mode: 'webrtc-media', sessionId, stage: 'live' },
        streamFailure: null
    });

    return { guards, sessionId, videoCodec };
}

/**
 * Report the owner gone, as CAF does: with `requested_by_sender` when it
 * asked, with `error` or `unknown` when it vanished.
 * @param page - Playwright page.
 * @param reason - CAF disconnect reason.
 * @param remaining - Ids of the senders that stay.
 */
async function disconnectOwner(
    page: Page,
    reason: 'error' | 'requested_by_sender' | 'unknown',
    remaining: readonly string[] = []
): Promise<void> {
    await page.evaluate(
        ({ ids, senderId, why }) => {
            window.__testCast?.setSenders(ids);
            window.__testCast?.emit('senderdisconnected', {
                reason: why,
                senderId
            });
        },
        { ids: [...remaining], senderId: OWNER, why: reason }
    );
}

/**
 * Read the newest STATUS the receiver sent to everyone.
 * @param page - Playwright page.
 * @returns The message.
 */
async function lastBroadcast(page: Page): Promise<unknown> {
    return page.evaluate(
        () => window.__testCast?.broadcasts().slice(-1)[0]?.message
    );
}

test('plays the PC sender flow without a data channel: version and display, picture and sound, refusals for a second sender, and STOP by the owner', async ({
    page
}) => {
    const { guards, videoCodec } = await startPcStream(page, [OWNER, OTHER]);

    await deliver(page, OWNER, { requestId: 'ping', type: 'PING' });

    const display = await page.evaluate(() => ({
        height: Math.round(window.screen.height * window.devicePixelRatio),
        width: Math.round(window.screen.width * window.devicePixelRatio)
    }));

    expect(display.width).toBeGreaterThan(0);
    expect((await replyTo(page, 'ping')).message).toMatchObject({
        display,
        phase: 'streaming',
        protocol: PROTOCOL_VERSION,
        type: 'STATUS'
    });

    const metrics = await streamingMetrics(page);

    expect(videoCodec).toBe('H264');
    expect(metrics['codec']).toBe('video/H264');
    expect(metrics['frameWidth']).toBe(640);
    expect(metrics['frameHeight']).toBe(360);
    expect(await countAnsweredPings(page)).toBe(0);

    for (const field of NULL_WITHOUT_PINGS) {
        expect(metrics[field], field).toBeNull();
    }

    await expect(page.locator('#streamOverlay')).toBeHidden();

    for (const type of ['STOP', 'STREAM_STATS', 'PROBE']) {
        const requestId = `other-${type}`;

        await deliver(page, OTHER, { requestId, type });
        expect(await replyTo(page, requestId)).toMatchObject({
            message: { code: 'not-owner', requestId, type: 'ERROR' },
            senderId: OTHER
        });
    }

    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);
    await deliver(page, OWNER, { requestId: 'still-live', type: 'PING' });
    expect((await replyTo(page, 'still-live')).message).toMatchObject({
        phase: 'streaming',
        stream: { stage: 'live' }
    });

    await deliver(page, OWNER, { type: 'STOP' });
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
    expect(
        await page.evaluate(() => window.__testCast?.listenerCounts())
    ).toEqual({ custom: 0, system: 0 });
    await expect(page.locator('#streamStage')).toBeHidden();
    await stopSender(page);
    guards.assertClean();
});

test('says so on the TV when the PC vanishes: stalled, ended with a reason, and closed 30 seconds after its Cast link is gone', async ({
    page
}) => {
    test.setTimeout(SENDER_GRACE_MS + 60_000);

    const { guards, sessionId } = await startPcStream(page, [OWNER]);
    const status = page.locator('#status');
    const vanishedAt = Date.now();

    await stopSender(page);

    // Without pongs only the peer connection can tell. Chrome calls it
    // disconnected after about 5 seconds without an answer.
    await expect(status).toHaveText('Connection lost', { timeout: 10_000 });
    await expect(page.locator('#screen')).toBeVisible();
    expect(Date.now() - vanishedAt).toBeGreaterThan(3000);
    expect(await lastBroadcast(page)).toMatchObject({
        phase: 'streaming',
        stream: { sessionId, stage: 'stalled' },
        streamFailure: null
    });

    // Chrome gives up about 10 seconds later, before the receiver's own
    // 15 second bound on a stall.
    await expect
        .poll(async () => lastBroadcast(page), {
            timeout: STREAM_STALL_FAIL_AFTER_MS
        })
        .toMatchObject({ phase: 'ready' });
    expect(await lastBroadcast(page)).toMatchObject({
        phase: 'ready',
        stream: null,
        streamFailure: { reason: 'connection-failed', sessionId }
    });
    await expect(page.locator('#streamStage')).toBeHidden();

    // The reason stays on the TV until the receiver closes itself.
    await disconnectOwner(page, 'unknown');

    const lostAt = Date.now();

    await expect(status).toHaveText('Connection lost');
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);
    await expect
        .poll(async () => page.evaluate(() => window.__testCast?.stops()), {
            timeout: SENDER_GRACE_MS + 5000
        })
        .toBe(1);
    expect(Date.now() - lostAt).toBeGreaterThan(SENDER_GRACE_MS - 1000);
    guards.assertClean();
});

test('ends the stream at once with a reason, and says so on the TV, when the Cast link of the vanished PC is the first to go', async ({
    page
}) => {
    const { guards, sessionId } = await startPcStream(page, [OWNER]);

    await stopSender(page);
    await disconnectOwner(page, 'error');
    await expect(page.locator('#status')).toHaveText('Connection lost');
    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#streamStage')).toBeHidden();
    expect(await lastBroadcast(page)).toMatchObject({
        phase: 'ready',
        stream: null,
        streamFailure: { reason: 'connection-failed', sessionId }
    });
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);
    guards.assertClean();
});

test('says it could not show the screen when the PC stops because it failed, and closes after the same 30 seconds', async ({
    page
}) => {
    await page.clock.install();

    const { guards, sessionId } = await startPcStream(page, [OWNER]);
    const status = page.locator('#status');

    await deliver(page, OWNER, { reason: 'failed', type: 'STOP' });
    await expect(status).toHaveText("Couldn't show the screen");
    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#streamStage')).toBeHidden();
    expect(await lastBroadcast(page)).toMatchObject({
        phase: 'ready',
        stream: null,
        streamFailure: { reason: 'sender-failed', sessionId }
    });

    await stopSender(page);
    await disconnectOwner(page, 'requested_by_sender');
    await page.clock.fastForward(SENDER_GRACE_MS - 5000);
    await expect(status).toHaveText("Couldn't show the screen");
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);
    await page.clock.fastForward(5000);
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(1);
    guards.assertClean();
});

test('ends the stream quietly when the PC disconnects on purpose while another sender stays', async ({
    page
}) => {
    const { guards } = await startPcStream(page, [OWNER, OTHER]);

    await stopSender(page);
    await disconnectOwner(page, 'requested_by_sender', [OTHER]);
    await expect(page.locator('#screen')).toBeVisible();
    await expect(page.locator('#streamStage')).toBeHidden();
    await expect(page.locator('#status')).toBeEmpty();
    expect(await lastBroadcast(page)).toMatchObject({
        phase: 'ready',
        stream: null,
        streamFailure: null
    });
    expect(await page.evaluate(() => window.__testCast?.stops())).toBe(0);
    guards.assertClean();
});

/**
 * Read the stages of a live stream the receiver told everyone about.
 * @param page - Playwright page.
 * @returns Every broadcast stage in order, null where there was no stream.
 */
async function broadcastStages(page: Page): Promise<readonly unknown[]> {
    const broadcasts = await page.evaluate(
        () => window.__testCast?.broadcasts() ?? []
    );

    return broadcasts.map(({ message }): unknown => {
        const stream = message['stream'];

        return typeof stream === 'object' && stream !== null
            ? Reflect.get(stream, 'stage')
            : null;
    });
}

/**
 * Count the frames the receiver's video element has shown.
 * @param page - Playwright page.
 * @returns Total video frames.
 */
async function shownFrames(page: Page): Promise<number> {
    return page
        .locator('#streamStage video')
        .evaluate((video) =>
            video instanceof HTMLVideoElement
                ? video.getVideoPlaybackQuality().totalVideoFrames
                : Number.NaN
        );
}

test('takes promised frames as proof of life: a still picture sent once a second is never called lost, and frames that stop are, until the stall limit ends the stream', async ({
    page
}) => {
    test.setTimeout(60_000);
    await page.clock.install();

    const { guards, sessionId } = await startPcStream(page, [OWNER], {
        frameKeepalive: true
    });

    await showPicture(page, 'still');

    const stillAt = Date.now();
    const framesBefore = await shownFrames(page);

    await expect
        .poll(async () => (await shownFrames(page)) - framesBefore, {
            timeout: 25_000
        })
        .toBeGreaterThanOrEqual(13);
    expect(Date.now() - stillAt).toBeGreaterThanOrEqual(12_000);
    expect(await broadcastStages(page)).toEqual([null, 'starting', 'live']);
    await expect(page.locator('#screen')).toBeHidden();

    await showPicture(page, 'none');

    const silentAt = Date.now();

    await expect(page.locator('#status')).toHaveText('Connection lost', {
        timeout: STREAM_STALL_AFTER_MS + 4000
    });
    expect(Date.now() - silentAt).toBeGreaterThan(STREAM_STALL_AFTER_MS - 1500);
    await expect(page.locator('#screen')).toBeVisible();
    expect(await lastBroadcast(page)).toMatchObject({
        phase: 'streaming',
        stream: { sessionId, stage: 'stalled' }
    });

    await showPicture(page, 'moving');
    await expect(page.locator('#screen')).toBeHidden();
    expect(await lastBroadcast(page)).toMatchObject({
        stream: { sessionId, stage: 'live' }
    });

    await showPicture(page, 'none');
    await expect(page.locator('#status')).toHaveText('Connection lost', {
        timeout: STREAM_STALL_AFTER_MS + 4000
    });
    await page.clock.fastForward(STREAM_STALL_FAIL_AFTER_MS);
    await expect(page.locator('#streamStage')).toBeHidden();
    await expect(page.locator('#status')).toHaveText('Connection lost');
    expect(await lastBroadcast(page)).toMatchObject({
        phase: 'ready',
        stream: null,
        streamFailure: { reason: 'stall-timeout', sessionId }
    });
    expect(await countAnsweredPings(page)).toBe(0);
    await stopSender(page);
    guards.assertClean();
});
