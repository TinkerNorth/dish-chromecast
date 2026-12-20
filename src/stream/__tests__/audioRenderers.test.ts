import { describe, expect, test } from 'vitest';
import {
    createClockSync,
    DHWA_CODEC_ID,
    DHWA_FLAG,
    type DhwaChannels,
    type DhwaPacket
} from '../../domain/dhwc';
import {
    createFakeAudioData,
    createFakeStage,
    createFakeStreamEnv
} from '../../test/fakeStreamScope';
import {
    createAudioSink,
    createMstgAudioSink,
    createWebAudioSink,
    createWebCodecsAudioPipeline
} from '../audioRenderers';

/**
 * Flush queued microtasks and one macrotask tick.
 * @returns Promise resolving on the next tick.
 */
async function flush(): Promise<void> {
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
}

/**
 * Build a minimal frozen DhwaPacket for pipeline tests.
 * @param overrides - Partial field overrides.
 * @returns Frozen DhwaPacket.
 */
function makePacket(
    overrides: Partial<{
        readonly channels: DhwaChannels;
        readonly codec: number;
        readonly flags: number;
        readonly frameId: number;
        readonly hostCaptureMs: number;
        readonly payload: Uint8Array;
        readonly sampleRate: number;
    }> = {}
): DhwaPacket {
    const payload = overrides.payload ?? new Uint8Array([0x01, 0x02, 0x03]);

    return Object.freeze({
        channels: overrides.channels ?? 2,
        codec: overrides.codec ?? DHWA_CODEC_ID.OPUS,
        flags: overrides.flags ?? 0,
        frameId: overrides.frameId ?? 0,
        hostCaptureMs: overrides.hostCaptureMs ?? 5000,
        payload,
        payloadLen: payload.byteLength,
        sampleRate: overrides.sampleRate ?? 48_000
    });
}

describe('createMstgAudioSink', () => {
    test('rejects when MediaStreamTrackGenerator or MediaStream is unavailable', () => {
        const stage = createFakeStage();

        expect(() =>
            createMstgAudioSink(
                createFakeStreamEnv({ noMstg: true }).scope,
                stage.port
            )
        ).toThrow('Audio MediaStreamTrackGenerator unavailable');
        expect(() =>
            createMstgAudioSink(
                createFakeStreamEnv({ noMediaStream: true }).scope,
                stage.port
            )
        ).toThrow('Audio MediaStreamTrackGenerator unavailable');
    });

    test('streams AudioData clones to MSTG, enforces in-flight backpressure and cleans up on destroy', async () => {
        const env = createFakeStreamEnv({ mstgDeferWrites: true });
        const stage = createFakeStage();
        const sink = createMstgAudioSink(env.scope, stage.port);

        expect(Object.isFrozen(sink)).toBe(true);
        expect(sink.mode).toBe('mstg');
        expect(sink.outputLatencyMs()).toBeNull();
        expect(env.mstgGenerators[0]?.kind).toBe('audio');
        expect(stage.audioHandles).toHaveLength(1);
        expect(stage.audioHandles[0]?.playCalls()).toBe(1);

        for (let idx = 0; idx < 9; idx += 1) {
            sink.play(createFakeAudioData(idx * 20_000));
        }

        expect(env.mstgGenerators[0]?.written).toHaveLength(8);
        expect(sink.droppedCount()).toBe(1);

        env.mstgGenerators[0]?.resolveWrites();
        await flush();

        sink.play(createFakeAudioData(200_000));
        expect(env.mstgGenerators[0]?.written).toHaveLength(9);

        sink.destroy();
        sink.destroy();
        sink.play(createFakeAudioData(220_000));
        expect(env.mstgGenerators[0]?.written).toHaveLength(9);
        expect(env.mstgGenerators[0]?.stopped()).toBe(true);
        expect(env.mstgGenerators[0]?.writerClosed()).toBe(true);
        expect(stage.audioHandles[0]?.pauseCalls()).toBe(1);
        expect(stage.audioHandles[0]?.unmounted()).toBe(true);
    });

    test('closes cloned AudioData on write failure and swallows writer close rejections', async () => {
        const env = createFakeStreamEnv({
            mstgCloseThrows: true,
            mstgWriteThrows: true
        });
        const stage = createFakeStage();
        const sink = createMstgAudioSink(env.scope, stage.port);
        const audioData = createFakeAudioData(0);

        sink.play(audioData);
        await flush();

        expect(audioData.clones[0]?.closedCount()).toBe(1);
        expect(sink.droppedCount()).toBe(1);

        sink.destroy();
        await flush();
        expect(stage.audioHandles[0]?.unmounted()).toBe(true);
    });
});

