import { describe, expect, test } from 'vitest';
import { DHWC_CODEC_ID, DHWC_FLAG, encodeDhwcChunk } from '../../domain/dhwc';
import type { KeyframeReason } from '../../domain/protocol';
import {
    createFakeDataChannel,
    createFakeStage,
    createFakeStreamEnv,
    type FakeStreamEnv,
    type FakeStreamEnvOptions
} from '../../test/fakeStreamScope';
import { startWebCodecsDcSession } from '../webcodecsDcSession';
import { dcRequest, flush } from './webcodecsDcSession.helpers';

const { DESC, KEY } = DHWC_FLAG;
const LATEST_ID = 0xffffffff;

interface FrameOptions {
    readonly codec?: number;
    readonly flags?: number;
    /** Chunk index and chunk count (default a frame in one chunk). */
    readonly part?: readonly [number, number];
    readonly payload?: readonly number[];
}

interface Rig {
    /** First payload byte of every chunk the decoders were given. */
    readonly decoded: () => readonly (number | undefined)[];
    readonly env: FakeStreamEnv;
    readonly health: string[];
    readonly requests: {
        readonly atMs: number;
        readonly frameId: number | null;
        readonly reason: KeyframeReason;
    }[];
    /** Send a message on the lossy channel. */
    readonly lossy: (frameId: number, options?: FrameOptions) => void;
    /** Send a message on the reliable channel. */
    readonly reliable: (frameId: number, options?: FrameOptions) => void;
    /** Let time pass in steps of the session's sweep. */
    readonly wait: (ms: number) => void;
}

/**
 * Start a session with both video channels and record what it decodes, asks
 * for and reports. A frame's payload is the low byte of its id.
 * @param options - Browser environment options.
 * @returns The rig.
 */
async function startSession(options: FakeStreamEnvOptions = {}): Promise<Rig> {
    const env = createFakeStreamEnv(options);
    const health: string[] = [];
    const requests: Rig['requests'] = [];

    await startWebCodecsDcSession(
        env.scope,
        createFakeStage().port,
        dcRequest({
            onHealth: (value): void => {
                health.push(value);
            },
            onKeyframeRequest: ({ frameId, reason }): void => {
                requests.push({
                    atMs: env.scope.performance.now(),
                    frameId,
                    reason
                });
            },
            unorderedVideo: true
        })
    );

    const sendOn =
        (label: string) =>
        (
            frameId: number,
            { codec, flags, part = [0, 1], payload }: FrameOptions = {}
        ): void => {
            env.pcs[0]?.channels
                .find((channel) => channel.label === label)
                ?.emitMessage(
                    encodeDhwcChunk(
                        {
                            chunkCount: part[1],
                            chunkIdx: part[0],
                            codec: codec ?? DHWC_CODEC_ID.VP9,
                            flags: flags ?? 0,
                            frameId,
                            hostDrawMs: env.scope.performance.now()
                        },
                        Uint8Array.from(payload ?? [frameId % 256])
                    )
                );
        };

    return {
        decoded: () =>
            env.encodedVideoChunks.map(
                (chunk) => new Uint8Array(chunk.data)[0]
            ),
        env,
        health,
        lossy: sendOn('video-u'),
        reliable: sendOn('video'),
        requests,
        wait: (ms): void => {
            for (let passed = 0; passed < ms; passed += 10) {
                env.advanceTime(10);
                env.fireIntervals();
            }
        }
    };
}

/**
 * Start a session whose decoder is configured and has taken keyframe 1.
 * @returns The rig.
 */
async function startDecoding(): Promise<Rig> {
    const rig = await startSession();

    rig.reliable(1, { flags: KEY });
    await flush();
    expect(rig.decoded()).toEqual([1]);

    return rig;
}

