import { describe, expect, test } from 'vitest';
import {
    createFakeAudioData,
    createFakeStage,
    createFakeStreamEnv
} from '../../test/fakeStreamScope';
import { createMstgAudioSink } from '../audioMstgSink';
import { flush } from './audio.helpers';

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

    test('streams AudioData clones to MSTG, enforces in-flight/desiredSize backpressure, wall-clock drift shedding and cleans up on destroy', async () => {
        const env = createFakeStreamEnv({ mstgDeferWrites: true });
        const stage = createFakeStage();
        const sink = createMstgAudioSink(env.scope, stage.port);
        const gen = env.mstgGenerators[0];

        expect(Object.isFrozen(sink)).toBe(true);
        expect(sink.mode).toBe('mstg');
        expect(sink.outputLatencyMs()).toBeNull();
        expect(gen?.kind).toBe('audio');
        expect(stage.audioHandles).toHaveLength(1);
        expect(stage.audioHandles[0]?.playCalls()).toBe(1);

        // MAX_MSTG_IN_FLIGHT_WRITES = 2: 3rd concurrent play drops cleanly.
        sink.play(createFakeAudioData(0, { duration: 20_000 }));
        sink.play(createFakeAudioData(20_000, { duration: 20_000 }));
        sink.play(createFakeAudioData(40_000, { duration: 20_000 }));

        expect(gen?.written).toHaveLength(2);
        expect(sink.droppedCount()).toBe(1);

        gen?.resolveWrites();
        await flush();

        // Lead cap (45 ms): writtenDurationMs=40, elapsed=0 -> +20ms exceeds 45ms so it drops.
        sink.play(createFakeAudioData(60_000, { duration: 20_000 }));
        expect(gen?.written).toHaveLength(2);
        expect(sink.droppedCount()).toBe(2);

        // Advance wall clock 20 ms (elapsed=20, max=65): +20ms fits (60 <= 65).
        // Also exercise duration=0 fallback to numberOfFrames / sampleRate.
        env.advanceTime(20);
        sink.play(
            createFakeAudioData(80_000, {
                duration: 0,
                numberOfFrames: 960,
                sampleRate: 48_000
            })
        );
        expect(gen?.written).toHaveLength(3);
        gen?.resolveWrites();
        await flush();

        // desiredSize <= 0 drops cleanly; null, NaN and > 0 allow writes.
        gen?.setDesiredSize(0);
        sink.play(createFakeAudioData(100_000, { duration: 10_000 }));
        gen?.setDesiredSize(-1);
        sink.play(createFakeAudioData(110_000, { duration: 10_000 }));
        expect(gen?.written).toHaveLength(3);
        expect(sink.droppedCount()).toBe(4);

        gen?.setDesiredSize(null);
        sink.play(
            createFakeAudioData(120_000, {
                duration: 0,
                numberOfFrames: 0,
                sampleRate: 48_000
            })
        );
        gen?.setDesiredSize(Number.NaN);
        sink.play(
            createFakeAudioData(120_000, {
                duration: Number.NaN,
                numberOfFrames: 0,
                sampleRate: 0
            })
        );
        expect(gen?.written).toHaveLength(5);
        gen?.resolveWrites();
        await flush();

        // Idle/underflow gap (> 40 ms): elapsed=150, written=60 < 150-40=110 -> re-anchors!
        // A burst right after the gap is still capped at 45 ms (only 2x 20ms frames fit).
        gen?.setDesiredSize(1);
        env.advanceTime(130);
        sink.play(createFakeAudioData(200_000, { duration: 20_000 }));
        sink.play(createFakeAudioData(220_000, { duration: 20_000 }));
        gen?.resolveWrites();
        await flush();
        sink.play(createFakeAudioData(240_000, { duration: 20_000 }));

        expect(gen?.written).toHaveLength(7);
        expect(sink.droppedCount()).toBe(5);

        sink.destroy();
        sink.destroy();
        sink.play(createFakeAudioData(260_000));
        expect(gen?.written).toHaveLength(7);
        expect(gen?.stopped()).toBe(true);
        expect(gen?.writerClosed()).toBe(true);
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

    test('does not wedge in-flight writes when AudioData.clone() throws synchronously', async () => {
        const env = createFakeStreamEnv();
        const stage = createFakeStage();
        const sink = createMstgAudioSink(env.scope, stage.port);
        const gen = env.mstgGenerators[0];
        const broken = {
            ...createFakeAudioData(0, { duration: 10_000 }),
            clone: (): never => {
                throw new Error('AudioData closed');
            }
        };

        for (let attempt = 0; attempt < 3; attempt += 1) {
            expect(() => {
                sink.play(broken);
            }).toThrow('AudioData closed');
        }

        const healthy = createFakeAudioData(10_000, { duration: 10_000 });

        sink.play(healthy);
        await flush();
        expect(gen?.written).toHaveLength(1);
        sink.destroy();
    });
});