describe('createWebAudioSink', () => {
    test('rejects when AudioContext is unavailable', () => {
        expect(() =>
            createWebAudioSink(
                createFakeStreamEnv({ noAudioContext: true }).scope
            )
        ).toThrow('AudioContext unavailable');
    });

    test('schedules stereo and 5.1 PCM via f32-planar copyTo, clamps maxChannelCount and reports outputLatencyMs', async () => {
        const env = createFakeStreamEnv({
            audioContextInitialState: 'suspended',
            audioContextMaxChannels: 2,
            audioContextOutputLatency: 0.0425
        });
        const sink = createWebAudioSink(env.scope);
        const ctx = env.audioContexts[0];

        expect(Object.isFrozen(sink)).toBe(true);
        expect(sink.mode).toBe('webaudio');
        expect(sink.outputLatencyMs()).toBe(42.5);

        ctx?.setOutputLatency(undefined);
        expect(sink.outputLatencyMs()).toBeNull();
        ctx?.setOutputLatency(Number.NaN);
        expect(sink.outputLatencyMs()).toBeNull();
        ctx?.setOutputLatency(0.12345);
        expect(sink.outputLatencyMs()).toBe(123.45);

        const badChannels = createFakeAudioData(0, { numberOfChannels: 0 });
        const badFrames = createFakeAudioData(0, { numberOfFrames: 0 });
        const badRate = createFakeAudioData(0, { sampleRate: 0 });

        sink.play(badChannels);
        sink.play(badFrames);
        sink.play(badRate);
        expect(sink.droppedCount()).toBe(3);

        const surround = createFakeAudioData(20_000, {
            numberOfChannels: 6,
            numberOfFrames: 960,
            sampleRate: 48_000
        });

        ctx?.setCurrentTime(1.0);
        sink.play(surround);
        await flush();

        expect(ctx?.resumeCalls()).toBe(1);
        expect(ctx?.destination.channelCount).toBe(2);
        expect(ctx?.createdBuffers).toHaveLength(1);
        expect(ctx?.createdBuffers[0]?.channels).toBe(6);
        expect(surround.copiedPlanes).toEqual([
            { format: 'f32-planar', planeIndex: 0 },
            { format: 'f32-planar', planeIndex: 1 },
            { format: 'f32-planar', planeIndex: 2 },
            { format: 'f32-planar', planeIndex: 3 },
            { format: 'f32-planar', planeIndex: 4 },
            { format: 'f32-planar', planeIndex: 5 }
        ]);
        expect(ctx?.sources[0]?.startedAt[0]).toBeCloseTo(1.025, 6);

        const second = createFakeAudioData(40_000, {
            numberOfChannels: 6,
            numberOfFrames: 960,
            sampleRate: 48_000
        });

        sink.play(second);
        expect(ctx?.sources[1]?.startedAt[0]).toBeCloseTo(1.045, 6);

        ctx?.sources[0]?.emitEnded();
        expect(ctx?.sources[0]?.disconnectCalls()).toBe(1);

        ctx?.setCurrentTime(2.0);

        const afterUnderrun = createFakeAudioData(60_000, {
            numberOfChannels: 2,
            numberOfFrames: 960,
            sampleRate: 48_000
        });

        sink.play(afterUnderrun);
        expect(ctx?.sources[2]?.startedAt[0]).toBeCloseTo(2.025, 6);

        sink.destroy();
        sink.destroy();
        sink.play(createFakeAudioData(80_000));
        expect(ctx?.closeCalls()).toBe(1);
        expect(ctx?.sources[1]?.stopCalls()).toBe(1);
        expect(ctx?.sources[2]?.stopCalls()).toBe(1);
    });

    test('enforces drift ceiling, activeSources cap and swallows resume, channelCount, stop, disconnect and close errors', async () => {
        const env = createFakeStreamEnv({
            audioContextCloseThrows: true,
            audioContextDestinationThrows: true,
            audioContextInitialState: 'suspended',
            audioContextResumeThrows: true,
            audioSourceDisconnectThrows: true,
            audioSourceStopThrows: true
        });
        const sink = createWebAudioSink(env.scope);
        const ctx = env.audioContexts[0];

        ctx?.setCurrentTime(0);

        for (let idx = 0; idx < 7; idx += 1) {
            sink.play(
                createFakeAudioData(idx * 20_000, {
                    numberOfFrames: 960,
                    sampleRate: 48_000
                })
            );
        }

        expect(sink.droppedCount()).toBe(1);

        const capEnv = createFakeStreamEnv();
        const capSink = createWebAudioSink(capEnv.scope);
        const capCtx = capEnv.audioContexts[0];

        capCtx?.setCurrentTime(0);

        for (let idx = 0; idx < 17; idx += 1) {
            capSink.play(
                createFakeAudioData(idx * 5000, {
                    numberOfFrames: 240,
                    sampleRate: 48_000
                })
            );
        }

        expect(capCtx?.sources).toHaveLength(16);
        expect(capSink.droppedCount()).toBe(1);

        ctx?.sources[0]?.emitEnded();
        sink.destroy();
        capSink.destroy();
        await flush();

        expect(ctx?.closeCalls()).toBe(1);
    });
});