describe('webcodecs-dc: a broken chain', () => {
    test('a frame that was given up is followed by no delta until a keyframe', async () => {
        const rig = await startDecoding();

        rig.lossy(2, { part: [0, 2] });
        rig.wait(90);
        rig.lossy(3);
        rig.lossy(4);
        expect(rig.decoded()).toEqual([1]);
        expect(rig.requests[0]).toMatchObject({
            frameId: 2,
            reason: 'reassembly-timeout'
        });

        rig.reliable(5, { flags: KEY });
        rig.lossy(6);
        expect(rig.decoded()).toEqual([1, 5, 6]);
    });

    test.each([
        ['', 1],
        [' across the wrap', LATEST_ID]
    ])(
        'a frame of which no chunk arrives breaks it too%s',
        async (_name, first) => {
            const rig = await startSession();
            const id = (offset: number): number => (first + offset) >>> 0;

            rig.reliable(first, { flags: KEY });
            await flush();
            rig.lossy(id(2));
            rig.lossy(id(3));
            expect(rig.decoded()).toEqual([first % 256]);
            expect(rig.requests).toEqual([
                { atMs: 1000, frameId: id(2), reason: 'missing-keyframe' }
            ]);
            rig.reliable(id(4), { flags: KEY });
            rig.lossy(id(5));
            expect(rig.decoded()).toEqual([first % 256, id(4), id(5)]);
        }
    );

    test('a keyframe that comes after its first delta is shown, and the deltas after it wait for one more', async () => {
        const rig = await startDecoding();

        rig.lossy(3);
        rig.reliable(2, { flags: KEY });
        rig.lossy(4);
        rig.lossy(5);
        expect(rig.decoded()).toEqual([1, 2]);

        rig.wait(260);
        expect(rig.requests).toMatchObject([
            { frameId: 3, reason: 'missing-keyframe' },
            { frameId: 5, reason: 'missing-keyframe' }
        ]);
        rig.reliable(6, { flags: KEY });
        rig.lossy(7);
        rig.wait(1000);
        expect(rig.decoded()).toEqual([1, 2, 6, 7]);
        expect(rig.requests).toHaveLength(2);
    });

    test('a whole delta that comes after the next one is not decoded, nor is what follows it', async () => {
        const rig = await startDecoding();

        for (const frameId of [3, 2, 4]) {
            rig.lossy(frameId);
        }

        expect(rig.decoded()).toEqual([1]);
        rig.reliable(5, { flags: KEY });
        rig.lossy(6);
        expect(rig.decoded()).toEqual([1, 5, 6]);
    });

    test('a delta that overtakes one still arriving waits for it', async () => {
        const rig = await startDecoding();

        rig.lossy(2, { part: [0, 2] });
        rig.lossy(4);
        rig.lossy(3);
        rig.wait(20);
        expect(rig.decoded()).toEqual([1]);

        rig.lossy(2, { part: [1, 2] });
        expect(rig.decoded()).toEqual([1, 2, 3, 4]);
        rig.wait(500);
        expect(rig.requests).toEqual([]);
    });

    test('deltas that overtake a slow keyframe are decoded after it', async () => {
        const rig = await startDecoding();

        rig.reliable(2, { flags: KEY, part: [0, 2] });
        rig.lossy(3);
        rig.lossy(4);
        rig.wait(300);
        rig.reliable(2, { flags: KEY, part: [1, 2] });
        expect(rig.decoded()).toEqual([1, 2, 3, 4]);
        expect(rig.requests).toEqual([]);
    });

    test('a keyframe slower than a whole second of deltas is still decoded', async () => {
        const rig = await startDecoding();

        rig.reliable(2, { flags: KEY, part: [0, 2] });

        for (let frameId = 3; frameId < 63; frameId += 1) {
            rig.lossy(frameId);
        }

        rig.reliable(2, { flags: KEY, part: [1, 2] });
        expect(rig.decoded()).toEqual([1, 2]);
        rig.reliable(63, { flags: KEY });
        rig.lossy(64);
        expect(rig.decoded()).toEqual([1, 2, 63, 64]);
    });

    test('deltas that were held back do not count as a decoder that lags, until it does', async () => {
        const rig = await startDecoding();
        const [decoder] = rig.env.decoders;

        rig.reliable(2, { flags: KEY, part: [0, 2] });
        rig.lossy(3);
        rig.lossy(4);
        decoder?.setDecodeQueueSize(4);
        rig.reliable(2, { flags: KEY, part: [1, 2] });
        rig.lossy(5);
        expect(rig.decoded()).toEqual([1, 2, 3, 4, 5]);

        decoder?.setDecodeQueueSize(6);
        rig.lossy(6);
        expect(rig.decoded()).toEqual([1, 2, 3, 4, 5]);
        expect(rig.requests).toHaveLength(1);

        decoder?.setDecodeQueueSize(2);
        rig.reliable(7, { flags: KEY });
        rig.lossy(8);
        decoder?.setDecodeQueueSize(3);
        rig.lossy(9);
        expect(rig.decoded()).toEqual([1, 2, 3, 4, 5, 7, 8]);
    });

    test('a delta lost while an older keyframe arrives breaks the chain after that keyframe', async () => {
        const rig = await startDecoding();

        rig.reliable(2, { flags: KEY, part: [0, 2] });
        rig.lossy(3, { part: [0, 2] });
        rig.wait(90);
        rig.reliable(2, { flags: KEY, part: [1, 2] });
        rig.lossy(4);
        expect(rig.decoded()).toEqual([1, 2]);

        rig.wait(250);
        expect(rig.requests.length).toBeGreaterThan(0);
        rig.reliable(5, { flags: KEY });
        rig.lossy(6);
        expect(rig.decoded()).toEqual([1, 2, 5, 6]);
    });

    test('the request names the latest frame that is missing, also when an older one comes late', async () => {
        const rig = await startDecoding();

        rig.lossy(5, { part: [0, 2] });
        rig.wait(80);
        rig.lossy(6);
        rig.lossy(3);
        rig.wait(260);
        expect(rig.requests.map(({ frameId }) => frameId)).toEqual([5, 6]);
    });

    test('a delta the decoder refuses breaks the chain', async () => {
        const rig = await startDecoding();

        rig.env.decoders[0]?.setDecodeThrows(true);
        rig.lossy(2);
        rig.env.decoders[0]?.setDecodeThrows(false);
        rig.lossy(3);
        expect(rig.decoded()).not.toContain(3);
        expect(rig.requests[0]).toMatchObject({
            frameId: 2,
            reason: 'decoder-error'
        });
    });

    test('a late chunk of a frame older than the last keyframe breaks nothing', async () => {
        const rig = await startDecoding();

        rig.reliable(5, { flags: KEY });
        rig.lossy(3, { part: [0, 2] });
        rig.lossy(6);
        rig.wait(200);
        rig.lossy(7);
        expect(rig.decoded()).toEqual([1, 5, 6, 7]);
        expect(rig.requests).toEqual([]);
    });
});

