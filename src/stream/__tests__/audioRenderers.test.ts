import { describe, expect, test } from 'vitest';
import { createClockSync } from '../../domain/dhpp';
import { DHWA_CODEC_ID, DHWA_FLAG } from '../../domain/dhwa';
import {
    createFakeAudioData,
    createFakeStage,
    createFakeStreamEnv
} from '../../test/fakeStreamScope';
import { createWebCodecsAudioPipeline } from '../audioRenderers';
import { flush, makePacket } from './audio.helpers';

/**
 * AudioDecoder stand-in whose constructor always throws.
 * @throws {Error} Always, standing in for a failed AudioDecoder construction.
 */
function ThrowingAudioDecoder(): never {
    throw new Error('AudioDecoder construction failed');
}

ThrowingAudioDecoder.isConfigSupported = async (): Promise<{
    readonly supported: boolean;
}> => Promise.resolve({ supported: true });

describe('createWebCodecsAudioPipeline', () => {
    test('destroys the audio sink when the AudioDecoder constructor throws', () => {
        const webAudioEnv = createFakeStreamEnv();
        const webAudioStage = createFakeStage();

        expect(() =>
            createWebCodecsAudioPipeline(
                'webaudio',
                { ...webAudioEnv.scope, AudioDecoder: ThrowingAudioDecoder },
                webAudioStage.port,
                createClockSync()
            )
        ).toThrow('AudioDecoder construction failed');
        expect(webAudioEnv.audioContexts[0]?.closeCalls()).toBe(1);

        const mstgEnv = createFakeStreamEnv();
        const mstgStage = createFakeStage();

        expect(() =>
            createWebCodecsAudioPipeline(
                'mstg',
                { ...mstgEnv.scope, AudioDecoder: ThrowingAudioDecoder },
                mstgStage.port,
                createClockSync()
            )
        ).toThrow('AudioDecoder construction failed');
        expect(mstgEnv.mstgGenerators[0]?.stopped()).toBe(true);
        expect(mstgStage.audioHandles[0]?.unmounted()).toBe(true);
    });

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

    test.each([
        ['in the middle of their range', 1000],
        ['across their wrap', 0xfffffffe],
        ['from beyond half their range', 0x90000000]
    ])(
        'decodes packets in the order of their ids and spaces them by the gap, %s',
        async (_name, first) => {
            const env = createFakeStreamEnv();
            const pipeline = createWebCodecsAudioPipeline(
                'webaudio',
                env.scope,
                createFakeStage().port,
                createClockSync()
            );
            const push = (offset: number): void => {
                pipeline.pushPacket(
                    makePacket({
                        frameId: (first + offset) >>> 0,
                        // No host time: the gap between the ids is all there is.
                        hostCaptureMs: -1
                    }),
                    1000
                );
            };

            push(0);
            await flush();
            push(1);
            push(4);
            push(3);

            const times = env.encodedAudioChunks.map(
                (chunk) => chunk.timestamp
            );
            const step = Number(times[1]);

            expect(step).toBeGreaterThan(0);
            expect(times).toEqual([0, step, 4 * step]);
            expect(pipeline.getMetrics().audioFramesDropped).toBe(1);
        }
    );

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
        expect(env.encodedAudioChunks[1]?.timestamp).toBe(20_000);
        expect(env.encodedAudioChunks[2]?.type).toBe('key');
        expect(env.encodedAudioChunks[2]?.timestamp).toBe(60_000);

        const out1 = createFakeAudioData(0, {
            duration: 5000,
            numberOfChannels: 6
        });
        const outShiftedFifo = createFakeAudioData(4999, {
            duration: 0,
            numberOfChannels: 6
        });
        const outThrow = createFakeAudioData(60_000, {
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

        // Stale arrival gate (> 120 ms old) drops packet before decode.
        // offsetMs = -4001 -> hostCaptureMs 5001 expects client 1000; arrival 1121 -> age 121ms > 120ms.
        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 14,
                hostCaptureMs: 5001
            }),
            1121
        );
        expect(env.encodedAudioChunks).toHaveLength(3);
        expect(pipeline.getMetrics().audioFramesDropped).toBe(3);

        // Next Opus packet with non-finite hostCaptureMs falls back to observed 5000 us step from out1.
        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 14,
                hostCaptureMs: Number.NaN
            }),
            1070
        );
        expect(env.encodedAudioChunks[3]?.timestamp).toBe(65_000);

        // Reconfigure with 5 ms Opus TOC byte (config 29 -> 0xe8 -> 5000 us) and non-finite hostCaptureMs.
        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 15,
                hostCaptureMs: Number.NaN,
                payload: new Uint8Array([0xe8, 0x01])
            }),
            1080
        );
        await flush();

        expect(decoder?.configs).toHaveLength(2);
        expect(decoder?.configs[1]?.description).toBeUndefined();
        expect(env.encodedAudioChunks[4]?.timestamp).toBe(70_000);

        // Empty Opus payload falls back to OPUS_DEFAULT_FRAME_STEP_US (10_000 us).
        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.OPUS,
                flags: 0,
                frameId: 16,
                hostCaptureMs: Number.NaN,
                payload: new Uint8Array(0)
            }),
            1085
        );
        await flush();
        expect(env.encodedAudioChunks[5]?.timestamp).toBe(80_000);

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
                frameId: 17,
                hostCaptureMs: Number.NaN,
                payload: new Uint8Array([0x21, 0x00])
            }),
            1091
        );
        await flush();

        expect(decoder?.configs).toHaveLength(4);
        expect([...(decoder?.configs[3]?.description ?? [])]).toEqual([
            0x11, 0x90
        ]);
        // AAC 48 kHz initializes default step to round(1024 / 48000 * 1e6) = 21333 us.
        expect(env.encodedAudioChunks[6]?.timestamp).toBe(101_333);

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
                frameId: 18,
                payload: new Uint8Array([0x21, 0x01])
            }),
            1093
        );
        await flush();
        expect(decoder?.configs).toHaveLength(4);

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
                frameId: 19,
                payload: new Uint8Array([0x21, 0x02])
            }),
            1095
        );
        await flush();
        expect(decoder?.configs).toHaveLength(5);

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
                frameId: 20,
                payload: new Uint8Array([0x21, 0x03])
            }),
            1097
        );
        await flush();
        expect(decoder?.configs).toHaveLength(6);

        pipeline.pushPacket(
            makePacket({
                channels: 2,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 21,
                payload: new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x00, 0x1f]),
                sampleRate: 44_100
            }),
            1100
        );
        await flush();
        expect(decoder?.configs).toHaveLength(7);
        expect(decoder?.configs[6]?.description).toBeUndefined();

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
                frameId: 22,
                payload: new Uint8Array([0x21, 0x04]),
                sampleRate: 44_100
            }),
            1102
        );
        await flush();
        expect(decoder?.configs).toHaveLength(8);

        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 23,
                payload: new Uint8Array([0x21, 0x05]),
                sampleRate: 48_000
            }),
            1103
        );
        await flush();
        expect(decoder?.configs).toHaveLength(9);
        expect([...(decoder?.configs[8]?.description ?? [])]).toEqual([
            0x11, 0xb0
        ]);

        decoder?.setDecodeThrows(true);
        pipeline.pushPacket(
            makePacket({
                channels: 6,
                codec: DHWA_CODEC_ID.AAC,
                flags: DHWA_FLAG.KEY,
                frameId: 24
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
                    frameId,
                    hostCaptureMs: 5200 + frameId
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
            audioIsConfigSupported: async () => {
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

        pipeline.pushPacket(
            makePacket({ frameId: 5, payload: new Uint8Array([5]) }),
            104
        );

        for (let idx = 6; idx <= 25; idx += 1) {
            pipeline.pushPacket(
                makePacket({ frameId: idx, payload: new Uint8Array([idx]) }),
                104 + idx
            );
        }

        await flush();
        expect(decoder?.configs).toHaveLength(1);
        expect(pipeline.getMetrics().audioError).toBeNull();
        // Only the newest 2 packets (24 and 25) are submitted; 19 older packets + 4 earlier config errors dropped.
        expect(env.encodedAudioChunks).toHaveLength(2);
        expect([...(env.encodedAudioChunks[0]?.data ?? [])]).toEqual([24]);
        expect([...(env.encodedAudioChunks[1]?.data ?? [])]).toEqual([25]);
        expect(pipeline.getMetrics().audioFramesDropped).toBe(23);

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
            audioIsConfigSupported: async () =>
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
            audioIsConfigSupported: async () =>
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