describe('createAudioSink', () => {
    test('selects explicit backends and handles auto preference with fallback to Web Audio', () => {
        const stage = createFakeStage();
        const fullEnv = createFakeStreamEnv();

        const autoSink = createAudioSink('auto', fullEnv.scope, stage.port);

        expect(autoSink.mode).toBe('mstg');
        autoSink.destroy();

        const explicitMstg = createAudioSink('mstg', fullEnv.scope, stage.port);

        expect(explicitMstg.mode).toBe('mstg');
        explicitMstg.destroy();

        const explicitWebAudio = createAudioSink(
            'webaudio',
            fullEnv.scope,
            stage.port
        );

        expect(explicitWebAudio.mode).toBe('webaudio');
        explicitWebAudio.destroy();

        const noMstgEnv = createFakeStreamEnv({ noMstg: true });
        const fallbackMissing = createAudioSink(
            'auto',
            noMstgEnv.scope,
            stage.port
        );

        expect(fallbackMissing.mode).toBe('webaudio');
        fallbackMissing.destroy();

        const throwingMstgEnv = createFakeStreamEnv({
            audioMstgCtorThrows: true
        });
        const fallbackThrowing = createAudioSink(
            'auto',
            throwingMstgEnv.scope,
            stage.port
        );

        expect(fallbackThrowing.mode).toBe('webaudio');
        fallbackThrowing.destroy();

        const neitherEnv = createFakeStreamEnv({
            noAudioContext: true,
            noMstg: true
        });

        expect(() =>
            createAudioSink('auto', neitherEnv.scope, stage.port)
        ).toThrow('AudioContext unavailable');
    });
});

