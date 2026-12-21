import { describe, expect, test } from 'vitest';
import {
    createFakeAudioData,
    createFakeStreamEnv
} from '../../test/fakeStreamScope';
import { createWebAudioSink } from '../webAudioSink';
import { flush } from './audio.helpers';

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
