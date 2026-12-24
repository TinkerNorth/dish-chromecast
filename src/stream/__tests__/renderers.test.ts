import { describe, expect, test } from 'vitest';
import {
    createFakeStage,
    createFakeStreamEnv,
    createFakeVideoFrame,
    createFakeWebGl2,
    createFakeWebGpu
} from '../../test/fakeStreamScope';
import { createWebCodecsRenderer } from '../renderers';

describe('createWebCodecsRenderer', () => {
    test('creates and destroys 2d renderer and rejects unavailable 2d context', async () => {
        const env = createFakeStreamEnv();
        const stage = createFakeStage();
        const renderer = await createWebCodecsRenderer(
            '2d',
            env.scope,
            stage.port,
            null
        );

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

        await expect(
            createWebCodecsRenderer('2d', env.scope, noCtxStage.port, null)
        ).rejects.toMatchObject({
            message: '2D canvas context unavailable',
            name: 'NotSupportedError'
        });
        expect(noCtxStage.surfaceUnmounts()).toBe(1);
    });

    test('creates webgl2 renderer, handles shader/link failures and loses context on destroy', async () => {
        const env = createFakeStreamEnv();
        const glBundle = createFakeWebGl2();
        const stage = createFakeStage({
            canvasContext: (id) => (id === 'webgl2' ? glBundle.gl : null)
        });
        const renderer = await createWebCodecsRenderer(
            'webgl2',
            env.scope,
            stage.port,
            null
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

        await expect(
            createWebCodecsRenderer(
                'webgl2',
                env.scope,
                missingStage.port,
                null
            )
        ).rejects.toMatchObject({
            message: 'WebGL2 context unavailable',
            name: 'NotSupportedError'
        });

        const vertFail = createFakeWebGl2({ failVertex: true });
        const vertStage = createFakeStage({ canvasContext: () => vertFail.gl });

        await expect(
            createWebCodecsRenderer('webgl2', env.scope, vertStage.port, null)
        ).rejects.toThrow('Shader compile error: compile failed');
        expect(vertFail.lostCount()).toBe(1);

        const fragFail = createFakeWebGl2({
            failFragment: true,
            nullInfoLog: true
        });
        const fragStage = createFakeStage({ canvasContext: () => fragFail.gl });

        await expect(
            createWebCodecsRenderer('webgl2', env.scope, fragStage.port, null)
        ).rejects.toThrow('Shader compile error: unknown shader error');

        const linkFail = createFakeWebGl2({ failLink: true });
        const linkStage = createFakeStage({ canvasContext: () => linkFail.gl });

        await expect(
            createWebCodecsRenderer('webgl2', env.scope, linkStage.port, null)
        ).rejects.toThrow('Program link error: link failed');

        const linkFailNull = createFakeWebGl2({
            failLink: true,
            nullInfoLog: true
        });
        const linkNullStage = createFakeStage({
            canvasContext: () => linkFailNull.gl
        });

        await expect(
            createWebCodecsRenderer(
                'webgl2',
                env.scope,
                linkNullStage.port,
                null
            )
        ).rejects.toThrow('Program link error: unknown link error');
    });

    test('creates webgpu renderer, handles missing API/adapter/context and destroys cleanly', async () => {
        const noGpuEnv = createFakeStreamEnv();
        const stage = createFakeStage();

        await expect(
            createWebCodecsRenderer('webgpu', noGpuEnv.scope, stage.port, null)
        ).rejects.toMatchObject({
            message: 'navigator.gpu unavailable',
            name: 'NotSupportedError'
        });

        const nullAdapterEnv = createFakeStreamEnv({
            gpu: {
                getPreferredCanvasFormat: () => 'bgra8unorm',
                requestAdapter: async () => Promise.resolve(null)
            }
        });

        await expect(
            createWebCodecsRenderer(
                'webgpu',
                nullAdapterEnv.scope,
                stage.port,
                null
            )
        ).rejects.toMatchObject({
            message: 'WebGPU adapter unavailable',
            name: 'NotSupportedError'
        });

        const gpuNoCtx = createFakeWebGpu();
        const noCtxEnv = createFakeStreamEnv({
            gpu: {
                getPreferredCanvasFormat: () => 'bgra8unorm',
                requestAdapter: async () => Promise.resolve(gpuNoCtx.adapter)
            }
        });
        const noCtxStage = createFakeStage({ canvasContext: () => null });

        await expect(
            createWebCodecsRenderer(
                'webgpu',
                noCtxEnv.scope,
                noCtxStage.port,
                null
            )
        ).rejects.toMatchObject({
            message: 'WebGPU canvas context unavailable',
            name: 'NotSupportedError'
        });
        expect(gpuNoCtx.destroyedCount()).toBe(1);
        expect(noCtxStage.surfaceUnmounts()).toBe(1);

        const gpuBundle = createFakeWebGpu(true);
        const validEnv = createFakeStreamEnv({
            gpu: {
                getPreferredCanvasFormat: () => 'bgra8unorm',
                requestAdapter: async () => Promise.resolve(gpuBundle.adapter)
            }
        });
        const validStage = createFakeStage({
            canvasContext: (id) => (id === 'webgpu' ? gpuBundle.context : null)
        });
        const renderer = await createWebCodecsRenderer(
            'webgpu',
            validEnv.scope,
            validStage.port,
            null
        );

        expect(renderer.kind).toBe('webgpu');
        expect(renderer.webgpuAdapter?.available).toBe(true);
        renderer.render(createFakeVideoFrame(0, 1920, 0));
        renderer.render(createFakeVideoFrame(1, 1920, 1080));
        renderer.render(createFakeVideoFrame(2, 1920, 1080));
        renderer.render(createFakeVideoFrame(3, 3840, 2160));
        expect(gpuBundle.ops).toContain('importExternalTexture');
        expect(gpuBundle.ops).toContain('submit');
        expect(gpuBundle.ops.filter((op) => op === 'configure')).toHaveLength(
            3
        );

        renderer.destroy();
        expect(gpuBundle.unconfiguredCount()).toBe(1);
        expect(gpuBundle.destroyedCount()).toBe(1);
        expect(validStage.surfaceUnmounts()).toBe(1);

        const gpuNoUnconfig = createFakeWebGpu(false);
        const noUnconfigEnv = createFakeStreamEnv({
            gpu: {
                getPreferredCanvasFormat: () => 'bgra8unorm',
                requestAdapter: async () =>
                    Promise.resolve(gpuNoUnconfig.adapter)
            }
        });
        const noUnconfigStage = createFakeStage({
            canvasContext: () => gpuNoUnconfig.context
        });
        const noUnconfigRenderer = await createWebCodecsRenderer(
            'webgpu',
            noUnconfigEnv.scope,
            noUnconfigStage.port,
            null
        );

        noUnconfigRenderer.destroy();
        expect(gpuNoUnconfig.destroyedCount()).toBe(1);
    });

    test('creates mstg renderer, enforces bounded writes and desiredSize, reports playback quality and cleans up cleanly', async () => {
        const noMstg = createFakeStreamEnv({ noMstg: true });
        const noMediaStream = createFakeStreamEnv({ noMediaStream: true });
        const stage = createFakeStage();

        await expect(
            createWebCodecsRenderer('mstg', noMstg.scope, stage.port, null)
        ).rejects.toMatchObject({
            message: 'MediaStreamTrackGenerator unavailable',
            name: 'NotSupportedError'
        });
        await expect(
            createWebCodecsRenderer(
                'mstg',
                noMediaStream.scope,
                stage.port,
                null
            )
        ).rejects.toMatchObject({
            message: 'MediaStreamTrackGenerator unavailable',
            name: 'NotSupportedError'
        });

        const env = createFakeStreamEnv({ mstgDeferWrites: true });
        const renderer = await createWebCodecsRenderer(
            'mstg',
            env.scope,
            stage.port,
            null
        );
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
        const failRenderer = await createWebCodecsRenderer(
            'mstg',
            failEnv.scope,
            failStage.port,
            null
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

    test('resolves auto renderer in order mstg -> webgl2 -> 2d when earlier backends are unavailable or throw', async () => {
        const glBundle = createFakeWebGl2();
        const webglStage = createFakeStage({
            canvasContext: (id) => (id === 'webgl2' ? glBundle.gl : null)
        });
        const fullEnv = createFakeStreamEnv();
        const autoMstg = await createWebCodecsRenderer(
            'auto',
            fullEnv.scope,
            webglStage.port,
            null
        );

        expect(autoMstg.kind).toBe('mstg');
        autoMstg.destroy();

        const noMstgEnv = createFakeStreamEnv({ noMstg: true });
        const autoNoMstgGl = await createWebCodecsRenderer(
            'auto',
            noMstgEnv.scope,
            webglStage.port,
            null
        );

        expect(autoNoMstgGl.kind).toBe('webgl2');
        autoNoMstgGl.destroy();

        const noMediaStreamEnv = createFakeStreamEnv({ noMediaStream: true });
        const autoNoStreamGl = await createWebCodecsRenderer(
            'auto',
            noMediaStreamEnv.scope,
            webglStage.port,
            null
        );

        expect(autoNoStreamGl.kind).toBe('webgl2');
        autoNoStreamGl.destroy();

        const throwingMstgEnv = createFakeStreamEnv({
            videoMstgCtorThrows: true
        });
        const autoThrowingMstgGl = await createWebCodecsRenderer(
            'auto',
            throwingMstgEnv.scope,
            webglStage.port,
            null
        );

        expect(autoThrowingMstgGl.kind).toBe('webgl2');
        autoThrowingMstgGl.destroy();

        const fallbackStage = createFakeStage();
        const auto2d = await createWebCodecsRenderer(
            'auto',
            throwingMstgEnv.scope,
            fallbackStage.port,
            null
        );

        expect(auto2d.kind).toBe('2d');
        auto2d.destroy();
    });
});
