import { describe, expect, test } from 'vitest';
import {
    chunkNlwcFrame,
    encodeClockPacket,
    encodeNlwaPacket,
    encodeNlwcChunk,
    NLPP_KIND_PING,
    NLPP_KIND_PONG,
    NLWA_CODEC_ID,
    NLWA_FLAG,
    NLWC_CODEC_ID,
    NLWC_FLAG
} from '../../domain/nlwc';
import {
    createFakeAudioData,
    createFakeDataChannel,
    createFakeStage,
    createFakeStreamEnv,
    createFakeVideoFrame,
    createFakeWebGpu
} from '../../test/fakeStreamScope';
import { startWebCodecsDcSession } from '../webcodecsDcSession';

/**
 * Flush queued microtasks and one macrotask tick.
 * @returns Promise resolving on next tick.
 */
async function flush(): Promise<void> {
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
}

describe('startWebCodecsDcSession', () => {
    test('rejects when RTCPeerConnection, VideoDecoder, EncodedVideoChunk or renderer is unavailable', async () => {
        const stage = createFakeStage();
        const baseRequest = {
            audio: false,
            audioRender: 'auto' as const,
            hintMs: null,
            mode: 'webcodecs-dc' as const,
            onIceCandidate: (): void => undefined,
            onRendering: (): void => undefined,
            present: 'immediate' as const,
            render: '2d' as const,
            sessionId: 's-1'
        };

        await expect(
            startWebCodecsDcSession(
                createFakeStreamEnv({ noPeerConnection: true }).scope,
                stage.port,
                baseRequest
            )
        ).rejects.toThrow('WebRTC is not supported on this device');

        await expect(
            startWebCodecsDcSession(
                createFakeStreamEnv({ noVideoDecoder: true }).scope,
                stage.port,
                baseRequest
            )
        ).rejects.toThrow('VideoDecoder is not supported on this device');

        await expect(
            startWebCodecsDcSession(
                createFakeStreamEnv({ noEncodedVideoChunk: true }).scope,
                stage.port,
                baseRequest
            )
        ).rejects.toThrow('VideoDecoder is not supported on this device');

        await expect(
            startWebCodecsDcSession(createFakeStreamEnv().scope, stage.port, {
                ...baseRequest,
                render: 'video'
            })
        ).rejects.toThrow('Unsupported WebCodecs renderer: video');
    });

    test('decodes NLWC chunks, syncs NLPP clock, renders immediate frames, always closes frames and reports metrics', async () => {
        const env = createFakeStreamEnv();
        const stage = createFakeStage();
        let renderingCalls = 0;
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onRendering: () => {
                renderingCalls += 1;
            },
            present: 'immediate',
            render: '2d',
            sessionId: 's-dc-1'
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
                kind: NLPP_KIND_PING,
                seq: 1
            })
        );
        clockDc?.emitMessage(
            encodeClockPacket({
                clientT0Ms: 998,
                hostNowMs: 5000,
                kind: NLPP_KIND_PONG,
                seq: 1
            })
        );

        videoDc?.emitMessage('not-binary');
        videoDc?.emitMessage(new Uint8Array([1, 2, 3]));

        const deltaBeforeKey = encodeNlwcChunk(
            {
                chunkCount: 1,
                chunkIdx: 0,
                codec: NLWC_CODEC_ID.H264_AVCC,
                flags: 0,
                frameId: 0,
                hostDrawMs: 5001
            },
            new Uint8Array([1])
        );

        videoDc?.emitMessage(deltaBeforeKey);

        const descMsg = encodeNlwcChunk(
            {
                chunkCount: 1,
                chunkIdx: 0,
                codec: NLWC_CODEC_ID.H264_AVCC,
                flags: NLWC_FLAG.DESC,
                frameId: 0,
                hostDrawMs: 5002
            },
            new Uint8Array([0x01, 0x64, 0x00, 0x2a])
        );

        videoDc?.emitMessage(descMsg);

        const keyChunks = chunkNlwcFrame(
            {
                codec: NLWC_CODEC_ID.H264_AVCC,
                flags: NLWC_FLAG.KEY,
                frameId: 1,
                hostDrawMs: 5003,
                payload: new Uint8Array([10, 11, 12, 13, 14])
            },
            3
        );

        videoDc?.emitMessage(keyChunks[0]);

        for (let idx = 2; idx <= 20; idx += 1) {
            videoDc?.emitMessage(
                encodeNlwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: NLWC_CODEC_ID.H264_AVCC,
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

        decoder?.setDecodeQueueSize(3);
        videoDc?.emitMessage(
            encodeNlwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: NLWC_CODEC_ID.H264_AVCC,
                    flags: 0,
                    frameId: 1,
                    hostDrawMs: 5005
                },
                new Uint8Array([99])
            )
        );
        videoDc?.emitMessage(
            encodeNlwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: NLWC_CODEC_ID.H264_AVCC,
                    flags: 0,
                    frameId: 25,
                    hostDrawMs: 5010
                },
                new Uint8Array([25])
            )
        );

        decoder?.setDecodeThrows(true);
        videoDc?.emitMessage(
            encodeNlwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: NLWC_CODEC_ID.H264_AVCC,
                    flags: 0,
                    frameId: 26,
                    hostDrawMs: 5011
                },
                new Uint8Array([26])
            )
        );
        decoder?.setDecodeThrows(false);

        const f1 = createFakeVideoFrame(16_667);
        const f2 = createFakeVideoFrame(25 * 16_667);
        const fUntracked = createFakeVideoFrame(999_999);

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
            framesDecoded: 3,
            present: 'immediate',
            qMax: 3,
            render: '2d',
            rttMs: 2
        });

        for (let frameId = 30; frameId <= 160; frameId += 1) {
            videoDc?.emitMessage(
                encodeNlwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: NLWC_CODEC_ID.H264_AVCC,
                        flags: 0,
                        frameId,
                        hostDrawMs: 5000 + frameId
                    },
                    new Uint8Array([1])
                )
            );
        }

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

    test('supports raf latest-frame-wins presentation, pending-frame cleanup, decoder errors and config edge cases', async () => {
        let configStep = 0;
        const gpuBundle = createFakeWebGpu();
        const env = createFakeStreamEnv({
            gpu: {
                getPreferredCanvasFormat: () => 'bgra8unorm',
                requestAdapter: () => Promise.resolve(gpuBundle.adapter)
            },
            isConfigSupported: (_config) => {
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
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onRendering: () => undefined,
            present: 'raf',
            render: 'webgpu',
            sessionId: 's-raf'
        });
        const pc = env.pcs[0];
        const decoder = env.decoders[0];
        const videoDc = pc?.channels.find((ch) => ch.label === 'video');
        const clockDc = pc?.channels.find((ch) => ch.label === 'clock');

        videoDc?.emitMessage(
            encodeNlwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: 99,
                    flags: NLWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 10
                },
                new Uint8Array([1])
            )
        );
        await flush();

        videoDc?.emitMessage(
            encodeNlwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: NLWC_CODEC_ID.HEVC_AVCC,
                    flags: NLWC_FLAG.KEY,
                    frameId: 2,
                    hostDrawMs: 11
                },
                new Uint8Array([1])
            )
        );
        await flush();

        videoDc?.emitMessage(
            encodeNlwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: NLWC_CODEC_ID.VP9,
                    flags: NLWC_FLAG.KEY,
                    frameId: 3,
                    hostDrawMs: 12
                },
                new Uint8Array([1])
            )
        );

        for (let idx = 4; idx <= 22; idx += 1) {
            videoDc?.emitMessage(
                encodeNlwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: NLWC_CODEC_ID.VP9,
                        flags: 0,
                        frameId: idx,
                        hostDrawMs: 12 + idx
                    },
                    new Uint8Array([idx])
                )
            );
        }

        await flush();

        const fSuperseded = createFakeVideoFrame(3 * 16_667);
        const fPresented = createFakeVideoFrame(4 * 16_667);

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
                kind: NLPP_KIND_PONG,
                seq: 1
            })
        );

        const fPendingOnStop = createFakeVideoFrame(5 * 16_667);

        decoder?.emitOutput(fPendingOnStop);

        decoder?.emitError(new Error('hardware fault'));
        videoDc?.emitMessage(
            encodeNlwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: NLWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 30,
                    hostDrawMs: 50
                },
                new Uint8Array([1])
            )
        );

        const failedMetrics = await started.session.getMetrics();

        expect(failedMetrics.state).toBe('failed');
        expect(failedMetrics.metrics).toMatchObject({
            codec: 'vp9',
            fps: null,
            present: 'raf',
            render: 'webgpu'
        });

        const savedVideoMsg = videoDc?.onmessage;
        const savedClockMsg = clockDc?.onmessage;
        const savedClockOpen = clockDc?.onopen;
        const savedOnDc = pc?.ondatachannel;

        started.session.stop();
        expect(fPendingOnStop.closedCount()).toBe(1);

        savedVideoMsg?.({ data: new Uint8Array(0) });
        savedClockMsg?.({ data: new Uint8Array(0) });
        savedClockOpen?.();
        savedOnDc?.({ channel: createFakeDataChannel('video') });
    });

    test('handles offer failure, unsupported decoder configs and stop during async configure', async () => {
        const offerFailEnv = createFakeStreamEnv({
            pcOptions: { offerThrows: new Error('sdp failed') }
        });
        const stage = createFakeStage();

        await expect(
            startWebCodecsDcSession(offerFailEnv.scope, stage.port, {
                audio: false,
                audioRender: 'auto',
                hintMs: null,
                mode: 'webcodecs-dc',
                onIceCandidate: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: '2d',
                sessionId: 's-offer-fail'
            })
        ).rejects.toThrow('sdp failed');
        expect(offerFailEnv.decoders[0]?.closedCount()).toBe(1);

        const supportHolder: {
            resolve: ((v: { supported: boolean }) => void) | null;
        } = { resolve: null };
        const stopMidConfigEnv = createFakeStreamEnv({
            isConfigSupported: () =>
                new Promise((resolve) => {
                    supportHolder.resolve = resolve;
                })
        });
        const stopMid = await startWebCodecsDcSession(
            stopMidConfigEnv.scope,
            stage.port,
            {
                audio: false,
                audioRender: 'auto',
                hintMs: null,
                mode: 'webcodecs-dc',
                onIceCandidate: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: '2d',
                sessionId: 's-mid'
            }
        );
        const videoDc = stopMidConfigEnv.pcs[0]?.channels.find(
            (ch) => ch.label === 'video'
        );

        videoDc?.emitMessage(
            encodeNlwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: NLWC_CODEC_ID.H264_ANNEXB,
                    flags: NLWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 1
                },
                new Uint8Array([1])
            )
        );
        stopMid.session.stop();
        supportHolder.resolve?.({ supported: true });
        await flush();

        const unsupportedEnv = createFakeStreamEnv({
            isConfigSupported: () => Promise.resolve({ supported: false })
        });
        const unsup = await startWebCodecsDcSession(
            unsupportedEnv.scope,
            stage.port,
            {
                audio: false,
                audioRender: 'auto',
                hintMs: null,
                mode: 'webcodecs-dc',
                onIceCandidate: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: '2d',
                sessionId: 's-unsup'
            }
        );

        unsupportedEnv.pcs[0]?.channels
            .find((ch) => ch.label === 'video')
            ?.emitMessage(
                encodeNlwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: NLWC_CODEC_ID.VP9,
                        flags: NLWC_FLAG.KEY,
                        frameId: 1,
                        hostDrawMs: 1
                    },
                    new Uint8Array([1])
                )
            );
        await flush();
        expect(unsupportedEnv.decoders[0]?.configs).toEqual([]);
        expect((await unsup.session.getMetrics()).metrics).toMatchObject({
            codec: null
        });
        unsupportedEnv.decoders[0]?.setState('closed');
        unsup.session.stop();
    });

    test('creates unordered audio DC when audio is enabled, accepts remote audio DC and reports all 9 audio metrics', async () => {
        const env = createFakeStreamEnv();
        const stage = createFakeStage();
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: true,
            audioRender: 'auto',
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onRendering: () => undefined,
            present: 'immediate',
            render: '2d',
            sessionId: 's-audio'
        });
        const pc = env.pcs[0];
        const audioDc = pc?.channels.find((ch) => ch.label === 'audio');
        const audioDecoder = env.audioDecoders[0];

        expect(audioDc).toBeDefined();
        expect(audioDc?.binaryType).toBe('arraybuffer');
        expect(audioDc?.init).toEqual({ maxRetransmits: 0, ordered: false });

        audioDc?.emitMessage('ignored-text');
        audioDc?.emitMessage(new Uint8Array([1, 2, 3]));
        audioDc?.emitMessage(
            encodeNlwaPacket(
                {
                    channels: 2,
                    codec: NLWA_CODEC_ID.OPUS,
                    flags: NLWA_FLAG.KEY,
                    frameId: 1,
                    hostCaptureMs: 5000,
                    sampleRate: 48_000
                },
                new Uint8Array([0xfc, 0x01])
            )
        );
        await flush();

        const remoteAudioDc = createFakeDataChannel('audio', 'open');

        pc?.emitDataChannel(remoteAudioDc);
        remoteAudioDc.emitMessage(
            encodeNlwaPacket(
                {
                    channels: 2,
                    codec: NLWA_CODEC_ID.OPUS,
                    flags: NLWA_FLAG.KEY,
                    frameId: 2,
                    hostCaptureMs: 5020,
                    sampleRate: 48_000
                },
                new Uint8Array([0xfc, 0x02])
            )
        );
        await flush();

        const audioFrame = createFakeAudioData(0);

        audioDecoder?.emitOutput(audioFrame);
        expect(audioFrame.closedCount()).toBe(1);

        const metrics = await started.session.getMetrics();

        expect(metrics.metrics).toMatchObject({
            audioArrivalE2eP50Ms: null,
            audioChannels: 2,
            audioCodec: 'opus',
            audioError: null,
            audioFramesDecoded: 1,
            audioFramesDropped: 0,
            audioOutputLatencyMs: null,
            audioRender: 'mstg'
        });

        const savedAudioMsg = audioDc?.onmessage;

        started.session.stop();
        expect(audioDecoder?.closedCount()).toBe(1);
        expect(stage.audioHandles[0]?.unmounted()).toBe(true);
        savedAudioMsg?.({ data: new Uint8Array(0) });
    });

    test('keeps video streaming alive and records audioError when AudioDecoder is unavailable', async () => {
        const env = createFakeStreamEnv({ noAudioDecoder: true });
        const stage = createFakeStage();
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: true,
            audioRender: 'auto',
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onRendering: () => undefined,
            present: 'immediate',
            render: '2d',
            sessionId: 's-audio-degraded'
        });
        const pc = env.pcs[0];
        const videoDc = pc?.channels.find((ch) => ch.label === 'video');
        const audioDc = pc?.channels.find((ch) => ch.label === 'audio');

        audioDc?.emitMessage(
            encodeNlwaPacket(
                {
                    channels: 2,
                    codec: NLWA_CODEC_ID.OPUS,
                    flags: NLWA_FLAG.KEY,
                    frameId: 1,
                    hostCaptureMs: 5000,
                    sampleRate: 48_000
                },
                new Uint8Array([0xfc, 0x01])
            )
        );
        videoDc?.emitMessage(
            encodeNlwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: NLWC_CODEC_ID.VP9,
                    flags: NLWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 5000
                },
                new Uint8Array([1])
            )
        );
        await flush();

        const vf = createFakeVideoFrame(16_667);

        env.decoders[0]?.emitOutput(vf);
        expect(vf.closedCount()).toBe(1);

        const metrics = await started.session.getMetrics();

        expect(metrics.metrics).toMatchObject({
            audioArrivalE2eP50Ms: null,
            audioChannels: null,
            audioCodec: null,
            audioDecodeP50Ms: null,
            audioError: 'AudioDecoder is not supported on this device',
            audioFramesDecoded: 0,
            audioFramesDropped: 0,
            audioOutputLatencyMs: null,
            audioRender: null,
            framesDecoded: 1
        });

        started.session.stop();
    });
});