describe('webcodecs-dc: the reliable channel', () => {
    test('nothing is given up for its age where everything is delivered in order', async () => {
        const rig = await startDecoding();

        rig.reliable(2, { part: [0, 2] });
        rig.wait(5000);
        rig.reliable(2, { part: [1, 2] });
        rig.reliable(3);
        expect(rig.decoded()).toEqual([1, 2, 3]);
        expect(rig.requests).toEqual([]);
    });

    test.each([
        ['has no order', { ordered: false }],
        ['resends a few times only', { maxRetransmits: 2 }],
        ['resends for a while only', { maxPacketLifeTime: 100 }]
    ])(
        "a sender's own video channel that %s may lose a frame, so its frames age",
        async (_name, init) => {
            const rig = await startDecoding();
            const channel = createFakeDataChannel('video', 'open', init);

            rig.env.pcs[0]?.emitDataChannel(channel);
            channel.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 2,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.VP9,
                        flags: 0,
                        frameId: 2,
                        hostDrawMs: 0
                    },
                    Uint8Array.of(2)
                )
            );
            rig.wait(90);
            expect(rig.requests).toHaveLength(1);
        }
    );
});

describe('webcodecs-dc: while the decoder is configured', () => {
    /**
     * Start a session whose first configuration waits for an answer.
     * @returns The rig and what answers each question about support.
     */
    async function startConfiguring(): Promise<{
        readonly answers: ((supported: boolean) => void)[];
        readonly rig: Rig;
    }> {
        const answers: ((supported: boolean) => void)[] = [];
        const rig = await startSession({
            isConfigSupported: async () =>
                new Promise((resolve) => {
                    answers.push((supported) => {
                        resolve({ supported });
                    });
                })
        });

        rig.reliable(1, { flags: KEY });

        return { answers, rig };
    }

    test('a frame that finds the queue full breaks the chain; what was queued is shown', async () => {
        const { answers, rig } = await startConfiguring();

        rig.lossy(2);
        rig.lossy(3);
        expect(rig.requests).toEqual([]);
        rig.lossy(4);
        expect(rig.requests).toEqual([
            { atMs: 1000, frameId: 4, reason: 'decoder-backlog' }
        ]);
        answers[0]?.(true);
        await flush();
        rig.lossy(5);
        expect(rig.decoded()).toEqual([1, 2, 3]);
        rig.reliable(6, { flags: KEY });
        rig.lossy(7);
        expect(rig.decoded()).toEqual([1, 2, 3, 6, 7]);
    });

    test('a keyframe is never the frame that finds it full', async () => {
        const { answers, rig } = await startConfiguring();

        for (const frameId of [2, 3, 4, 5]) {
            rig.lossy(frameId);
        }

        rig.reliable(6, { flags: KEY });
        rig.lossy(7);
        answers[0]?.(true);
        await flush();
        rig.lossy(8);
        expect(rig.decoded()).toEqual([6, 7, 8]);
    });

    test('a keyframe of another codec starts the configuration again', async () => {
        const { answers, rig } = await startConfiguring();

        rig.lossy(2, { codec: DHWC_CODEC_ID.HEVC_ANNEXB });
        expect(rig.requests).toHaveLength(1);
        rig.reliable(3, { codec: DHWC_CODEC_ID.HEVC_ANNEXB, flags: KEY });
        answers[0]?.(true);
        answers[1]?.(true);
        await flush();
        expect(
            rig.env.decoders[0]?.configs.map(({ codec }) => codec.slice(0, 4))
        ).toEqual(['hvc1']);
        expect(rig.decoded()).toEqual([3]);
    });

    test('the description it is configured with, sent again, does not cost the keyframe', async () => {
        const answers: (() => void)[] = [];
        const rig = await startSession({
            isConfigSupported: async () =>
                new Promise((resolve) => {
                    answers.push(() => {
                        resolve({ supported: true });
                    });
                })
        });
        const codec = DHWC_CODEC_ID.H264_AVCC;
        const payload = [1, 0x64, 0, 0x2a];

        rig.reliable(1, { codec, flags: DESC, payload });
        rig.reliable(1, { codec, flags: KEY });
        rig.reliable(2, { codec, flags: DESC, payload });
        rig.reliable(2, { codec });
        answers[0]?.();
        await flush();
        expect(rig.decoded()).toEqual([1, 2]);
        expect(rig.requests).toEqual([]);
    });

    test('a decoder that refuses the keyframe is given none of what follows it', async () => {
        const { answers, rig } = await startConfiguring();

        rig.lossy(2);
        rig.env.decoders[0]?.setDecodeThrows(true);
        answers[0]?.(true);
        await flush();
        rig.env.decoders[0]?.setDecodeThrows(false);
        rig.lossy(3);
        expect(rig.decoded()).toEqual([1]);
        expect(rig.requests).toEqual([
            { atMs: 1000, frameId: 1, reason: 'decoder-error' }
        ]);
    });

    test('a keyframe that could not be configured is asked for again', async () => {
        const rig = await startSession({
            isConfigSupported: async () =>
                Promise.reject(new Error('codec process gone'))
        });

        rig.reliable(1, { flags: KEY });
        await flush();
        expect(rig.requests).toEqual([
            { atMs: 1000, frameId: 1, reason: 'missing-keyframe' }
        ]);
        expect(rig.health).toEqual([]);
    });
});

