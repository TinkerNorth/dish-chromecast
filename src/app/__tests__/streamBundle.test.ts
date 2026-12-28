// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';
import { createFakeTimers } from '../../test/fakes';
import { createFakeStreamEnv } from '../../test/fakeStreamScope';
import { streamBundle } from '../streamBundle';

beforeEach(() => {
    document.body.replaceChildren();

    const stage = document.createElement('div');
    const overlay = document.createElement('div');

    stage.id = 'streamStage';
    overlay.id = 'streamOverlay';
    document.body.append(stage, overlay);
});

describe('streamBundle', () => {
    test('constructs the stream engine and HUD wired to scope performance clock and document', async () => {
        const env = createFakeStreamEnv();
        const timers = createFakeTimers();
        const engine = streamBundle.createEngine(env.scope, document);
        const hud = streamBundle.createHud(
            env.scope,
            document,
            engine,
            timers.port
        );

        await expect(engine.getMetrics()).resolves.toMatchObject({
            state: 'idle'
        });

        hud.start('pinned', () => true);
        await Promise.resolve();
        await Promise.resolve();
        expect(document.getElementById('streamOverlay')?.hidden).toBe(false);

        hud.stop();
        engine.stop();
    });
});
