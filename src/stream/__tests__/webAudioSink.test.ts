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

        const suspendedDrop = createFakeAudioData(0, {
            numberOfChannels: 2,
            numberOfFrames: 960,
            sampleRate: 48_000
        });

        // First packet on a suspended context triggers one guarded resume() and drops without queuing.
        sink.play(suspendedDrop);
        await flush();

        expect(ctx?.resumeCalls()).toBe(1);
        expect(ctx?.createdBuffers).toHaveLength(0);
        expect(ctx?.sources).toHaveLength(0);
        expect(sink.droppedCount()).toBe(1);

        const badChannels = createFakeAudioData(0, { numberOfChannels: 0 });
        const badFrames = createFakeAudioData(0, { numberOfFrames: 0 });
        const badRate = createFakeAudioData(0, { sampleRate: 0 });

        sink.play(badChannels);
        sink.play(badFrames);
        sink.play(badRate);
        expect(sink.droppedCount()).toBe(4);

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
        const suspendedEnv = createFakeStreamEnv({
            audioContextInitialState: 'suspended',
            audioContextResumeThrows: true
        });
        const suspendedSink = createWebAudioSink(suspendedEnv.scope);
        const suspendedCtx = suspendedEnv.audioContexts[0];

        // While suspended and resume() rejects, packets drop without queuing and resuming resets for retry.
        suspendedSink.play(createFakeAudioData(0));
        await flush();
        suspendedSink.play(createFakeAudioData(20_000));
        await flush();
        expect(suspendedCtx?.resumeCalls()).toBe(2);
        expect(suspendedCtx?.sources).toHaveLength(0);
        expect(suspendedSink.droppedCount()).toBe(2);
        suspendedSink.destroy();

        const env = createFakeStreamEnv({
            audioContextCloseThrows: true,
            audioContextDestinationThrows: true,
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

        expect(sink.droppedCount()).toBe(2);

        const capEnv = createFakeStreamEnv();
        const capSink = createWebAudioSink(capEnv.scope);
        const capCtx = capEnv.audioContexts[0];

        capCtx?.setCurrentTime(0);

        // Every 5 ms packet plays immediately without batching delay, and the 17th concurrent
        // live source is dropped at WEBAUDIO_MAX_ACTIVE_SOURCES (16) before acquiring a buffer.
        for (let idx = 0; idx < 17; idx += 1) {
            capSink.play(
                createFakeAudioData(idx * 5000, {
                    numberOfFrames: 240,
                    sampleRate: 48_000
                })
            );
        }

        expect(capCtx?.sources).toHaveLength(16);
        expect(capCtx?.createdBuffers).toHaveLength(16);
        expect(capSink.droppedCount()).toBe(1);

        // When cushion stays low (advancing currentTime near nextPlayTime), each packet flushes
        // and the 17th concurrent live source is dropped at WEBAUDIO_MAX_ACTIVE_SOURCES (16).
        const maxEnv = createFakeStreamEnv();
        const maxSink = createWebAudioSink(maxEnv.scope);
        const maxCtx = maxEnv.audioContexts[0];

        for (let idx = 0; idx < 17; idx += 1) {
            maxCtx?.setCurrentTime(idx * 0.02);
            maxSink.play(
                createFakeAudioData(idx * 20_000, {
                    numberOfFrames: 960,
                    sampleRate: 48_000
                })
            );
        }

        expect(maxCtx?.sources).toHaveLength(16);
        expect(maxSink.droppedCount()).toBe(1);

        ctx?.sources[0]?.emitEnded();
        sink.destroy();
        capSink.destroy();
        maxSink.destroy();
        await flush();

        expect(ctx?.closeCalls()).toBe(1);
    });

    test('drops lead-ceiling packets without rewinding nextPlayTime onto active sources and only resets when idle', () => {
        const env = createFakeStreamEnv();
        const sink = createWebAudioSink(env.scope);
        const ctx = env.audioContexts[0];

        ctx?.setCurrentTime(0);

        // Schedule 5 x 20ms packets: 0.025..0.105, leaving nextPlayTime = 0.125 (> 0 + 0.12).
        for (let idx = 0; idx < 5; idx += 1) {
            sink.play(
                createFakeAudioData(idx * 20_000, {
                    numberOfFrames: 960,
                    sampleRate: 48_000
                })
            );
        }

        expect(ctx?.sources).toHaveLength(5);
        expect(sink.droppedCount()).toBe(0);

        // 6th packet hits the lead ceiling while 5 sources are active: dropped WITHOUT rewinding nextPlayTime.
        sink.play(
            createFakeAudioData(100_000, {
                numberOfFrames: 960,
                sampleRate: 48_000
            })
        );
        expect(ctx?.sources).toHaveLength(5);
        expect(sink.droppedCount()).toBe(1);

        // Advance currentTime so nextPlayTime <= 0.01 + 0.12: next packet schedules strictly at
        // the prior source's end time (no overlap), slightly earlier than 0.125 because the PI
        // clock-drift servo sped up playbackRate within +0.5% to pull lead back toward 25 ms.
        ctx?.setCurrentTime(0.01);
        sink.play(
            createFakeAudioData(120_000, {
                numberOfFrames: 960,
                sampleRate: 48_000
            })
        );
        expect(ctx?.sources).toHaveLength(6);

        const sixthStart = ctx?.sources[5]?.startedAt[0] ?? 0;

        expect(sixthStart).toBeGreaterThan(0.124);
        expect(sixthStart).toBeLessThan(0.125);
        expect(ctx?.sources[4]?.playbackRate()).toBeGreaterThan(1);
        expect(ctx?.sources[4]?.playbackRate()).toBeLessThanOrEqual(1.005);

        // Now nextPlayTime is 0.145 (> 0.01 + 0.12). End all active sources so active.size === 0.
        for (const source of ctx?.sources ?? []) {
            source.emitEnded();
        }

        // With no active sources, a lead-ceiling drop cleanly resets nextPlayTime to now + target lead (0.035).
        sink.play(
            createFakeAudioData(140_000, {
                numberOfFrames: 960,
                sampleRate: 48_000
            })
        );
        expect(sink.droppedCount()).toBe(2);

        sink.play(
            createFakeAudioData(160_000, {
                numberOfFrames: 960,
                sampleRate: 48_000
            })
        );
        expect(ctx?.sources).toHaveLength(7);
        expect(ctx?.sources[6]?.startedAt[0]).toBeCloseTo(0.035, 6);

        sink.destroy();
    });

    test('guards suspended AudioContext.resume() in flight across 200 packets without queuing, then pools AudioBuffers with a shared onended handler', async () => {
        const env = createFakeStreamEnv({
            audioContextDeferResume: true,
            audioContextInitialState: 'suspended'
        });
        const sink = createWebAudioSink(env.scope);
        const ctx = env.audioContexts[0];

        ctx?.setCurrentTime(0);

        for (let idx = 0; idx < 200; idx += 1) {
            sink.play(
                createFakeAudioData(idx * 20_000, {
                    numberOfChannels: 2,
                    numberOfFrames: 960,
                    sampleRate: 48_000
                })
            );
        }

        // Only a single resume() call may be in flight while autoplay-suspended, and zero sources queue against frozen currentTime === 0.
        expect(ctx?.resumeCalls()).toBe(1);
        expect(ctx?.createdBuffers).toHaveLength(0);
        expect(ctx?.sources).toHaveLength(0);
        expect(sink.droppedCount()).toBe(200);

        ctx?.resolveResume();
        await flush();

        // Steady-state running playback reuses one single AudioBuffer across 200 packets.
        for (let idx = 0; idx < 200; idx += 1) {
            ctx?.setCurrentTime(idx * 0.02);
            sink.play(
                createFakeAudioData((200 + idx) * 20_000, {
                    numberOfChannels: 2,
                    numberOfFrames: 960,
                    sampleRate: 48_000
                })
            );
            ctx?.sources[ctx.sources.length - 1]?.emitEnded();
        }

        expect(ctx?.resumeCalls()).toBe(1);
        expect(ctx?.createdBuffers).toHaveLength(1);
        expect(ctx?.sources[0]?.onended()).toBeNull();

        // Once running, further plays do not call resume() again and share one onended handler.
        ctx?.setCurrentTime(5);
        sink.play(
            createFakeAudioData(9_000_000, {
                numberOfChannels: 2,
                numberOfFrames: 960,
                sampleRate: 48_000
            })
        );
        sink.play(
            createFakeAudioData(9_020_000, {
                numberOfChannels: 2,
                numberOfFrames: 960,
                sampleRate: 48_000
            })
        );

        const lastTwo = ctx?.sources.slice(-2) ?? [];

        expect(lastTwo[0]?.onended()).toBe(lastTwo[1]?.onended());
        expect(typeof lastTwo[0]?.onended()).toBe('function');
        expect(ctx?.resumeCalls()).toBe(1);
        expect(ctx?.createdBuffers).toHaveLength(2);

        // Switching format clears the pool and ignores stale old-format buffers ending later.
        const oldSource = lastTwo[0];

        ctx?.setCurrentTime(10);
        sink.play(
            createFakeAudioData(10_000_000, {
                numberOfChannels: 6,
                numberOfFrames: 480,
                sampleRate: 48_000
            })
        );
        expect(ctx?.createdBuffers).toHaveLength(3);
        oldSource?.emitEnded();

        sink.play(
            createFakeAudioData(10_010_000, {
                numberOfChannels: 6,
                numberOfFrames: 480,
                sampleRate: 48_000
            })
        );
        expect(ctx?.createdBuffers).toHaveLength(4);

        // Ending a source after destroy never recycles into the pool.
        const activeSource = ctx?.sources[ctx.sources.length - 1];

        sink.destroy();
        activeSource?.emitEnded();
        expect(ctx?.closeCalls()).toBe(1);
    });

    test('applies smooth PI fractional playbackRate resampling (+/-0.5%) to eliminate clock-drift creep and underruns', () => {
        const posEnv = createFakeStreamEnv();
        const posSink = createWebAudioSink(posEnv.scope);
        const posCtx = posEnv.audioContexts[0];

        // Simulate +500 ppm sender clock fast relative to AudioContext over 200 x 20 ms packets:
        // packets arrive every 19.99 ms instead of 20.00 ms. Without drift servo lead would creep
        // unboundedly; with PI servo playbackRate increases within (1.0, 1.005] and zero packets drop.
        let maxRate = 1;

        for (let idx = 0; idx < 200; idx += 1) {
            const now = idx * 0.01999;

            posCtx?.setCurrentTime(now);
            posSink.play(
                createFakeAudioData(idx * 20_000, {
                    numberOfChannels: 2,
                    numberOfFrames: 960,
                    sampleRate: 48_000
                })
            );

            const src = posCtx?.sources[posCtx.sources.length - 1];

            if (src !== undefined) {
                maxRate = Math.max(maxRate, src.playbackRate());
                src.emitEnded();
            }
        }

        const lastPosStart =
            posCtx?.sources[posCtx.sources.length - 1]?.startedAt[0] ?? 0;
        const lastPosLead = lastPosStart - 199 * 0.01999;

        expect(posSink.droppedCount()).toBe(0);
        expect(maxRate).toBeGreaterThan(1.0002);
        expect(maxRate).toBeLessThanOrEqual(1.005);
        expect(lastPosLead).toBeLessThan(0.035);
        posSink.destroy();

        // Simulate -500 ppm slow sender clock: packets arrive every 20.01 ms. PI servo slows
        // playbackRate within [0.995, 1.0) so lead stays above the underrun threshold.
        const negEnv = createFakeStreamEnv();
        const negSink = createWebAudioSink(negEnv.scope);
        const negCtx = negEnv.audioContexts[0];
        let minRate = 1;

        for (let idx = 0; idx < 200; idx += 1) {
            const now = idx * 0.02001;

            negCtx?.setCurrentTime(now);
            negSink.play(
                createFakeAudioData(idx * 20_000, {
                    numberOfChannels: 2,
                    numberOfFrames: 960,
                    sampleRate: 48_000
                })
            );

            const src = negCtx?.sources[negCtx.sources.length - 1];

            if (src !== undefined) {
                minRate = Math.min(minRate, src.playbackRate());
                src.emitEnded();
            }
        }

        const lastNegStart =
            negCtx?.sources[negCtx.sources.length - 1]?.startedAt[0] ?? 0;
        const lastNegLead = lastNegStart - 199 * 0.02001;

        expect(negSink.droppedCount()).toBe(0);
        expect(minRate).toBeLessThan(0.9998);
        expect(minRate).toBeGreaterThanOrEqual(0.995);
        expect(lastNegLead).toBeGreaterThan(0.01);
        negSink.destroy();
    });

    test('plays 5 ms and 10 ms packets immediately with exact-sized buffers, direct channel copies and rate-accurate scheduling without double-dividing duration', () => {
        const env = createFakeStreamEnv();
        const sink = createWebAudioSink(env.scope);
        const ctx = env.audioContexts[0];

        ctx?.setCurrentTime(1.0);

        // Single 5 ms packet plays immediately with zero batching delay and zero trapped tail across silence.
        sink.play(
            createFakeAudioData(0, {
                numberOfChannels: 2,
                numberOfFrames: 240,
                sampleRate: 48_000
            })
        );
        expect(ctx?.sources).toHaveLength(1);
        expect(ctx?.createdBuffers[0]?.length).toBe(240);
        // Full exact-sized buffer uses single-arg start(when), never double-dividing duration by playbackRate.
        expect(ctx?.sources[0]?.startArgs[0]).toEqual([
            1.025,
            undefined,
            undefined
        ]);

        // Second 5 ms packet schedules immediately at 1.030 with PI rate > 1 and nextPlayTime += duration / rate.
        sink.play(
            createFakeAudioData(5000, {
                numberOfChannels: 2,
                numberOfFrames: 240,
                sampleRate: 48_000
            })
        );
        expect(ctx?.sources).toHaveLength(2);

        const secondRate = ctx?.sources[1]?.playbackRate() ?? 1;

        expect(secondRate).toBeGreaterThan(1);
        expect(ctx?.sources[1]?.startArgs[0]?.[0]).toBeCloseTo(1.03, 9);
        expect(ctx?.sources[1]?.startArgs[0]?.[1]).toBeUndefined();
        expect(ctx?.sources[1]?.startArgs[0]?.[2]).toBeUndefined();

        // Third packet starts at exact 1.030 + 0.005 / secondRate (never 0.005 / secondRate^2).
        sink.play(
            createFakeAudioData(10_000, {
                numberOfChannels: 2,
                numberOfFrames: 240,
                sampleRate: 48_000
            })
        );
        expect(ctx?.sources[2]?.startedAt[0]).toBeCloseTo(
            1.03 + 0.005 / secondRate,
            9
        );

        // Switching to 10 ms (480-frame) Opus packets reallocates exact 480-frame pooled buffers immediately.
        ctx?.setCurrentTime(2.0);
        sink.play(
            createFakeAudioData(20_000, {
                numberOfChannels: 2,
                numberOfFrames: 480,
                sampleRate: 48_000
            })
        );
        expect(ctx?.createdBuffers[ctx.createdBuffers.length - 1]?.length).toBe(
            480
        );
        expect(ctx?.sources[3]?.startedAt[0]).toBeCloseTo(2.025, 6);

        // Verify copyTo writes directly into the channel Float32Array without allocating a subarray.
        const targets: Float32Array[] = [];

        ctx?.sources[3]?.emitEnded();
        sink.play({
            ...createFakeAudioData(30_000, {
                numberOfChannels: 2,
                numberOfFrames: 480,
                sampleRate: 48_000
            }),
            copyTo: (dest): void => {
                targets.push(dest);
            }
        });
        expect(targets[0]).toBe(
            ctx?.createdBuffers[ctx.createdBuffers.length - 1]?.data[0]
        );
        expect(targets[1]).toBe(
            ctx?.createdBuffers[ctx.createdBuffers.length - 1]?.data[1]
        );

        sink.destroy();
    });
});