describe('webcodecs-dc: a keyframe is owed while the chain is broken', () => {
    test('a request held back by the limit is sent when the limit allows', async () => {
        const rig = await startDecoding();

        rig.lossy(2, { part: [0, 2] });
        rig.wait(80);
        rig.reliable(3, { flags: KEY });
        expect(rig.requests).toHaveLength(1);

        const [first] = rig.requests;

        rig.lossy(4, { part: [0, 2] });
        rig.wait(90);
        expect(rig.requests).toHaveLength(1);
        rig.wait(200);
        expect(rig.requests).toHaveLength(2);
        expect(rig.requests[1]).toMatchObject({
            frameId: 4,
            reason: 'reassembly-timeout'
        });
        expect(
            Number(rig.requests[1]?.atMs) - Number(first?.atMs)
        ).toBeGreaterThanOrEqual(250);
    });

    test('it is asked for again until it comes, never faster than the limit, and not after', async () => {
        const rig = await startDecoding();

        rig.lossy(2, { part: [0, 2] });
        rig.wait(80);
        rig.wait(1000);
        expect(rig.requests).toHaveLength(5);
        rig.reliable(3, { flags: KEY });
        rig.wait(2000);
        expect(rig.requests).toHaveLength(5);
    });

    test('nothing is owed before the first frame, nor for a new description', async () => {
        const rig = await startSession();
        const codec = DHWC_CODEC_ID.H264_AVCC;

        rig.wait(1000);
        rig.reliable(1, { codec, flags: DESC, payload: [1, 0x64, 0, 0x2a] });
        rig.reliable(1, { codec, flags: KEY });
        await flush();
        rig.reliable(2, { codec, flags: DESC, payload: [1, 0x64, 0, 0x34] });
        rig.wait(1000);
        rig.reliable(2, { codec, flags: KEY });
        await flush();
        expect(rig.decoded()).toEqual([1, 2]);
        expect(rig.requests).toEqual([]);
    });
});

