import { describe, expect, test } from 'vitest';
import {
    createFakeStage,
    createFakeStreamEnv,
    createFakeVideoFrame,
    createFakeWebGl2
} from '../../test/fakeStreamScope';
import { createWebCodecsRenderer } from '../renderers';

describe('createWebCodecsRenderer', () => {
    test('creates and destroys 2d renderer and rejects unavailable 2d context', () => {
        const env = createFakeStreamEnv();
        const stage = createFakeStage();
        const renderer = createWebCodecsRenderer('2d', env.scope, stage.port);

        expect(Object.isFrozen(renderer)).toBe(true);
        expect(renderer.kind).toBe('2d');

        const frame1 = createFakeVideoFrame(1, 1280, 720);
        const frame2 = createFakeVideoFrame(2, 1280, 720);
        const zeroFrame = createFakeVideoFrame(3, 0, 720);

        renderer.render(zeroFrame);
        renderer.render(frame1);
        renderer.render(frame2);
        expect(stage.drawnFrames).toHaveLength(2);

        renderer.destroy();
        expect(stage.surfaceUnmounts()).toBe(1);

        const noCtxStage = createFakeStage({ canvasContext: () => null });

        expect(() =>
            createWebCodecsRenderer('2d', env.scope, noCtxStage.port)
        ).toThrow(
            expect.objectContaining({
                message: '2D unavailable',
                name: 'NotSupportedError'
            })
        );
        expect(noCtxStage.surfaceUnmounts()).toBe(1);
    });

    test('creates webgl2 renderer, handles shader/link failures and loses context on destroy', () => {
        const env = createFakeStreamEnv();
        const glBundle = createFakeWebGl2();
        const stage = createFakeStage({
            canvasContext: (id) => (id === 'webgl2' ? glBundle.gl : null)
        });
        const renderer = createWebCodecsRenderer(
            'webgl2',
            env.scope,
            stage.port
        );

        expect(renderer.kind).toBe('webgl2');
        renderer.render(createFakeVideoFrame(0, 0, 0));
        renderer.render(createFakeVideoFrame(1, 1920, 1080));
        renderer.render(createFakeVideoFrame(2, 1920, 1080));
        expect(glBundle.ops).toContain('viewport:1920x1080');
        expect(glBundle.ops).toContain('texImage2D');
        expect(glBundle.ops).toContain('drawArrays');

        // Transition 1080p -> 1440p -> 4K and verify zero leaked textures.
        renderer.render(
            createFakeVideoFrame(3, 2560, 1440, {
                codedHeight: 1440,
                codedWidth: 2560
            })
        );
        renderer.render(
            createFakeVideoFrame(4, 3840, 2160, {
                codedHeight: 2160,
                codedWidth: 3840
            })
        );
        expect(glBundle.ops).toContain('viewport:2560x1440');
        expect(glBundle.ops).toContain('viewport:3840x2160');

        renderer.destroy();
        expect(glBundle.ops).toContain('deleteTexture');
        expect(glBundle.ops).toContain('deleteVertexArray');
        expect(glBundle.ops).toContain('deleteProgram');
        expect(
            glBundle.ops.filter((op) => op === 'deleteTexture')
        ).toHaveLength(3);
        expect(
            glBundle.ops.filter((op) => op === 'createTexture')
        ).toHaveLength(3);
        expect(glBundle.lostCount()).toBe(1);
        expect(stage.surfaceUnmounts()).toBe(1);

        const missingStage = createFakeStage({ canvasContext: () => null });

        expect(() =>
            createWebCodecsRenderer('webgl2', env.scope, missingStage.port)
        ).toThrow(
            expect.objectContaining({
                message: 'WebGL2 unavailable',
                name: 'NotSupportedError'
            })
        );

        const vertFail = createFakeWebGl2({ failVertex: true });
        const vertStage = createFakeStage({ canvasContext: () => vertFail.gl });

        expect(() =>
            createWebCodecsRenderer('webgl2', env.scope, vertStage.port)
        ).toThrow('shader: compile failed');
        expect(vertFail.lostCount()).toBe(1);

        const fragFail = createFakeWebGl2({
            failFragment: true,
            nullInfoLog: true
        });
        const fragStage = createFakeStage({ canvasContext: () => fragFail.gl });

        expect(() =>
            createWebCodecsRenderer('webgl2', env.scope, fragStage.port)
        ).toThrow('shader: unknown');

        const linkFail = createFakeWebGl2({ failLink: true });
        const linkStage = createFakeStage({ canvasContext: () => linkFail.gl });

        expect(() =>
            createWebCodecsRenderer('webgl2', env.scope, linkStage.port)
        ).toThrow('program: link failed');

        const linkFailNull = createFakeWebGl2({
            failLink: true,
            nullInfoLog: true
        });
        const linkNullStage = createFakeStage({
            canvasContext: () => linkFailNull.gl
        });

        expect(() =>
            createWebCodecsRenderer('webgl2', env.scope, linkNullStage.port)
        ).toThrow('program: unknown');
    });

    test('creates mstg renderer, enforces bounded writes and desiredSize, reports playback quality and cleans up cleanly', async () => {
        const noMstg = createFakeStreamEnv({ noMstg: true });
        const noMediaStream = createFakeStreamEnv({ noMediaStream: true });
        const stage = createFakeStage();

        expect(() =>
            createWebCodecsRenderer('mstg', noMstg.scope, stage.port)
        ).toThrow(
            expect.objectContaining({
                message: 'MSTG unavailable',
                name: 'NotSupportedError'
            })
        );
        expect(() =>
            createWebCodecsRenderer('mstg', noMediaStream.scope, stage.port)
        ).toThrow(
            expect.objectContaining({
                message: 'MSTG unavailable',
                name: 'NotSupportedError'
            })
        );

        const env = createFakeStreamEnv({ mstgDeferWrites: true });
        const renderer = createWebCodecsRenderer('mstg', env.scope, stage.port);
        const gen = env.mstgGenerators[0];

        expect(renderer.kind).toBe('mstg');
        expect(renderer.droppedCount?.()).toBe(0);
        expect(renderer.getPlaybackQuality?.()).toBeNull();

        stage.setPlaybackQuality({
            droppedVideoFrames: 3,
            totalVideoFrames: 120
        });
        expect(renderer.getPlaybackQuality?.()).toEqual({
            droppedVideoFrames: 3,
            totalVideoFrames: 120
        });

        // In-flight write cap = 2: first two write, third drops cleanly without cloning.
        const droppedInFlight = createFakeVideoFrame(3);

        renderer.render(createFakeVideoFrame(1));
        renderer.render(createFakeVideoFrame(2));
        renderer.render(droppedInFlight);
        expect(gen?.written).toHaveLength(2);
        expect(droppedInFlight.clones).toHaveLength(0);
        expect(renderer.droppedCount?.()).toBe(1);

        gen?.resolveWrites();
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });

        // desiredSize <= 0 drops without cloning or writing; null, NaN and > 0 allow writes.
        const droppedDesiredZero = createFakeVideoFrame(4);

        gen?.setDesiredSize(0);
        renderer.render(droppedDesiredZero);
        gen?.setDesiredSize(-1);
        renderer.render(createFakeVideoFrame(5));
        expect(gen?.written).toHaveLength(2);
        expect(droppedDesiredZero.clones).toHaveLength(0);
        expect(renderer.droppedCount?.()).toBe(3);

        gen?.setDesiredSize(null);
        renderer.render(createFakeVideoFrame(6));
        gen?.setDesiredSize(Number.NaN);
        renderer.render(createFakeVideoFrame(7));
        expect(gen?.written).toHaveLength(4);

        gen?.resolveWrites();
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });

        gen?.setDesiredSize(2);
        renderer.render(createFakeVideoFrame(8));
        expect(gen?.written).toHaveLength(5);

        renderer.destroy();
        renderer.destroy();

        const afterDestroy = createFakeVideoFrame(9);

        renderer.render(afterDestroy);
        expect(afterDestroy.clones).toHaveLength(0);
        expect(gen?.written).toHaveLength(5);
        expect(gen?.stopped()).toBe(true);
        expect(gen?.writerClosed()).toBe(true);
        expect(stage.pauseCalls()).toBe(1);

        const failEnv = createFakeStreamEnv({
            mstgCloseThrows: true,
            mstgWriteThrows: true
        });
        const failStage = createFakeStage();
        const failRenderer = createWebCodecsRenderer(
            'mstg',
            failEnv.scope,
            failStage.port
        );
        const failFrame = createFakeVideoFrame(2);

        failRenderer.render(failFrame);
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(failFrame.clones[0]?.closedCount()).toBe(1);
        expect(failRenderer.droppedCount?.()).toBe(1);
        failRenderer.destroy();
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(failStage.surfaceUnmounts()).toBe(1);
    });

    test('resolves auto renderer in order mstg -> webgl2 -> 2d when earlier backends are unavailable or throw', () => {
        const glBundle = createFakeWebGl2();
        const webglStage = createFakeStage({
            canvasContext: (id) => (id === 'webgl2' ? glBundle.gl : null)
        });
        const fullEnv = createFakeStreamEnv();
        const autoMstg = createWebCodecsRenderer(
            'auto',
            fullEnv.scope,
            webglStage.port
        );

        expect(autoMstg.kind).toBe('mstg');
        autoMstg.destroy();

        const noMstgEnv = createFakeStreamEnv({ noMstg: true });
        const autoNoMstgGl = createWebCodecsRenderer(
            'auto',
            noMstgEnv.scope,
            webglStage.port
        );

        expect(autoNoMstgGl.kind).toBe('webgl2');
        autoNoMstgGl.destroy();

        const noMediaStreamEnv = createFakeStreamEnv({ noMediaStream: true });
        const autoNoStreamGl = createWebCodecsRenderer(
            'auto',
            noMediaStreamEnv.scope,
            webglStage.port
        );

        expect(autoNoStreamGl.kind).toBe('webgl2');
        autoNoStreamGl.destroy();

        const throwingMstgEnv = createFakeStreamEnv({
            videoMstgCtorThrows: true
        });
        const autoThrowingMstgGl = createWebCodecsRenderer(
            'auto',
            throwingMstgEnv.scope,
            webglStage.port
        );

        expect(autoThrowingMstgGl.kind).toBe('webgl2');
        autoThrowingMstgGl.destroy();

        const fallbackStage = createFakeStage();
        const auto2d = createWebCodecsRenderer(
            'auto',
            throwingMstgEnv.scope,
            fallbackStage.port
        );

        expect(auto2d.kind).toBe('2d');
        auto2d.destroy();
    });

    test('surfaces mstg video.play() rejections to onPlayError while active and ignores them after destroy or without a callback', async () => {
        const errors: unknown[] = [];
        const autoplayErr = new Error('autoplay blocked');
        const env = createFakeStreamEnv();
        const stage = createFakeStage({
            play: async () => Promise.reject(autoplayErr)
        });
        const renderer = createWebCodecsRenderer(
            'mstg',
            env.scope,
            stage.port,
            (reason) => {
                errors.push(reason);
            }
        );

        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(errors).toEqual([autoplayErr]);
        renderer.destroy();

        // Without onPlayError callback, a rejection is caught cleanly without escaping.
        const noCbRenderer = createWebCodecsRenderer(
            'mstg',
            createFakeStreamEnv().scope,
            stage.port
        );

        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        noCbRenderer.destroy();

        // Rejecting after destroy() does not invoke onPlayError.
        const rejectHolder: { reject: ((reason: unknown) => void) | null } = {
            reject: null
        };
        const lateErrors: unknown[] = [];
        const lateStage = createFakeStage({
            play: async () =>
                new Promise<void>((_resolve, reject) => {
                    rejectHolder.reject = reject;
                })
        });
        const lateRenderer = createWebCodecsRenderer(
            'mstg',
            createFakeStreamEnv().scope,
            lateStage.port,
            (reason) => {
                lateErrors.push(reason);
            }
        );

        lateRenderer.destroy();
        rejectHolder.reject?.(new Error('late reject'));
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(lateErrors).toEqual([]);
    });
});
