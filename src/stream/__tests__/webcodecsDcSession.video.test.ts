import { describe, expect, test } from 'vitest';
import {
    DHPP_KIND_PING,
    DHPP_KIND_PONG,
    encodeClockPacket
} from '../../domain/dhpp';
import {
    chunkDhwcFrame,
    DHWC_CODEC_ID,
    DHWC_FLAG,
    encodeDhwcChunk
} from '../../domain/dhwc';
import {
    createFakeDataChannel,
    createFakeStage,
    createFakeStreamEnv,
    createFakeVideoFrame,
    createFakeWebGpu
} from '../../test/fakeStreamScope';
import { isVideoDecoderStatic } from '../guards';
import type {
    StreamVideoDecoderConfigLike,
    StreamVideoDecoderLike,
    StreamVideoDecoderStatic,
    StreamVideoFrameLike
} from '../types';
import { startWebCodecsDcSession } from '../webcodecsDcSession';
import { dcRequest, flush } from './webcodecsDcSession.helpers';

/**
 * Top-level VideoDecoder wrapper that injects a transient configure() throw
 * whenever shouldFailConfigure returns true.
 */
class FaultyVideoDecoder implements StreamVideoDecoderLike {
    public static base: StreamVideoDecoderStatic | null = null;
    public static shouldFailConfigure: () => boolean = () => false;

    private readonly inner: StreamVideoDecoderLike;

    public constructor(init: {
        readonly error: (error: unknown) => void;
        readonly output: (frame: StreamVideoFrameLike) => void;
    }) {
        if (FaultyVideoDecoder.base === null) {
            throw new Error('base decoder not configured');
        }

        this.inner = new FaultyVideoDecoder.base(init);
    }

    public static async isConfigSupported(
        config: StreamVideoDecoderConfigLike
    ): Promise<
        Awaited<ReturnType<StreamVideoDecoderStatic['isConfigSupported']>>
    > {
        if (FaultyVideoDecoder.base === null) {
            throw new Error('base decoder not configured');
        }

        return FaultyVideoDecoder.base.isConfigSupported(config);
    }

    public get decodeQueueSize(): number {
        return this.inner.decodeQueueSize;
    }

    public get state(): string {
        return this.inner.state;
    }

    public close(): void {
        this.inner.close();
    }

    public configure(cfg: StreamVideoDecoderConfigLike): void {
        if (FaultyVideoDecoder.shouldFailConfigure()) {
            throw new Error('transient configure failure');
        }

        this.inner.configure(cfg);
    }

    public decode(chunk: unknown): void {
        this.inner.decode(chunk);
    }

    public reset(): void {
        this.inner.reset();
    }
}

/**
 * Bind FaultyVideoDecoder to a fake VideoDecoder base constructor and failure predicate.
 * @param base - Underlying fake VideoDecoder static constructor.
 * @param shouldFailConfigure - Predicate returning true to throw once in configure().
 * @returns Configured StreamVideoDecoderStatic.
 */
function wrapVideoDecoder(
    base: StreamVideoDecoderStatic,
    shouldFailConfigure: () => boolean
): StreamVideoDecoderStatic {
    FaultyVideoDecoder.base = base;
    FaultyVideoDecoder.shouldFailConfigure = shouldFailConfigure;

    return FaultyVideoDecoder;
}