describe('webcodecs-dc: frame ids wrap', () => {
    test('decodes on across the wrap and still knows what is late', async () => {
        const rig = await startSession();

        rig.reliable(LATEST_ID - 1, { flags: KEY });
        await flush();
        rig.lossy(LATEST_ID);
        rig.lossy(0);
        rig.lossy(1);
        rig.lossy(LATEST_ID);
        expect(rig.decoded()).toEqual([254, 255, 0, 1]);
    });

    test('a frame given up on one side of the wrap breaks the chain on the other', async () => {
        const rig = await startSession();

        rig.reliable(LATEST_ID - 1, { flags: KEY });
        await flush();
        rig.lossy(LATEST_ID, { part: [0, 2] });
        rig.lossy(0);
        expect(rig.decoded()).toEqual([254]);
        rig.wait(90);
        rig.lossy(1);
        expect(rig.decoded()).toEqual([254]);
        rig.reliable(2, { flags: KEY });
        rig.lossy(3);
        expect(rig.decoded()).toEqual([254, 2, 3]);
    });
});

describe('webcodecs-dc: a codec that cannot be played', () => {
    test.each([
        ['a keyframe', KEY],
        ['a description', DESC],
        ['a delta', 0]
    ])(
        'ends the stream at the first frame when it is %s',
        async (_name, flags) => {
            const rig = await startSession();

            rig.reliable(1, { codec: 99, flags });
            rig.reliable(2, { codec: 99, flags });
            rig.wait(1000);
            expect(rig.health).toEqual(['unsupported']);
            expect(rig.requests).toEqual([]);
        }
    );

    test('ends it when the device plays no form of a codec that is known', async () => {
        const rig = await startSession({
            isConfigSupported: async () => Promise.resolve({ supported: false })
        });

        rig.reliable(1, { flags: KEY });
        await flush();
        expect(rig.health).toEqual(['unsupported']);
    });
});
