import { expect, test, type Page } from '@playwright/test';
import { DISH_NAMESPACE, PROTOCOL_VERSION } from '../src/domain/protocol';
import {
    openReceiver,
    sentMessages,
    useReceiverServer,
    type SentMessage
} from './receiver.helpers';
import {
    addSenderCandidate,
    answerOffer,
    readCandidate,
    stopSender
} from './support/loopbackSender';

const OWNER = 'pc-sender';
const OTHER = 'other-sender';

test.use({
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] }
});

useReceiverServer();

/**
 * Deliver one Dish Cast message to the receiver.
 * @param page - Playwright page.
 * @param senderId - Cast sender id.
 * @param message - Message payload.
 */
async function deliver(
    page: Page,
    senderId: string,
    message: Readonly<Record<string, unknown>>
): Promise<void> {
    await page.evaluate(
        ({ data, id, namespace }) => {
            window.__testCast?.deliver(namespace, id, data);
        },
        { data: message, id: senderId, namespace: DISH_NAMESPACE }
    );
}

/**
 * Wait for the receiver's reply to one request.
 * @param page - Playwright page.
 * @param requestId - Correlation id of the request.
 * @returns The reply.
 */
async function replyTo(page: Page, requestId: string): Promise<SentMessage> {
    const find = async (): Promise<SentMessage | undefined> =>
        (await sentMessages(page)).find(
            (entry) => entry.message['requestId'] === requestId
        );

    await expect
        .poll(async () => (await find()) !== undefined, { timeout: 10_000 })
        .toBe(true);

    const reply = await find();

    if (reply === undefined) {
        throw new Error(`No reply to ${requestId}`);
    }

    return reply;
}

/**
 * Ask for metrics as the owner until they show decoded pictures, an answered
 * ping and received sound.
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
                    typeof latest['rttMs'] === 'number'
                );
            },
            { timeout: 15_000 }
        )
        .toBe(true);

    return latest;
}

test('plays the PC sender flow: version and display, picture and sound, refusals for a second sender, and STOP by the owner', async ({
    page
}) => {
    const guards = await openReceiver(page);

    await page.evaluate(
        (ids) => {
            window.__testCast?.setSenders(ids);
            window.__testCast?.emit('ready', {});
        },
        [OWNER, OTHER]
    );

    await deliver(page, OWNER, { requestId: 'ping', type: 'PING' });

    const display = await page.evaluate(() => ({
        height: Math.round(window.screen.height * window.devicePixelRatio),
        width: Math.round(window.screen.width * window.devicePixelRatio)
    }));

    expect(display.width).toBeGreaterThan(0);
    expect((await replyTo(page, 'ping')).message).toMatchObject({
        display,
        phase: 'ready',
        protocol: PROTOCOL_VERSION,
        type: 'STATUS'
    });

    await deliver(page, OWNER, {
        audio: true,
        hintMs: 0,
        mode: 'webrtc-media',
        overlay: 'off',
        requestId: 'start',
        type: 'STREAM_START',
        videoSyncDelayMs: 0
    });

    const { message: offer } = await replyTo(page, 'start');

    expect(offer['type']).toBe('STREAM_OFFER');

    const sessionId = offer['sessionId'];
    const answer = await answerOffer(page, String(offer['sdp']));

    await deliver(page, OWNER, {
        requestId: 'answer',
        sdp: answer.sdp,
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

    const metrics = await streamingMetrics(page);

    expect(String(metrics['codec'])).toContain(answer.videoCodec);
    expect(metrics['frameWidth']).toBe(640);
    expect(metrics['frameHeight']).toBe(360);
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