describe('startWebCodecsDcSession', () => {
    test('decodes DHWC chunks, syncs DHPP clock, renders immediate frames, always closes frames and reports metrics', async () => {
        const env = createFakeStreamEnv();
        const stage = createFakeStage();
        let renderingCalls = 0;
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            dcAudio: false,
            frameKeepalive: false,
            hintMs: null,
            mode: 'webcodecs-dc',
            onHealth: () => undefined,
            onIceCandidate: () => undefined,
            onKeyframeRequest: () => undefined,
            onRendering: () => {
                renderingCalls += 1;
            },
            present: 'immediate',
            render: '2d',
            sessionId: 's-dc-1',
            unorderedVideo: false,
            videoSyncDelayMs: 0
        });
        const pc = env.pcs[0];
        const decoder = env.decoders[0];
        const videoDc = pc?.channels.find((ch) => ch.label === 'video');
        const clockDc = pc?.channels.find((ch) => ch.label === 'clock');

        expect(videoDc?.binaryType).toBe('arraybuffer');
        expect(clockDc?.binaryType).toBe('arraybuffer');

        clockDc?.emitOpen();

        for (let tick = 0; tick < 17; tick += 1) {
            env.fireIntervals();
        }

        expect(clockDc?.sent.length).toBeGreaterThanOrEqual(16);

        clockDc?.setSendThrows(true);
        env.fireIntervals();
        clockDc?.setSendThrows(false);
        clockDc?.setReadyState('closed');
        env.fireIntervals();
        clockDc?.setReadyState('open');

        clockDc?.emitMessage('ignored-text');
        clockDc?.emitMessage(
            encodeClockPacket({
                clientT0Ms: 998,
                hostNowMs: 5000,
                kind: DHPP_KIND_PING,
                seq: 1
            })
        );
        clockDc?.emitMessage(
            encodeClockPacket({
                clientT0Ms: 998,
                hostNowMs: 5000,
                kind: DHPP_KIND_PONG,
                seq: 1
            })
        );

        videoDc?.emitMessage('not-binary');
        videoDc?.emitMessage(new Uint8Array([1, 2, 3]));

        const deltaBeforeKey = encodeDhwcChunk(
            {
                chunkCount: 1,
                chunkIdx: 0,
                codec: DHWC_CODEC_ID.H264_AVCC,
                flags: 0,
                frameId: 0,
                hostDrawMs: 5001
            },
            new Uint8Array([1])
        );

        videoDc?.emitMessage(deltaBeforeKey);

        const descMsg = encodeDhwcChunk(
            {
                chunkCount: 1,
                chunkIdx: 0,
                codec: DHWC_CODEC_ID.H264_AVCC,
                flags: DHWC_FLAG.DESC,
                frameId: 0,
                hostDrawMs: 5002
            },
            new Uint8Array([0x01, 0x64, 0x00, 0x2a])
        );

        videoDc?.emitMessage(descMsg);

        const keyChunks = chunkDhwcFrame(
            {
                codec: DHWC_CODEC_ID.H264_AVCC,
                flags: DHWC_FLAG.KEY,
                frameId: 1,
                hostDrawMs: 5003,
                payload: new Uint8Array([10, 11, 12, 13, 14])
            },
            3
        );

        videoDc?.emitMessage(keyChunks[0]);

        for (let idx = 2; idx <= 20; idx += 1) {
            videoDc?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.H264_AVCC,
                        flags: 0,
                        frameId: idx,
                        hostDrawMs: 5003 + idx
                    },
                    new Uint8Array([idx])
                )
            );
        }

        videoDc?.emitMessage(keyChunks[1]);
        await flush();

        expect(decoder?.configs).toHaveLength(1);
        expect(decoder?.decodedChunks.length).toBeGreaterThanOrEqual(1);

        decoder?.setDecodeQueueSize(2);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: 0,
                    frameId: 1,
                    hostDrawMs: 5005
                },
                new Uint8Array([99])
            )
        );
        // Deltas 2 to 20 came with the keyframe, more than the decoder takes.
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.KEY,
                    frameId: 24,
                    hostDrawMs: 5009
                },
                new Uint8Array([24])
            )
        );
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: 0,
                    frameId: 25,
                    hostDrawMs: 5010
                },
                new Uint8Array([25])
            )
        );

        decoder?.setDecodeThrows(true);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: 0,
                    frameId: 26,
                    hostDrawMs: 5011
                },
                new Uint8Array([26])
            )
        );
        decoder?.setDecodeThrows(false);

        const f1 = createFakeVideoFrame(0, 1920, 1080);
        const f2 = createFakeVideoFrame(7000, 1920, 1080);
        const fUntracked = createFakeVideoFrame(999_999, 0, 0);

        env.advanceTime(4);
        decoder?.emitOutput(f1);
        env.advanceTime(16);
        decoder?.emitOutput(f2);
        decoder?.emitOutput(fUntracked);
        env.fireRaf();

        expect(renderingCalls).toBe(1);
        expect(f1.closedCount()).toBe(1);
        expect(f2.closedCount()).toBe(1);
        expect(fUntracked.closedCount()).toBe(1);

        await started.session.applyAnswer('v=0\r\n;answer');
        await started.session.addIceCandidate({
            candidate: null,
            sdpMid: null,
            sdpMLineIndex: null
        });
        pc?.setConnectionState('connected');

        const metrics = await started.session.getMetrics();

        expect(Object.isFrozen(metrics)).toBe(true);
        expect(metrics.mode).toBe('webcodecs-dc');
        expect(metrics.state).toBe('connected');
        expect(metrics.metrics).toMatchObject({
            codec: 'h264_avcc',
            frameHeight: 1080,
            framesDecoded: 3,
            frameWidth: 1920,
            keyframeRequests: 1,
            present: 'immediate',
            qMax: 2,
            render: '2d',
            rttMs: 2,
            unorderedVideo: false,
            videoPlaybackDropped: null,
            videoPlaybackTotal: null
        });

        const beforeBurst = await started.session.getMetrics();
        const decodeP50BeforeBurst =
            beforeBurst.metrics !== null && 'decodeP50Ms' in beforeBurst.metrics
                ? beforeBurst.metrics.decodeP50Ms
                : null;
        const firstBurstChunkIndex = env.encodedVideoChunks.length;

        for (let frameId = 30; frameId <= 160; frameId += 1) {
            videoDc?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.H264_AVCC,
                        flags: frameId === 30 ? DHWC_FLAG.KEY : 0,
                        frameId,
                        hostDrawMs: 5000 + frameId
                    },
                    new Uint8Array([1])
                )
            );
        }

        // Frame 30's timestamp was evicted past capacity 120: emitting it does not record a decode sample.
        const evictedTimestamp =
            env.encodedVideoChunks[firstBurstChunkIndex]?.timestamp ??
            Number.NaN;

        env.advanceTime(500);
        decoder?.emitOutput(createFakeVideoFrame(evictedTimestamp, 1920, 1080));

        const afterEvicted = await started.session.getMetrics();
        const decodeP50AfterEvicted =
            afterEvicted.metrics !== null &&
            'decodeP50Ms' in afterEvicted.metrics
                ? afterEvicted.metrics.decodeP50Ms
                : null;

        expect(decodeP50AfterEvicted).toBe(decodeP50BeforeBurst);

        const remoteVideoDc = createFakeDataChannel('video', 'open');
        const remoteClockDc = createFakeDataChannel('clock', 'open');
        const remoteOtherDc = createFakeDataChannel('other', 'open');

        remoteVideoDc.setCloseThrows(true);
        pc?.emitDataChannel(remoteVideoDc);
        pc?.emitDataChannel(remoteClockDc);
        pc?.emitDataChannel(remoteOtherDc);

        decoder?.setCloseThrows(true);
        started.session.stop();
        started.session.stop();

        const lateFrame = createFakeVideoFrame(777);

        decoder?.emitOutput(lateFrame);
        expect(lateFrame.closedCount()).toBe(1);

        expect(await started.session.getMetrics()).toEqual({
            metrics: null,
            mode: 'webcodecs-dc',
            sessionId: 's-dc-1',
            state: 'closed'
        });
    });

    test('counts a frame whose render throws as dropped without escaping the decoder callback or stopping the raf presenter', async () => {
        const drawn: unknown[] = [];
        let drawThrows = true;
        const stage = createFakeStage({
            canvasContext: (contextId: string): unknown =>
                contextId === '2d'
                    ? {
                          drawImage: (image: unknown): void => {
                              if (drawThrows) {
                                  throw new Error('canvas context lost');
                              }

                              drawn.push(image);
                          }
                      }
                    : null
        });
        const immediateEnv = createFakeStreamEnv();
        const immediate = await startWebCodecsDcSession(
            immediateEnv.scope,
            stage.port,
            dcRequest({ present: 'immediate' })
        );
        const lost = createFakeVideoFrame(0, 640, 360);

        expect(() => {
            immediateEnv.decoders[0]?.emitOutput(lost);
        }).not.toThrow();
        expect(lost.closedCount()).toBe(1);
        expect((await immediate.session.getMetrics()).metrics).toMatchObject({
            framesDecoded: 1,
            framesDropped: 1
        });
        immediate.session.stop();

        const rafEnv = createFakeStreamEnv();
        const raf = await startWebCodecsDcSession(
            rafEnv.scope,
            stage.port,
            dcRequest({ present: 'raf' })
        );
        const first = createFakeVideoFrame(0, 640, 360);
        const second = createFakeVideoFrame(16_667, 640, 360);

        rafEnv.decoders[0]?.emitOutput(first);
        expect(() => {
            rafEnv.fireRaf();
        }).not.toThrow();
        expect(first.closedCount()).toBe(1);

        drawThrows = false;
        rafEnv.decoders[0]?.emitOutput(second);
        rafEnv.fireRaf();
        expect(second.closedCount()).toBe(1);
        expect(drawn).toEqual([second]);
        expect((await raf.session.getMetrics()).metrics).toMatchObject({
            framesDecoded: 2,
            framesDropped: 1
        });
        raf.session.stop();
    });
    test('supports raf latest-frame-wins presentation, pending-frame cleanup, decoder errors and config edge cases', async () => {
        const health: string[] = [];
        let configStep = 0;
        const gpuBundle = createFakeWebGpu();
        const env = createFakeStreamEnv({
            gpu: {
                getPreferredCanvasFormat: () => 'bgra8unorm',
                requestAdapter: async () => Promise.resolve(gpuBundle.adapter)
            },
            isConfigSupported: async (_config) => {
                configStep += 1;

                if (configStep === 1) {
                    return Promise.reject(new Error('hw probe failed'));
                }

                if (configStep === 2) {
                    return Promise.resolve({ supported: false });
                }

                return Promise.resolve({ supported: true });
            }
        });
        const stage = createFakeStage({
            canvasContext: (id) => (id === 'webgpu' ? gpuBundle.context : null)
        });
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            dcAudio: false,
            frameKeepalive: false,
            hintMs: null,
            mode: 'webcodecs-dc',
            onHealth: (value): void => {
                health.push(value);
            },
            onIceCandidate: () => undefined,
            onKeyframeRequest: () => undefined,
            onRendering: () => undefined,
            present: 'raf',
            render: 'webgpu',
            sessionId: 's-raf',
            unorderedVideo: false,
            videoSyncDelayMs: 0
        });
        const pc = env.pcs[0];
        const decoder = env.decoders[0];
        const videoDc = pc?.channels.find((ch) => ch.label === 'video');
        const clockDc = pc?.channels.find((ch) => ch.label === 'clock');

        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.HEVC_AVCC,
                    flags: DHWC_FLAG.KEY,
                    frameId: 2,
                    hostDrawMs: 11
                },
                new Uint8Array([1])
            )
        );
        await flush();

        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: DHWC_FLAG.KEY,
                    frameId: 3,
                    hostDrawMs: 12
                },
                new Uint8Array([1])
            )
        );

        for (let idx = 4; idx <= 8; idx += 1) {
            videoDc?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.VP9,
                        flags: 0,
                        frameId: idx,
                        hostDrawMs: 12 + idx
                    },
                    new Uint8Array([idx])
                )
            );
        }

        await flush();

        // Keyframe 3 and the 5 deltas that waited behind it (within MAX_WAITING_FRAMES=6) are decoded.
        expect(decoder?.decodedChunks).toHaveLength(6);

        const fSuperseded = createFakeVideoFrame(0);
        const fPresented = createFakeVideoFrame(4000);

        decoder?.emitOutput(fSuperseded);
        decoder?.emitOutput(fPresented);
        expect(fSuperseded.closedCount()).toBe(1);
        expect(fPresented.closedCount()).toBe(0);

        env.fireRaf();
        expect(fPresented.closedCount()).toBe(1);

        clockDc?.emitMessage(
            encodeClockPacket({
                clientT0Ms: 998,
                hostNowMs: 10,
                kind: DHPP_KIND_PONG,
                seq: 1
            })
        );

        const fPendingOnStop = createFakeVideoFrame(5000);

        decoder?.emitOutput(fPendingOnStop);

        // Exhaust MAX_DECODER_RECOVERIES (5) so the 6th error marks the session failed.
        for (let errIdx = 0; errIdx <= 5; errIdx += 1) {
            const activeDecoder = env.decoders[env.decoders.length - 1];

            activeDecoder?.emitError(new Error(`hardware fault ${errIdx}`));
        }

        expect(fPendingOnStop.closedCount()).toBe(1);

        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 30,
                    hostDrawMs: 50
                },
                new Uint8Array([1])
            )
        );

        const failedMetrics = await started.session.getMetrics();

        expect(health).toEqual(['decoder-failed']);
        expect(failedMetrics.metrics).toMatchObject({
            codec: null,
            fps: null,
            present: 'raf',
            render: 'webgpu'
        });

        const savedVideoMsg = videoDc?.onmessage;
        const savedClockMsg = clockDc?.onmessage;
        const savedClockOpen = clockDc?.onopen;
        const savedOnDc = pc?.ondatachannel;

        started.session.stop();

        // Late error after stop on an earlier decoder is ignored cleanly.
        decoder?.emitError(new Error('late error after stop'));
        savedVideoMsg?.({ data: new Uint8Array(0) });
        savedClockMsg?.({ data: new Uint8Array(0) });
        savedClockOpen?.();
        savedOnDc?.({ channel: createFakeDataChannel('video') });
    });

    test('probes prefer-hardware across all codec level candidates before falling back to no-preference or prefer-software', async () => {
        const recorded: [string, string | undefined][] = [];
        const env = createFakeStreamEnv({
            isConfigSupported: async (config) => {
                recorded.push([config.codec, config.hardwareAcceleration]);

                const supported =
                    (config.codec === 'avc1.64002a' &&
                        config.hardwareAcceleration === 'prefer-hardware') ||
                    (config.codec === 'avc1.640034' &&
                        config.hardwareAcceleration === 'no-preference');

                return Promise.resolve({ config, supported });
            }
        });
        const stage = createFakeStage();
        const started = await startWebCodecsDcSession(
            env.scope,
            stage.port,
            dcRequest()
        );
        const videoDc = env.pcs[0]?.channels.find((ch) => ch.label === 'video');

        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_ANNEXB,
                    flags: DHWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 100
                },
                new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65])
            )
        );
        await flush();

        expect(recorded).toEqual([
            ['avc1.640034', 'prefer-hardware'],
            ['avc1.64002a', 'prefer-hardware']
        ]);
        expect(env.decoders[0]?.configs[0]).toMatchObject({
            codec: 'avc1.64002a',
            hardwareAcceleration: 'prefer-hardware'
        });
        started.session.stop();

        const fullOrder: [string, string | undefined][] = [];
        const fullEnv = createFakeStreamEnv({
            isConfigSupported: async (config) => {
                fullOrder.push([config.codec, config.hardwareAcceleration]);

                return Promise.resolve({ supported: false });
            }
        });
        const fullSession = await startWebCodecsDcSession(
            fullEnv.scope,
            createFakeStage().port,
            dcRequest()
        );

        fullEnv.pcs[0]?.channels
            .find((ch) => ch.label === 'video')
            ?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.H264_ANNEXB,
                        flags: DHWC_FLAG.KEY,
                        frameId: 1,
                        hostDrawMs: 100
                    },
                    new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65])
                )
            );
        await flush();

        expect(fullOrder).toEqual([
            ['avc1.640034', 'prefer-hardware'],
            ['avc1.64002a', 'prefer-hardware'],
            ['avc1.640034', 'no-preference'],
            ['avc1.64002a', 'no-preference'],
            ['avc1.640034', 'prefer-software'],
            ['avc1.64002a', 'prefer-software']
        ]);
        fullSession.session.stop();
    });

    test('configures PQ/BT.2020 colorSpace for hdr10 streams and detects HDR10 dynamically from decoded VideoFrame colorSpace', async () => {
        const hdrEnv = createFakeStreamEnv();
        const hdrSession = await startWebCodecsDcSession(
            hdrEnv.scope,
            createFakeStage().port,
            dcRequest({ hdr10: true })
        );

        hdrEnv.pcs[0]?.channels
            .find((ch) => ch.label === 'video')
            ?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.HEVC_ANNEXB,
                        flags: DHWC_FLAG.KEY,
                        frameId: 1,
                        hostDrawMs: 100
                    },
                    new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x26])
                )
            );
        await flush();

        expect(hdrEnv.decoders[0]?.configs[0]).toMatchObject({
            codec: 'hvc1.2.4.L153.B0',
            colorSpace: {
                fullRange: false,
                matrix: 'bt2020-ncl',
                primaries: 'bt2020',
                transfer: 'pq'
            },
            optimizeForLatency: true
        });
        expect((await hdrSession.session.getMetrics()).metrics).toMatchObject({
            hdr10: true
        });
        hdrSession.session.stop();

        // Even when hdr10 was not requested on STREAM_START, PQ or BT.2020 VideoFrame colorSpace
        // promotes metrics.hdr10 to true dynamically.
        const dynamicEnv = createFakeStreamEnv();
        const dynamicSession = await startWebCodecsDcSession(
            dynamicEnv.scope,
            createFakeStage().port,
            dcRequest({ hdr10: false })
        );

        dynamicEnv.pcs[0]?.channels
            .find((ch) => ch.label === 'video')
            ?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.VP9,
                        flags: DHWC_FLAG.KEY,
                        frameId: 1,
                        hostDrawMs: 100
                    },
                    new Uint8Array([1])
                )
            );
        await flush();

        expect(
            (await dynamicSession.session.getMetrics()).metrics
        ).toMatchObject({ hdr10: false });

        const bt2020Frame = {
            ...createFakeVideoFrame(0, 3840, 2160),
            colorSpace: { primaries: 'bt2020', transfer: 'bt709' }
        };

        dynamicEnv.decoders[0]?.emitOutput(bt2020Frame);
        expect(
            (await dynamicSession.session.getMetrics()).metrics
        ).toMatchObject({ hdr10: true });

        // Bidirectional HDR10 -> SDR transition: subsequent frames continue checking
        // colorSpace so reverting from PQ/BT.2020 back to BT.709 clears hdr10 cleanly.
        const sdrFrame = {
            ...createFakeVideoFrame(16_667, 3840, 2160),
            colorSpace: { primaries: 'bt709', transfer: 'bt709' }
        };

        dynamicEnv.decoders[0]?.emitOutput(sdrFrame);
        expect(
            (await dynamicSession.session.getMetrics()).metrics
        ).toMatchObject({ hdr10: false });

        // Frames without string colorSpace fields leave the current hdr10 state untouched.
        dynamicEnv.decoders[0]?.emitOutput({
            ...createFakeVideoFrame(25_000, 3840, 2160),
            colorSpace: { primaries: 'bt2020' }
        });
        expect(
            (await dynamicSession.session.getMetrics()).metrics
        ).toMatchObject({ hdr10: true });
        dynamicEnv.decoders[0]?.emitOutput({
            ...createFakeVideoFrame(33_334, 3840, 2160),
            colorSpace: {}
        });
        expect(
            (await dynamicSession.session.getMetrics()).metrics
        ).toMatchObject({ hdr10: true });
        dynamicEnv.decoders[0]?.emitOutput(
            createFakeVideoFrame(50_000, 3840, 2160)
        );
        expect(
            (await dynamicSession.session.getMetrics()).metrics
        ).toMatchObject({ hdr10: true });

        dynamicSession.session.stop();

        // Also cover PQ transfer promotion starting from hdr10 === false.
        const pqEnv = createFakeStreamEnv();
        const pqSession = await startWebCodecsDcSession(
            pqEnv.scope,
            createFakeStage().port,
            dcRequest({ hdr10: false })
        );

        pqEnv.pcs[0]?.channels
            .find((ch) => ch.label === 'video')
            ?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.VP9,
                        flags: DHWC_FLAG.KEY,
                        frameId: 1,
                        hostDrawMs: 100
                    },
                    new Uint8Array([1])
                )
            );
        await flush();

        const pqFrame = {
            ...createFakeVideoFrame(0, 3840, 2160),
            colorSpace: { primaries: 'bt709', transfer: 'pq' }
        };

        pqEnv.decoders[0]?.emitOutput(pqFrame);
        expect((await pqSession.session.getMetrics()).metrics).toMatchObject({
            hdr10: true
        });
        pqSession.session.stop();
    });

    test('runs zero rAF wakeups in immediate mode with zero sync delay and starts/stops rAF dynamically on setSyncDelay', async () => {
        let rafScheduled = 0;
        const env = createFakeStreamEnv();
        const scope = {
            ...env.scope,
            requestAnimationFrame: (onTick: (time: number) => void): number => {
                rafScheduled += 1;

                return env.scope.requestAnimationFrame(onTick);
            }
        };
        const started = await startWebCodecsDcSession(
            scope,
            createFakeStage().port,
            dcRequest({
                present: 'immediate',
                render: '2d',
                videoSyncDelayMs: 0
            })
        );

        expect(rafScheduled).toBe(0);

        started.session.setSyncDelay(40);
        expect(rafScheduled).toBe(1);

        started.session.setSyncDelay(0);
        env.fireRaf();
        expect(rafScheduled).toBe(1);

        started.session.stop();
    });

    test('switches HDR10 <-> SDR via DHWC_FLAG.HDR10 and 8-bit DESC, caches isConfigSupported verdicts and measures bitrateKbps', async () => {
        let probeCalls = 0;
        let failNextConfigure = false;
        const env = createFakeStreamEnv({
            isConfigSupported: async (config) => {
                probeCalls += 1;

                if (
                    config.codec === 'vp09.00.51.08' ||
                    config.codec === 'avc1.4d402a' ||
                    config.codec === 'avc1.4d401f'
                ) {
                    return Promise.resolve({ supported: false });
                }

                return Promise.resolve({ config, supported: true });
            }
        });
        const BaseDecoder = env.scope.VideoDecoder;

        if (!isVideoDecoderStatic(BaseDecoder)) {
            throw new Error('expected fake VideoDecoder');
        }

        const WrappedCtor = wrapVideoDecoder(BaseDecoder, () => {
            if (!failNextConfigure) {
                return false;
            }

            failNextConfigure = false;

            return true;
        });
        const started = await startWebCodecsDcSession(
            { ...env.scope, VideoDecoder: WrappedCtor },
            createFakeStage().port,
            dcRequest({ hdr10: false })
        );
        const video = env.pcs[0]?.channels.find((ch) => ch.label === 'video');
        const send = (
            codec: number,
            flags: number,
            frameId: number,
            payload = new Uint8Array(1000)
        ): void => {
            video?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec,
                        flags,
                        frameId,
                        hostDrawMs: frameId * 16
                    },
                    payload
                )
            );
        };

        // 1. Keyframe with DHWC_FLAG.HDR10 configures with PQ colorSpace (first VP9 candidate
        //    is false, second is true).
        send(DHWC_CODEC_ID.VP9, DHWC_FLAG.KEY | DHWC_FLAG.HDR10, 1);
        await flush();
        expect(probeCalls).toBe(2);
        expect(env.decoders[0]?.configs.slice(-1)[0]?.colorSpace).toEqual({
            fullRange: false,
            matrix: 'bt2020-ncl',
            primaries: 'bt2020',
            transfer: 'pq'
        });

        // 2. Keyframe without DHWC_FLAG.HDR10 reverts HDR10 -> SDR and removes colorSpace.
        send(DHWC_CODEC_ID.VP9, DHWC_FLAG.KEY, 2);
        await flush();
        expect(probeCalls).toBe(4);
        expect(
            env.decoders[0]?.configs.slice(-1)[0]?.colorSpace
        ).toBeUndefined();

        // 3. Switching back to HDR10 hits tryConfigureFromCache (skips cached false, configures
        //    cached true synchronously with ZERO extra isConfigSupported calls).
        const callsBeforeCacheHit = probeCalls;

        send(DHWC_CODEC_ID.VP9, DHWC_FLAG.KEY | DHWC_FLAG.HDR10, 3);
        expect(probeCalls).toBe(callsBeforeCacheHit);
        expect(env.decoders[0]?.configs.slice(-1)[0]?.colorSpace).toBeDefined();

        // 4. Cached configure() throwing evicts the cache key and falls back to async probing.
        failNextConfigure = true;
        send(DHWC_CODEC_ID.VP9, DHWC_FLAG.KEY, 4);
        await flush();
        expect(probeCalls).toBeGreaterThan(callsBeforeCacheHit);

        // 5. H.264 Annex B (needsDescription=0) and H.264 AVCC (needsDescription=1) never alias
        //    in configSupportCache; a second AVCC profile hits the cached AVCC fallback verdict
        //    inside ensureDecoderConfigured.
        send(DHWC_CODEC_ID.H264_ANNEXB, DHWC_FLAG.KEY, 5);
        await flush();

        const callsAfterAnnexb = probeCalls;
        const avccMain = Uint8Array.of(1, 0x4d, 0x40, 0x2a);

        // Undescribed AVCC keyframe before DESC exercises resolveCandidateConfigs === null.
        send(DHWC_CODEC_ID.H264_AVCC, DHWC_FLAG.KEY, 6);
        await flush();
        send(DHWC_CODEC_ID.H264_AVCC, DHWC_FLAG.DESC, 7, avccMain);
        send(DHWC_CODEC_ID.H264_AVCC, DHWC_FLAG.KEY, 7);
        await flush();
        expect(probeCalls).toBe(callsAfterAnnexb + 2);

        const avccMain31 = Uint8Array.of(1, 0x4d, 0x40, 0x1f);

        send(DHWC_CODEC_ID.H264_AVCC, DHWC_FLAG.DESC, 8, avccMain31);
        send(DHWC_CODEC_ID.H264_AVCC, DHWC_FLAG.KEY, 8);
        await flush();
        expect(probeCalls).toBe(callsAfterAnnexb + 3);

        // 6. Bitrate sampling: first poll is null, subsequent poll after time advance reports kbps,
        //    zero-dt poll retains previous kbps.
        const m1 = await started.session.getMetrics();

        expect(m1.metrics).toMatchObject({ bitrateKbps: null });
        send(DHWC_CODEC_ID.H264_AVCC, 0, 9, new Uint8Array(12_500));
        env.advanceTime(1000);

        const m2 = await started.session.getMetrics();
        const kbps =
            m2.metrics !== null && 'bitrateKbps' in m2.metrics
                ? m2.metrics.bitrateKbps
                : null;

        expect(kbps).toBeGreaterThan(95);

        const m3 = await started.session.getMetrics();

        expect(m3.metrics).toMatchObject({ bitrateKbps: kbps });

        started.session.stop();
    });

    test('reverts HDR10 on 8-bit SDR DESC and skips fully cached-false candidates cleanly', async () => {
        // Part A: 8-bit SDR DESC reverts hdr10: true -> false when not signaled by DHWC_FLAG.HDR10,
        // and repeated identical DESC resets when VideoFrame.colorSpace diverged from decoderConfig.
        const sdrEnv = createFakeStreamEnv();
        const sdrSession = await startWebCodecsDcSession(
            sdrEnv.scope,
            createFakeStage().port,
            dcRequest({ hdr10: true })
        );
        const sdrVideo = sdrEnv.pcs[0]?.channels.find(
            (ch) => ch.label === 'video'
        );
        const avc8Bit = Uint8Array.of(1, 0x64, 0x00, 0x2a);

        sdrVideo?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.DESC,
                    frameId: 1,
                    hostDrawMs: 10
                },
                avc8Bit
            )
        );
        sdrVideo?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 10
                },
                new Uint8Array([1])
            )
        );
        await flush();

        expect((await sdrSession.session.getMetrics()).metrics).toMatchObject({
            hdr10: false
        });
        expect(
            sdrEnv.decoders[0]?.configs.slice(-1)[0]?.colorSpace
        ).toBeUndefined();

        // Now flip state.hdr10 to true via VideoFrame while decoderConfig has no colorSpace,
        // then send an identical 10-bit DESC (hvcC Main 10) to trigger hasMatchingHdr mismatch reset.
        const hevc10Bit = new Uint8Array(13);

        hevc10Bit[0] = 1;
        hevc10Bit[1] = 2;
        hevc10Bit[12] = 153;
        sdrVideo?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.HEVC_AVCC,
                    flags: DHWC_FLAG.DESC,
                    frameId: 2,
                    hostDrawMs: 20
                },
                hevc10Bit
            )
        );
        sdrVideo?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.HEVC_AVCC,
                    flags: DHWC_FLAG.KEY,
                    frameId: 2,
                    hostDrawMs: 20
                },
                new Uint8Array([1])
            )
        );
        await flush();
        sdrEnv.decoders[0]?.emitOutput({
            ...createFakeVideoFrame(0, 3840, 2160),
            colorSpace: { primaries: 'bt2020', transfer: 'pq' }
        });

        const resetsBefore = sdrEnv.decoders[0]?.resetCount() ?? 0;

        sdrVideo?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.HEVC_AVCC,
                    flags: DHWC_FLAG.DESC,
                    frameId: 3,
                    hostDrawMs: 30
                },
                hevc10Bit
            )
        );
        expect(sdrEnv.decoders[0]?.resetCount()).toBe(resetsBefore + 1);
        sdrSession.session.stop();

        // Part B: all candidates cached false (superseded on the final candidate) ->
        // next attempt exhausts tryConfigureFromCache loop and skips all cached-false entries
        // in ensureDecoderConfigured without re-probing.
        let vp9Probes = 0;
        const gate: { release: (() => void) | null } = { release: null };
        const healthEvents: string[] = [];
        const cacheEnv = createFakeStreamEnv({
            isConfigSupported: async (config) => {
                if (config.codec.startsWith('vp09')) {
                    vp9Probes += 1;

                    if (vp9Probes === 6) {
                        await new Promise<void>((resolve) => {
                            gate.release = resolve;
                        });
                    }

                    return { supported: false };
                }

                return { config, supported: true };
            }
        });
        const cacheSession = await startWebCodecsDcSession(
            cacheEnv.scope,
            createFakeStage().port,
            dcRequest({
                onHealth: (health) => {
                    healthEvents.push(health);
                }
            })
        );
        const cacheVideo = cacheEnv.pcs[0]?.channels.find(
            (ch) => ch.label === 'video'
        );

        cacheVideo?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: DHWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 10
                },
                new Uint8Array([1])
            )
        );
        await flush();
        // Supersede VP9 config with H.264 Annex B before releasing the 6th VP9 probe.
        cacheVideo?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_ANNEXB,
                    flags: DHWC_FLAG.KEY,
                    frameId: 2,
                    hostDrawMs: 20
                },
                new Uint8Array([1])
            )
        );
        gate.release?.();
        await flush();
        expect(vp9Probes).toBe(6);

        // Now send VP9 again: all 6 candidates are cached false, so 0 new probes occur and
        // health immediately reports unsupported.
        cacheVideo?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: DHWC_FLAG.KEY,
                    frameId: 3,
                    hostDrawMs: 30
                },
                new Uint8Array([1])
            )
        );
        await flush();
        expect(vp9Probes).toBe(6);
        expect(healthEvents).toContain('unsupported');
        cacheSession.session.stop();
    });

    test('prevents configure/error cache poisoning, blocks HDR10<->SDR delta leaks during async probe, ignores stale colorSpace re-latch and keeps periodic 10-bit DESC zero-reset', async () => {
        // Part A (P0-1): synchronous configure() throw on first candidate must not mutate
        // decoderConfig or poison configSupportCache; async decoder error clears the cache.
        const probed: [string, string | undefined][] = [];
        let rejectHardwareConfigure = true;
        const p01Env = createFakeStreamEnv({
            isConfigSupported: async (config) => {
                probed.push([config.codec, config.hardwareAcceleration]);

                return Promise.resolve({ config, supported: true });
            }
        });
        const BaseDecoder = p01Env.scope.VideoDecoder;

        if (!isVideoDecoderStatic(BaseDecoder)) {
            throw new Error('expected fake VideoDecoder');
        }

        const GuardedCtor = wrapVideoDecoder(BaseDecoder, () => {
            if (!rejectHardwareConfigure) {
                return false;
            }

            rejectHardwareConfigure = false;

            return true;
        });
        const p01Session = await startWebCodecsDcSession(
            { ...p01Env.scope, VideoDecoder: GuardedCtor },
            createFakeStage().port,
            dcRequest({ hdr10: false })
        );
        const p01Video = p01Env.pcs[0]?.channels.find(
            (ch) => ch.label === 'video'
        );
        const sendTo = (
            channel: typeof p01Video,
            codec: number,
            flags: number,
            frameId: number,
            payload = new Uint8Array([frameId & 0xff])
        ): void => {
            channel?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec,
                        flags,
                        frameId,
                        hostDrawMs: frameId * 16
                    },
                    payload
                )
            );
        };

        sendTo(p01Video, DHWC_CODEC_ID.VP9, DHWC_FLAG.KEY, 1);
        await flush();

        // First candidate (vp09.00.51.08 prefer-hardware) threw in configure(), so fallback
        // candidate (vp09.00.41.08 prefer-hardware) succeeded without poisoning candidate 0.
        expect(probed).toEqual([
            ['vp09.00.51.08', 'prefer-hardware'],
            ['vp09.00.41.08', 'prefer-hardware']
        ]);
        expect(p01Env.decoders[0]?.configs).toHaveLength(1);
        expect(p01Env.decoders[0]?.configs[0]?.codec).toBe('vp09.00.41.08');

        // Async hardware decoder error clears configSupportCache so the next keyframe re-probes.
        const probesBeforeError = probed.length;

        p01Env.decoders[0]?.emitError(new Error('hw decode fault'));
        sendTo(p01Video, DHWC_CODEC_ID.VP9, DHWC_FLAG.KEY, 2);
        await flush();
        expect(probed.length).toBeGreaterThan(probesBeforeError);
        expect(p01Env.decoders[1]?.configs[0]?.codec).toBe('vp09.00.51.08');
        p01Session.session.stop();

        // Part B (P0-2): mid-stream HDR10 <-> SDR keyframe delta N+1 must queue in
        // pendingDuringConfig instead of leaking into the stale pre-switch decoder.
        const gate: { release: (() => void) | null } = { release: null };
        const p02Env = createFakeStreamEnv({
            isConfigSupported: async (config) => {
                if (config.colorSpace !== undefined) {
                    await new Promise<void>((resolve) => {
                        gate.release = resolve;
                    });
                }

                return { config, supported: true };
            }
        });
        const p02Session = await startWebCodecsDcSession(
            p02Env.scope,
            createFakeStage().port,
            dcRequest({ hdr10: false })
        );
        const p02Video = p02Env.pcs[0]?.channels.find(
            (ch) => ch.label === 'video'
        );

        sendTo(p02Video, DHWC_CODEC_ID.VP9, DHWC_FLAG.KEY, 1);
        await flush();
        expect(p02Env.decoders[0]?.decodedChunks).toHaveLength(1);

        // Start async HDR10 switch on keyframe 2, then send delta 3 before probe resolves.
        sendTo(p02Video, DHWC_CODEC_ID.VP9, DHWC_FLAG.KEY | DHWC_FLAG.HDR10, 2);
        sendTo(p02Video, DHWC_CODEC_ID.VP9, 0, 3);
        expect(p02Env.decoders[0]?.decodedChunks).toHaveLength(1);
        expect(p02Env.decoders[0]?.resetCount()).toBe(1);

        gate.release?.();
        await flush();
        expect(p02Env.decoders[0]?.decodedChunks).toHaveLength(3);
        expect(p02Env.decoders[0]?.configs.slice(-1)[0]?.colorSpace).toEqual({
            fullRange: false,
            matrix: 'bt2020-ncl',
            primaries: 'bt2020',
            transfer: 'pq'
        });
        p02Session.session.stop();

        // Part C (P0-3): periodic 10-bit DESC omitting 0x04 leaves HDR10 active with zero
        // pipeline reset; HDR10 -> SDR transition resets decoder and ignores stale PQ frames;
        // 8-bit SDR DESC reverts HDR10 even after hdr10Signaled is true.
        const p03Env = createFakeStreamEnv();
        const p03Session = await startWebCodecsDcSession(
            p03Env.scope,
            createFakeStage().port,
            dcRequest({ hdr10: false })
        );
        const p03Video = p03Env.pcs[0]?.channels.find(
            (ch) => ch.label === 'video'
        );
        const hevc10Bit = new Uint8Array(13);

        hevc10Bit[0] = 1;
        hevc10Bit[1] = 2;
        hevc10Bit[12] = 153;

        sendTo(p03Video, DHWC_CODEC_ID.HEVC_AVCC, DHWC_FLAG.DESC, 1, hevc10Bit);
        sendTo(
            p03Video,
            DHWC_CODEC_ID.HEVC_AVCC,
            DHWC_FLAG.KEY | DHWC_FLAG.HDR10,
            1
        );
        await flush();

        expect((await p03Session.session.getMetrics()).metrics).toMatchObject({
            hdr10: true
        });

        const resetsBeforePeriodicDesc = p03Env.decoders[0]?.resetCount() ?? 0;

        // Periodic GOP-head 10-bit DESC omitting 0x04 is a zero-reset no-op.
        sendTo(p03Video, DHWC_CODEC_ID.HEVC_AVCC, DHWC_FLAG.DESC, 2, hevc10Bit);
        expect(p03Env.decoders[0]?.resetCount()).toBe(resetsBeforePeriodicDesc);
        expect((await p03Session.session.getMetrics()).metrics).toMatchObject({
            hdr10: true
        });

        // Switch HDR10 -> SDR on KEY (0x04 cleared); resets decoder and ignores stale PQ output.
        sendTo(p03Video, DHWC_CODEC_ID.HEVC_AVCC, DHWC_FLAG.KEY, 2);
        await flush();
        expect(p03Env.decoders[0]?.resetCount()).toBe(
            resetsBeforePeriodicDesc + 1
        );
        p03Env.decoders[0]?.emitOutput({
            ...createFakeVideoFrame(0, 3840, 2160),
            colorSpace: { primaries: 'bt2020', transfer: 'pq' }
        });
        expect((await p03Session.session.getMetrics()).metrics).toMatchObject({
            hdr10: false
        });

        // Re-enable HDR10 via DESC with 0x04, then revert via 8-bit SDR DESC without 0x04.
        sendTo(
            p03Video,
            DHWC_CODEC_ID.HEVC_AVCC,
            DHWC_FLAG.DESC | DHWC_FLAG.HDR10,
            3,
            hevc10Bit
        );
        sendTo(
            p03Video,
            DHWC_CODEC_ID.HEVC_AVCC,
            DHWC_FLAG.KEY | DHWC_FLAG.HDR10,
            3
        );
        await flush();
        expect((await p03Session.session.getMetrics()).metrics).toMatchObject({
            hdr10: true
        });

        const avc8Bit = Uint8Array.of(1, 0x64, 0x00, 0x2a);

        sendTo(p03Video, DHWC_CODEC_ID.H264_AVCC, DHWC_FLAG.DESC, 4, avc8Bit);
        sendTo(p03Video, DHWC_CODEC_ID.H264_AVCC, DHWC_FLAG.KEY, 4);
        await flush();
        expect((await p03Session.session.getMetrics()).metrics).toMatchObject({
            hdr10: false
        });

        p03Session.session.stop();
    });
});
