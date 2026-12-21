import { describe, expect, test } from 'vitest';
import {
    createFakeStage,
    createFakeStreamEnv
} from '../../test/fakeStreamScope';
import { createAudioSink } from '../audioSinks';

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