describe('createWebCodecsAudioPipeline', () => {
    test('rejects when AudioDecoder or EncodedAudioChunk is unavailable', () => {
        const stage = createFakeStage();
        const clockSync = createClockSync();

        expect(() =>
            createWebCodecsAudioPipeline(
                'auto',
                createFakeStreamEnv({ noAudioDecoder: true }).scope,
                stage.port,
                clockSync
            )
        ).toThrow('AudioDecoder is not supported on this device');
        expect(() =>
            createWebCodecsAudioPipeline(
                'auto',
                createFakeStreamEnv({ noEncodedAudioChunk: true }).scope,
                stage.port,
                clockSync
            )
        ).toThrow('AudioDecoder is not supported on this device');
    });

    test('handles DESC caching/reconfig, Opus/AAC/ADTS fallbacks, keyframe-first, monotonic timestamps and guaranteed AudioData.close()', async () => {
        const env = createFakeStreamEnv({
            audioContextOutputLatency: 0.02
        });
        const stage = createFakeStage();
        const clockSync = createClockSync();

        clockSync.recordSample(998, 5000, 1000);

        const pipeline = createWebCodecsAudioPipeline(
            'webaudio',
            env.scope,
            stage.port,
            clockSync
        );
        const decoder = env.audioDecoders[0];

        expect(Object.isFrozen(pipeline)).toBe(true);

        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 10,
                hostCaptureMs: 5001,
                sampleRate: 48_000
            }),
            1005
        );
        await flush();

        expect(decoder?.configs).toHaveLength(1);
        expect(decoder?.configs[0]?.codec).toBe('opus');
        expect(decoder?.configs[0]?.numberOfChannels).toBe(6);
        expect(decoder?.configs[0]?.description?.byteLength).toBe(27);
        expect(env.encodedAudioChunks[0]?.type).toBe('key');
        expect(env.encodedAudioChunks[0]?.timestamp).toBe(0);

        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 10,
                hostCaptureMs: 5001
            }),
            1006
        );
        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 11,
                hostCaptureMs: 5021
            }),
            1025
        );
        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.OPUS,
                flags: DHWA_FLAG.KEY,
                frameId: 13,
                hostCaptureMs: 5061
            }),
            1065
        );

        expect(env.encodedAudioChunks[1]?.type).toBe('delta');
        expect(env.encodedAudioChunks[1]?.timestamp).toBe(10_000);
        expect(env.encodedAudioChunks[2]?.type).toBe('key');
        expect(env.encodedAudioChunks[2]?.timestamp).toBe(30_000);

        const out1 = createFakeAudioData(0, {
            duration: 5000,
            numberOfChannels: 6
        });
        const outShiftedFifo = createFakeAudioData(4999, {
            duration: 0,
            numberOfChannels: 6
        });
        const outThrow = createFakeAudioData(30_000, {
            copyThrows: true,
            duration: 5000,
            numberOfChannels: 6
        });
        const outEmptyQueue = createFakeAudioData(999_999, {
            duration: Number.NaN,
            numberOfChannels: 6
        });

        env.advanceTime(3);
        decoder?.emitOutput(out1);
        decoder?.emitOutput(outShiftedFifo);
        decoder?.emitOutput(outThrow);
        decoder?.emitOutput(outEmptyQueue);

        expect(out1.closedCount()).toBe(1);
        expect(outShiftedFifo.closedCount()).toBe(1);
        expect(outThrow.closedCount()).toBe(1);
        expect(outEmptyQueue.closedCount()).toBe(1);

        const metricsAfter = pipeline.getMetrics();

        expect(Object.isFrozen(metricsAfter)).toBe(true);
        expect(metricsAfter).toMatchObject({
            audioChannels: 6,
            audioCodec: 'opus',
            audioError: 'copyTo failed',
            audioFramesDecoded: 4,
            audioFramesDropped: 2,
            audioOutputLatencyMs: 20,
            audioRender: 'webaudio'
        });
        expect(metricsAfter.audioDecodeP50Ms).not.toBeNull();
        expect(metricsAfter.audioArrivalE2eP50Ms).not.toBeNull();

        // Next Opus packet before reconfiguration uses observed 5000 us step from out1.
        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 14,
                hostCaptureMs: 5066
            }),
            1070
        );
        expect(env.encodedAudioChunks[3]?.timestamp).toBe(35_000);

        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 15
            }),
            1080
        );
        await flush();

        expect(decoder?.configs).toHaveLength(2);
        expect(decoder?.configs[1]?.description).toBeUndefined();
        // Reconfigure reset Opus default step to 10_000 us.
        expect(env.encodedAudioChunks[4]?.timestamp).toBe(45_000);

        const descA = new Uint8Array([0x11, 0x90]);
        const descB = new Uint8Array([0x11, 0x91]);
        const descLong = new Uint8Array([0x11, 0x90, 0x00]);

        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.DESC,
                frameId: 0,
                payload: descA
            }),
            1090
        );
        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 16,
                payload: new Uint8Array([0x21, 0x00])
            }),
            1091
        );
        await flush();

        expect(decoder?.configs).toHaveLength(3);
        expect([...(decoder?.configs[2]?.description ?? [])]).toEqual([
            0x11, 0x90
        ]);
        // AAC 48 kHz initializes default step to round(1024 / 48000 * 1e6) = 21333 us.
        expect(env.encodedAudioChunks[5]?.timestamp).toBe(66_333);

        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.DESC,
                frameId: 0,
                payload: new Uint8Array([0x11, 0x90])
            }),
            1092
        );
        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 17,
                payload: new Uint8Array([0x21, 0x01])
            }),
            1093
        );
        await flush();
        expect(decoder?.configs).toHaveLength(3);

        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.DESC,
                frameId: 0,
                payload: descB
            }),
            1094
        );
        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 18,
                payload: new Uint8Array([0x21, 0x02])
            }),
            1095
        );
        await flush();
        expect(decoder?.configs).toHaveLength(4);

        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.DESC,
                frameId: 0,
                payload: descLong
            }),
            1096
        );
        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 19,
                payload: new Uint8Array([0x21, 0x03])
            }),
            1097
        );
        await flush();
        expect(decoder?.configs).toHaveLength(5);

        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 20,
                payload: new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x00, 0x1f]),
                sampleRate: 44_100
            }),
            1100
        );
        await flush();
        expect(decoder?.configs).toHaveLength(6);
        expect(decoder?.configs[5]?.description).toBeUndefined();

        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.DESC,
                frameId: 0,
                payload: new Uint8Array([0x12, 0x10]),
                sampleRate: 44_100
            }),
            1101
        );
        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 21,
                payload: new Uint8Array([0x21, 0x04]),
                sampleRate: 44_100
            }),
            1102
        );
        await flush();
        expect(decoder?.configs).toHaveLength(7);

        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 22,
                payload: new Uint8Array([0x21, 0x05]),
                sampleRate: 48_000
            }),
            1103
        );
        await flush();
        expect(decoder?.configs).toHaveLength(8);
        expect([...(decoder?.configs[7]?.description ?? [])]).toEqual([
            0x11, 0xb0
        ]);

        decoder?.setDecodeThrows(true);
        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 23
            }),
            1104
        );
        decoder?.setDecodeThrows(false);
        expect(pipeline.getMetrics().audioError).toBe('audio decode failed');

        for (let frameId = 30; frameId <= 160; frameId += 1) {
            pipeline.pushPacket(
                makePacket({
                    channels: 6,
                    codec: DHWA_CODEC_ID.AAC,
                    flags: DHWA_FLAG.KEY,
                    frameId
                }),
                1200 + frameId
            );
        }

        decoder?.setCloseThrows(true);
        pipeline.destroy();
        pipeline.destroy();

        const lateAudio = createFakeAudioData(900_000);

        decoder?.emitOutput(lateAudio);
        expect(lateAudio.closedCount()).toBe(1);

        pipeline.pushPacket(makePacket({ frameId: 999 }), 2000);
    });

    test('handles config errors, unsupported codecs/rates, pending cap, decoder errors, unsynced clock and mid-config destroy', async () => {
        const stage = createFakeStage();
        const unsyncedClock = createClockSync();
        let step = 0;
        const env = createFakeStreamEnv({
            audioIsConfigSupported: () => {
                step += 1;

                if (step === 1) {
                    return Promise.resolve({ supported: false });
                }

                if (step === 2) {
                    return Promise.reject(new Error('probe rejected'));
                }

                return Promise.resolve({ supported: true });
            }
        });
        const pipeline = createWebCodecsAudioPipeline(
            'mstg',
            env.scope,
            stage.port,
            unsyncedClock
        );
        const decoder = env.audioDecoders[0];

        pipeline.pushPacket(makePacket({ codec: 99, frameId: 1 }), 100);
        await flush();
        expect(pipeline.getMetrics().audioError).toBe(
            'Unsupported audio codec id: 99'
        );

        pipeline.pushPacket(
            makePacket({
                codec: DHWA_CODEC_ID.AAC,
                frameId: 2,
                payload: new Uint8Array([0x21, 0x00]),
                sampleRate: 25_000
            }),
            101
        );
        await flush();
        expect(pipeline.getMetrics().audioError).toBe(
            'Unsupported AAC sample rate: 25000'
        );

        pipeline.pushPacket(makePacket({ frameId: 3 }), 102);
        await flush();
        expect(pipeline.getMetrics().audioError).toBe(
            'Unsupported audio config: opus 2ch 48000Hz'
        );

        pipeline.pushPacket(makePacket({ frameId: 4 }), 103);
        await flush();
        expect(pipeline.getMetrics().audioError).toBe('probe rejected');

        pipeline.pushPacket(makePacket({ frameId: 5 }), 104);

        for (let idx = 6; idx <= 25; idx += 1) {
            pipeline.pushPacket(makePacket({ frameId: idx }), 104 + idx);
        }

        await flush();
        expect(decoder?.configs).toHaveLength(1);
        expect(pipeline.getMetrics().audioError).toBeNull();
        expect(pipeline.getMetrics().audioFramesDropped).toBeGreaterThanOrEqual(
            4
        );

        const unsyncedOut = createFakeAudioData(0);

        decoder?.emitOutput(unsyncedOut);
        expect(unsyncedOut.closedCount()).toBe(1);
        expect(pipeline.getMetrics().audioArrivalE2eP50Ms).toBeNull();

        decoder?.emitError(new Error('decoder fault'));
        expect(pipeline.getMetrics().audioError).toBe('decoder fault');
        pipeline.pushPacket(makePacket({ frameId: 99 }), 300);

        decoder?.setState('closed');
        pipeline.destroy();

        const resolveHolder: {
            resolve: ((v: { supported: boolean }) => void) | null;
        } = { resolve: null };
        const midResolveEnv = createFakeStreamEnv({
            audioIsConfigSupported: () =>
                new Promise((resolve) => {
                    resolveHolder.resolve = resolve;
                })
        });
        const midResolvePipeline = createWebCodecsAudioPipeline(
            'mstg',
            midResolveEnv.scope,
            stage.port,
            unsyncedClock
        );

        midResolvePipeline.pushPacket(makePacket({ frameId: 1 }), 10);
        midResolvePipeline.destroy();
        resolveHolder.resolve?.({ supported: true });
        await flush();
        expect(midResolveEnv.audioDecoders[0]?.configs).toEqual([]);

        const rejectHolder: {
            reject: ((reason: unknown) => void) | null;
        } = { reject: null };
        const midRejectEnv = createFakeStreamEnv({
            audioIsConfigSupported: () =>
                new Promise((_resolve, reject) => {
                    rejectHolder.reject = reject;
                })
        });
        const midRejectPipeline = createWebCodecsAudioPipeline(
            'mstg',
            midRejectEnv.scope,
            stage.port,
            unsyncedClock
        );

        midRejectPipeline.pushPacket(makePacket({ frameId: 1 }), 10);
        midRejectPipeline.destroy();
        rejectHolder.reject?.(new Error('late reject'));
        await flush();
        expect(midRejectPipeline.getMetrics().audioError).toBeNull();
    });
});
