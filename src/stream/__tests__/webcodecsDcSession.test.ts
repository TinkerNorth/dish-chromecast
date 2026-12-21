import { describe, expect, test } from 'vitest';
import {
    DHPP_KIND_PING,
    DHPP_KIND_PONG,
    encodeClockPacket
} from '../../domain/dhpp';
import { DHWA_CODEC_ID, DHWA_FLAG, encodeDhwaPacket } from '../../domain/dhwa';
import {
    chunkDhwcFrame,
    DHWC_CODEC_ID,
    DHWC_FLAG,
    encodeDhwcChunk
} from '../../domain/dhwc';
import type { StreamKeyframeOutgoing } from '../../domain/protocol';
import {
    createFakeAudioData,
    createFakeDataChannel,
    createFakeStage,
    createFakeStreamEnv,
    createFakeVideoFrame,
    createFakeWebGl2,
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
            dcAudio: false,
            hintMs: null,
            mode: 'webcodecs-dc' as const,
            onIceCandidate: (): void => undefined,
            onKeyframeRequest: (): void => undefined,
            onRendering: (): void => undefined,
            present: 'immediate' as const,
            render: '2d' as const,
            sessionId: 's-1',
            unorderedVideo: false,
            videoSyncDelayMs: 0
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

    test('decodes DHWC chunks, syncs DHPP clock, renders immediate frames, always closes frames and reports metrics', async () => {
        const env = createFakeStreamEnv();
        const stage = createFakeStage();
        let renderingCalls = 0;
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            dcAudio: false,
            hintMs: null,
            mode: 'webcodecs-dc',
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

        for (let frameId = 30; frameId <= 160; frameId += 1) {
            videoDc?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.H264_AVCC,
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
            hintMs: null,
            mode: 'webcodecs-dc',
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
                    codec: 99,
                    flags: DHWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 10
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

        for (let idx = 4; idx <= 22; idx += 1) {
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

        // MAX_PENDING_DURING_CONFIG = 4 -> only keyframe 3 + deltas 4, 5, 6 decoded.
        expect(decoder?.decodedChunks).toHaveLength(4);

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

        expect(failedMetrics.state).toBe('failed');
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

    test('handles offer failure, unsupported decoder configs and stop during async configure', async () => {
        const offerFailEnv = createFakeStreamEnv({
            pcOptions: { offerThrows: new Error('sdp failed') }
        });
        const stage = createFakeStage();

        await expect(
            startWebCodecsDcSession(offerFailEnv.scope, stage.port, {
                audio: false,
                audioRender: 'auto',
                dcAudio: false,
                hintMs: null,
                mode: 'webcodecs-dc',
                onIceCandidate: () => undefined,
                onKeyframeRequest: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: '2d',
                sessionId: 's-offer-fail',
                unorderedVideo: false,
                videoSyncDelayMs: 0
            })
        ).rejects.toThrow('sdp failed');
        expect(offerFailEnv.decoders[0]?.closedCount()).toBe(1);

        const supportHolder: {
            resolve: ((v: { supported: boolean }) => void) | null;
        } = { resolve: null };
        const stopMidConfigEnv = createFakeStreamEnv({
            isConfigSupported: async () =>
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
                dcAudio: false,
                hintMs: null,
                mode: 'webcodecs-dc',
                onIceCandidate: () => undefined,
                onKeyframeRequest: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: '2d',
                sessionId: 's-mid',
                unorderedVideo: false,
                videoSyncDelayMs: 0
            }
        );
        const videoDc = stopMidConfigEnv.pcs[0]?.channels.find(
            (ch) => ch.label === 'video'
        );

        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_ANNEXB,
                    flags: DHWC_FLAG.KEY,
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
            isConfigSupported: async () => Promise.resolve({ supported: false })
        });
        const unsup = await startWebCodecsDcSession(
            unsupportedEnv.scope,
            stage.port,
            {
                audio: false,
                audioRender: 'auto',
                dcAudio: false,
                hintMs: null,
                mode: 'webcodecs-dc',
                onIceCandidate: () => undefined,
                onKeyframeRequest: () => undefined,
                onRendering: () => undefined,
                present: 'immediate',
                render: '2d',
                sessionId: 's-unsup',
                unorderedVideo: false,
                videoSyncDelayMs: 0
            }
        );

        unsupportedEnv.pcs[0]?.channels
            .find((ch) => ch.label === 'video')
            ?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.VP9,
                        flags: DHWC_FLAG.KEY,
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
            dcAudio: false,
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onKeyframeRequest: () => undefined,
            onRendering: () => undefined,
            present: 'immediate',
            render: '2d',
            sessionId: 's-audio',
            unorderedVideo: false,
            videoSyncDelayMs: 0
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
            encodeDhwaPacket(
                {
                    channels: 2,
                    codec: DHWA_CODEC_ID.OPUS,
                    flags: DHWA_FLAG.KEY,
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
            encodeDhwaPacket(
                {
                    channels: 2,
                    codec: DHWA_CODEC_ID.OPUS,
                    flags: DHWA_FLAG.KEY,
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
            dcAudio: false,
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onKeyframeRequest: () => undefined,
            onRendering: () => undefined,
            present: 'immediate',
            render: '2d',
            sessionId: 's-audio-degraded',
            unorderedVideo: false,
            videoSyncDelayMs: 0
        });
        const pc = env.pcs[0];
        const videoDc = pc?.channels.find((ch) => ch.label === 'video');
        const audioDc = pc?.channels.find((ch) => ch.label === 'audio');

        audioDc?.emitMessage(
            encodeDhwaPacket(
                {
                    channels: 2,
                    codec: DHWA_CODEC_ID.OPUS,
                    flags: DHWA_FLAG.KEY,
                    frameId: 1,
                    hostCaptureMs: 5000,
                    sampleRate: 48_000
                },
                new Uint8Array([0xfc, 0x01])
            )
        );
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: DHWC_FLAG.KEY,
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

    test('creates unordered video-u DC, emits rate-limited STREAM_KEYFRAME on timeout/error, resolves auto render to mstg and handles DESC switches cleanly', async () => {
        const stage = createFakeStage();
        const keyframeRequests: StreamKeyframeOutgoing[] = [];
        const env = createFakeStreamEnv();
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            dcAudio: false,
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onKeyframeRequest: (req) => {
                keyframeRequests.push(req);
            },
            onRendering: () => undefined,
            present: 'raf',
            render: 'auto',
            sessionId: 's-unordered',
            unorderedVideo: true,
            videoSyncDelayMs: 0
        });
        const pc = env.pcs[0];
        const videoDc = pc?.channels.find((ch) => ch.label === 'video');
        const videoUDc = pc?.channels.find((ch) => ch.label === 'video-u');

        expect(videoDc?.init).toEqual({ ordered: true });
        expect(videoUDc?.init).toEqual({ maxRetransmits: 0, ordered: false });

        // Accept remote 'video-u' channel as well.
        const remoteVideoUDc = createFakeDataChannel('video-u', 'open');

        pc?.emitDataChannel(remoteVideoUDc);

        // Send incomplete 2-chunk frame on 'video-u', advance >= 80 ms, sweep -> STREAM_KEYFRAME.
        videoUDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 2,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: 0,
                    frameId: 7,
                    hostDrawMs: 100
                },
                new Uint8Array([1, 2])
            )
        );
        env.advanceTime(90);
        env.fireIntervals();

        expect(keyframeRequests).toEqual([
            {
                frameId: 7,
                reason: 'reassembly-timeout',
                sessionId: 's-unordered',
                type: 'STREAM_KEYFRAME'
            }
        ]);

        // Initial avcC DESC (1080p L4.2) + keyframe -> configures decoder with exact codec string.
        const desc1080 = new Uint8Array([0x01, 0x64, 0x00, 0x2a]);

        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.DESC,
                    frameId: 0,
                    hostDrawMs: 101
                },
                desc1080
            )
        );
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.KEY,
                    frameId: 10,
                    hostDrawMs: 102
                },
                new Uint8Array([0x65, 0x01])
            )
        );
        await flush();

        const firstDecoder = env.decoders[0];

        expect(firstDecoder?.configs[0]?.codec).toBe('avc1.64002a');
        expect(firstDecoder?.resetCount()).toBe(0);

        // Identical repeated DESC is a zero-stall no-op.
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.DESC,
                    frameId: 11,
                    hostDrawMs: 103
                },
                new Uint8Array([0x01, 0x64, 0x00, 0x2a])
            )
        );
        expect(firstDecoder?.resetCount()).toBe(0);

        // Queue a pending rAF frame and send a changed 4K DESC -> closes pending frame & calls reset().
        const pendingFrame = createFakeVideoFrame(10 * 16_667, 1920, 1080);

        firstDecoder?.emitOutput(pendingFrame);
        expect(pendingFrame.closedCount()).toBe(0);

        firstDecoder?.setResetThrows(true);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.DESC,
                    frameId: 12,
                    hostDrawMs: 104
                },
                new Uint8Array([0x01, 0x64, 0x00, 0x34])
            )
        );
        expect(pendingFrame.closedCount()).toBe(1);
        expect(firstDecoder?.resetCount()).toBe(1);

        // New keyframe reconfigures at 4K60 Level 5.2 (avc1.640034) with reset timestamp anchor = 0.
        remoteVideoUDc.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.KEY,
                    frameId: 13,
                    hostDrawMs: 105
                },
                new Uint8Array([0x65, 0x02])
            )
        );
        await flush();
        expect(firstDecoder?.configs[1]?.codec).toBe('avc1.640034');
        expect(env.encodedVideoChunks[1]?.timestamp).toBe(0);

        // Self-healing recovery: first decoder error spawns decoder #2, closes old decoder and emits STREAM_KEYFRAME.
        env.advanceTime(300);
        firstDecoder?.emitError(new Error('corrupt unordered packet'));
        expect(firstDecoder?.closedCount()).toBe(1);
        expect(env.decoders).toHaveLength(2);
        expect(keyframeRequests.slice(-1)[0]).toEqual({
            frameId: null,
            reason: 'decoder-error',
            sessionId: 's-unordered',
            type: 'STREAM_KEYFRAME'
        });

        // Stale output/error from replaced decoder #1 is safely closed/ignored.
        const staleFrame = createFakeVideoFrame(0, 3840, 2160);

        firstDecoder?.emitOutput(staleFrame);
        firstDecoder?.emitError(new Error('stale error'));
        expect(staleFrame.closedCount()).toBe(1);
        expect(env.decoders).toHaveLength(2);

        // Recovered decoder #2 configures with reset timestamp anchor = 0 and renders a 4K frame.
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.KEY,
                    frameId: 14,
                    hostDrawMs: 106
                },
                new Uint8Array([0x65, 0x03])
            )
        );
        await flush();
        expect(env.encodedVideoChunks[2]?.timestamp).toBe(0);

        const recoveredFrame = createFakeVideoFrame(0, 3840, 2160);

        stage.setPlaybackQuality({
            droppedVideoFrames: 2,
            totalVideoFrames: 60
        });
        env.decoders[1]?.emitOutput(recoveredFrame);
        env.fireRaf();
        expect(recoveredFrame.closedCount()).toBe(1);

        // Saturated MSTG writer drop is rolled into WebCodecsDcMetrics.framesDropped.
        env.mstgGenerators[0]?.setDesiredSize(0);

        const droppedMstgFrame = createFakeVideoFrame(16_667, 3840, 2160);

        env.decoders[1]?.emitOutput(droppedMstgFrame);
        env.fireRaf();
        expect(droppedMstgFrame.closedCount()).toBe(1);

        const metrics = await started.session.getMetrics();

        expect(metrics.state).not.toBe('failed');
        expect(metrics.metrics).toMatchObject({
            frameHeight: 2160,
            framesDropped: 2,
            frameWidth: 3840,
            keyframeRequests: 2,
            render: 'mstg',
            unorderedVideo: true,
            videoPlaybackDropped: 2,
            videoPlaybackTotal: 60
        });
        expect(env.mstgGenerators[0]?.written).toHaveLength(1);

        // Verify stop closes any remaining pending rAF frame on stop.
        const stopPendingFrame = createFakeVideoFrame(15 * 16_667, 3840, 2160);

        env.decoders[1]?.emitOutput(stopPendingFrame);
        started.session.stop();
        expect(stopPendingFrame.closedCount()).toBe(1);
    });

    test('aborts stale in-flight isConfigSupported when a newer DESC supersedes it', async () => {
        const resolvers: ((v: { supported: boolean }) => void)[] = [];
        const env = createFakeStreamEnv({
            isConfigSupported: async () =>
                new Promise((resolve) => {
                    resolvers.push(resolve);
                })
        });
        const stage = createFakeStage();
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            dcAudio: false,
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onKeyframeRequest: () => undefined,
            onRendering: () => undefined,
            present: 'immediate',
            render: '2d',
            sessionId: 's-gen',
            unorderedVideo: false,
            videoSyncDelayMs: 0
        });
        const videoDc = env.pcs[0]?.channels.find((ch) => ch.label === 'video');

        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.DESC,
                    frameId: 0,
                    hostDrawMs: 1
                },
                new Uint8Array([0x01, 0x64, 0x00, 0x2a])
            )
        );
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 2
                },
                new Uint8Array([1])
            )
        );
        // Newer DESC arrives while gen 1 isConfigSupported is still pending.
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.DESC,
                    frameId: 2,
                    hostDrawMs: 3
                },
                new Uint8Array([0x01, 0x64, 0x00, 0x34])
            )
        );
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.H264_AVCC,
                    flags: DHWC_FLAG.KEY,
                    frameId: 3,
                    hostDrawMs: 4
                },
                new Uint8Array([2])
            )
        );

        // Resolve stale gen 1 first, then gen 2.
        resolvers[0]?.({ supported: true });
        await flush();
        expect(env.decoders[0]?.configs).toHaveLength(0);

        resolvers[1]?.({ supported: true });
        await flush();
        expect(env.decoders[0]?.configs).toHaveLength(1);
        expect(env.decoders[0]?.configs[0]?.codec).toBe('avc1.640034');

        started.session.stop();
    });

    test('drops delta chunks when decoder queue hits MAX_DECODER_QUEUE_SIZE, requests decoder-backlog keyframe and recovers on next keyframe', async () => {
        const glBundle = createFakeWebGl2();
        const stage = createFakeStage({
            canvasContext: (id) => (id === 'webgl2' ? glBundle.gl : null)
        });
        const keyframeRequests: StreamKeyframeOutgoing[] = [];
        const env = createFakeStreamEnv();
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            dcAudio: false,
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onKeyframeRequest: (req) => {
                keyframeRequests.push(req);
            },
            onRendering: () => undefined,
            present: 'immediate',
            render: 'webgl2',
            sessionId: 's-backlog',
            unorderedVideo: false,
            videoSyncDelayMs: 0
        });
        const pc = env.pcs[0];
        const decoder = env.decoders[0];
        const videoDc = pc?.channels.find((ch) => ch.label === 'video');

        videoDc?.emitMessage(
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
        expect(decoder?.decodedChunks).toHaveLength(1);

        // Queue size 2 (< 3) still decodes delta normally.
        decoder?.setDecodeQueueSize(2);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 2,
                    hostDrawMs: 116
                },
                new Uint8Array([2])
            )
        );
        expect(decoder?.decodedChunks).toHaveLength(2);
        expect(keyframeRequests).toHaveLength(0);

        // Queue size 3 (>= MAX_DECODER_QUEUE_SIZE): late stale delta still drops silently first.
        decoder?.setDecodeQueueSize(3);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 2,
                    hostDrawMs: 120
                },
                new Uint8Array([2])
            )
        );
        expect(decoder?.decodedChunks).toHaveLength(2);
        expect(keyframeRequests).toHaveLength(0);

        // Fresh delta at queue size 3 drops, latches waitingForKey and emits decoder-backlog keyframe request.
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 3,
                    hostDrawMs: 133
                },
                new Uint8Array([3])
            )
        );
        expect(decoder?.decodedChunks).toHaveLength(2);
        expect(keyframeRequests).toEqual([
            {
                frameId: 3,
                reason: 'decoder-backlog',
                sessionId: 's-backlog',
                type: 'STREAM_KEYFRAME'
            }
        ]);

        // Even after queue drains below 3, subsequent delta is still dropped while waitingForKey is latched.
        decoder?.setDecodeQueueSize(1);
        env.advanceTime(300);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 4,
                    hostDrawMs: 150
                },
                new Uint8Array([4])
            )
        );
        expect(decoder?.decodedChunks).toHaveLength(2);
        expect(keyframeRequests).toHaveLength(2);
        expect(keyframeRequests[1]).toEqual({
            frameId: 4,
            reason: 'decoder-backlog',
            sessionId: 's-backlog',
            type: 'STREAM_KEYFRAME'
        });

        // A failing keyframe leaves waitingForKey latched so dependent deltas stay dropped.
        decoder?.setDecodeThrows(true);
        env.advanceTime(300);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: DHWC_FLAG.KEY,
                    frameId: 5,
                    hostDrawMs: 166
                },
                new Uint8Array([5])
            )
        );
        decoder?.setDecodeThrows(false);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 6,
                    hostDrawMs: 183
                },
                new Uint8Array([6])
            )
        );
        expect(decoder?.decodedChunks).toHaveLength(2);

        // Keyframe is still submitted even when queue size >= 3, clearing waitingForKey on success.
        decoder?.setDecodeQueueSize(3);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: DHWC_FLAG.KEY,
                    frameId: 7,
                    hostDrawMs: 200
                },
                new Uint8Array([7])
            )
        );
        expect(decoder?.decodedChunks).toHaveLength(3);

        // Subsequent delta decodes again once queue drains below 3.
        decoder?.setDecodeQueueSize(1);
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 8,
                    hostDrawMs: 216
                },
                new Uint8Array([8])
            )
        );
        expect(decoder?.decodedChunks).toHaveLength(4);

        const metrics = await started.session.getMetrics();

        expect(metrics.metrics).toMatchObject({
            framesDropped: 5,
            keyframeRequests: 3,
            qMax: 3,
            render: 'webgl2'
        });

        started.session.stop();
    });

    test('replaces pendingDuringConfig on newer keyframe, preserves real monotonic timestamps and computes rolling 1s FPS', async () => {
        const supportHolder: {
            resolve: ((v: { supported: boolean }) => void) | null;
        } = { resolve: null };
        const env = createFakeStreamEnv({
            isConfigSupported: async () =>
                new Promise((resolve) => {
                    supportHolder.resolve = resolve;
                })
        });
        const stage = createFakeStage();
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            dcAudio: false,
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onKeyframeRequest: () => undefined,
            onRendering: () => undefined,
            present: 'immediate',
            render: '2d',
            sessionId: 's-pacing',
            unorderedVideo: false,
            videoSyncDelayMs: 0
        });
        const videoDc = env.pcs[0]?.channels.find((ch) => ch.label === 'video');
        const decoder = env.decoders[0];

        // Queue keyframe 1 + deltas 2, 3 while configuring.
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: DHWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 1000
                },
                new Uint8Array([1])
            )
        );
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 2,
                    hostDrawMs: 1016
                },
                new Uint8Array([2])
            )
        );
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 3,
                    hostDrawMs: 1033
                },
                new Uint8Array([3])
            )
        );

        // Newer keyframe 4 replaces all 3 queued frames (framesDropped += 3).
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: DHWC_FLAG.KEY,
                    frameId: 4,
                    hostDrawMs: 1050
                },
                new Uint8Array([4])
            )
        );

        // Deltas 5, 6, 7 fill MAX_PENDING_DURING_CONFIG (4); delta 8 drops (+1).
        for (let idx = 5; idx <= 8; idx += 1) {
            videoDc?.emitMessage(
                encodeDhwcChunk(
                    {
                        chunkCount: 1,
                        chunkIdx: 0,
                        codec: DHWC_CODEC_ID.VP9,
                        flags: 0,
                        frameId: idx,
                        hostDrawMs: 1050 + (idx - 4) * 16.667
                    },
                    new Uint8Array([idx])
                )
            );
        }

        supportHolder.resolve?.({ supported: true });
        await flush();

        expect(env.encodedVideoChunks).toHaveLength(4);
        expect([...(env.encodedVideoChunks[0]?.data ?? [])]).toEqual([4]);
        expect(env.encodedVideoChunks[0]?.timestamp).toBe(0);
        expect(env.encodedVideoChunks[1]?.timestamp).toBe(16_667);
        expect(env.encodedVideoChunks[2]?.timestamp).toBe(33_334);
        expect(env.encodedVideoChunks[3]?.timestamp).toBe(50_001);

        // 500 ms loading pause preserves real inter-frame interval, and invalid negative hostDrawMs falls back.
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 9,
                    hostDrawMs: 1600
                },
                new Uint8Array([9])
            )
        );
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 10,
                    hostDrawMs: -1
                },
                new Uint8Array([10])
            )
        );
        expect(env.encodedVideoChunks[4]?.timestamp).toBe(550_000);
        expect(env.encodedVideoChunks[5]?.timestamp).toBe(566_667);

        // Slow startup (10 FPS for 500 ms) followed by steady 60 FPS rolls cleanly to 60.0.
        for (let idx = 0; idx < 5; idx += 1) {
            env.advanceTime(100);
            decoder?.emitOutput(
                createFakeVideoFrame(idx * 100_000, 1920, 1080)
            );
        }

        for (let idx = 0; idx < 90; idx += 1) {
            env.advanceTime(1000 / 60);
            decoder?.emitOutput(
                createFakeVideoFrame(500_000 + idx * 16_667, 1920, 1080)
            );
        }

        const metrics = await started.session.getMetrics();

        expect(metrics.metrics).toMatchObject({
            fps: 60,
            framesDropped: 4
        });

        started.session.stop();
    });

    test('holds decoded frames in bounded delay FIFO when videoSyncDelayMs > 0, drains on rAF and flushes live on setSyncDelay(0)', async () => {
        const env = createFakeStreamEnv();
        const stage = createFakeStage();
        const started = await startWebCodecsDcSession(env.scope, stage.port, {
            audio: false,
            audioRender: 'auto',
            dcAudio: false,
            hintMs: null,
            mode: 'webcodecs-dc',
            onIceCandidate: () => undefined,
            onKeyframeRequest: () => undefined,
            onRendering: () => undefined,
            present: 'immediate',
            render: '2d',
            sessionId: 's-delay',
            unorderedVideo: false,
            videoSyncDelayMs: 50
        });
        const pc = env.pcs[0];
        const videoDc = pc?.channels.find((ch) => ch.label === 'video');
        const clockDc = pc?.channels.find((ch) => ch.label === 'clock');
        const decoder = env.decoders[0];

        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: DHWC_FLAG.KEY,
                    frameId: 1,
                    hostDrawMs: 5000
                },
                new Uint8Array([1])
            )
        );
        await flush();

        // Without clockSync, targetPresentMs = decodeDoneMs (1000) + 50 = 1050.
        const f1 = createFakeVideoFrame(0, 1920, 1080);

        decoder?.emitOutput(f1);
        expect(stage.drawnFrames).toHaveLength(0);
        expect(f1.closedCount()).toBe(0);

        // rAF before targetPresentMs leaves frame queued.
        env.advanceTime(25);
        env.fireRaf();
        expect(stage.drawnFrames).toHaveLength(0);

        // rAF at targetPresentMs draws and closes frame.
        env.advanceTime(25);
        env.fireRaf();
        expect(stage.drawnFrames).toHaveLength(1);
        expect(f1.closedCount()).toBe(1);

        // Sync clock at now=1050 (clientMid=1049, offset=-4000 -> hostDrawMs 5000 maps to client 1000).
        clockDc?.emitMessage(
            encodeClockPacket({
                clientT0Ms: 1048,
                hostNowMs: 5049,
                kind: DHPP_KIND_PONG,
                seq: 1
            })
        );

        // Overdue frame (clientDrawMs 1000 + 50 = 1050 <= decodeDoneMs 1050) bypasses delay FIFO immediately.
        videoDc?.emitMessage(
            encodeDhwcChunk(
                {
                    chunkCount: 1,
                    chunkIdx: 0,
                    codec: DHWC_CODEC_ID.VP9,
                    flags: 0,
                    frameId: 2,
                    hostDrawMs: 5000
                },
                new Uint8Array([2])
            )
        );

        const fOverdue = createFakeVideoFrame(1, 1920, 1080);

        decoder?.emitOutput(fOverdue);
        expect(stage.drawnFrames).toHaveLength(2);
        expect(fOverdue.closedCount()).toBe(1);

        // Queue 34 frames to exercise MAX_DELAYED_VIDEO_FRAMES (32) eviction (+2 drops) and multi-due rAF drain.
        const queued: ReturnType<typeof createFakeVideoFrame>[] = [];

        for (let idx = 0; idx < 34; idx += 1) {
            const frame = createFakeVideoFrame(900_000 + idx, 1920, 1080);

            queued.push(frame);
            decoder?.emitOutput(frame);
        }

        expect(queued[0]?.closedCount()).toBe(1);
        expect(queued[1]?.closedCount()).toBe(1);
        expect(queued[2]?.closedCount()).toBe(0);

        // Advance past targetPresentMs so all 32 queued frames are due: 31 superseded close, latest draws.
        env.advanceTime(60);
        env.fireRaf();
        expect(stage.drawnFrames).toHaveLength(3);
        expect(queued[2]?.closedCount()).toBe(1);
        expect(queued[33]?.closedCount()).toBe(1);

        // Queue 2 frames then dial setSyncDelay(0) live -> flushes immediately to latest and closes older.
        const fFlushOld = createFakeVideoFrame(800_000, 1920, 1080);
        const fFlushNew = createFakeVideoFrame(800_001, 1920, 1080);

        decoder?.emitOutput(fFlushOld);
        decoder?.emitOutput(fFlushNew);
        expect(stage.drawnFrames).toHaveLength(3);

        started.session.setSyncDelay(0);
        expect(stage.drawnFrames).toHaveLength(4);
        expect(fFlushOld.closedCount()).toBe(1);
        expect(fFlushNew.closedCount()).toBe(1);

        // Re-enable delay, queue a frame and verify stop() closes it cleanly.
        started.session.setSyncDelay(40);

        const fOnStop = createFakeVideoFrame(800_002, 1920, 1080);

        decoder?.emitOutput(fOnStop);
        expect(fOnStop.closedCount()).toBe(0);

        const metrics = await started.session.getMetrics();

        expect(metrics.metrics).toMatchObject({
            framesDropped: 34
        });

        started.session.stop();
        started.session.setSyncDelay(20);
        expect(fOnStop.closedCount()).toBe(1);
    });
});
