import type { WebCodecsRenderRequest } from '../domain/protocol';
import {
    createMstgPump,
    isCanvas2dContext,
    isMediaStreamCtor,
    isMstgCtor,
    isWebGl2Context,
    releaseWebGl2Context,
    startVideoPlayback,
    stopMstgMedia,
    unsupportedError
} from './guards';
import type {
    StreamCanvasHandle,
    StreamFrameRenderer,
    StreamScope,
    StreamStagePort,
    StreamVideoFrameLike,
    StreamWebGl2ContextLike,
    VideoPlaybackQualityLike
} from './types';

const WEBGL2_VERT = `#version 300 es
out vec2 v;void main(){v=vec2(gl_VertexID&1,gl_VertexID>>1)*2.;gl_Position=vec4(v*2.-1.,0,1);v.y=1.-v.y;}`;

const WEBGL2_FRAG = `#version 300 es
precision mediump float;in vec2 v;uniform sampler2D u;out vec4 c;void main(){c=texture(u,v);}`;

/**
 * Compile one WebGL2 shader and throw with its info log on failure.
 * @param gl - Active WebGL2 context.
 * @param type - Shader stage constant.
 * @param source - GLSL ES 3.00 source.
 * @returns Compiled shader handle.
 */
function compileShader(
    gl: StreamWebGl2ContextLike,
    type: number,
    source: string
): unknown {
    const shader = gl.createShader(type);

    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
        const log = gl.getShaderInfoLog(shader) ?? 'unknown';

        gl.deleteShader(shader);
        throw new Error(`shader: ${log}`);
    }

    return shader;
}

/**
 * Compile and link the fullscreen-triangle WebGL2 shader program.
 * @param gl - Active WebGL2 context.
 * @returns Linked program handle.
 */
function createWebGl2Program(gl: StreamWebGl2ContextLike): unknown {
    const vertex = compileShader(gl, gl.VERTEX_SHADER, WEBGL2_VERT);
    let fragment: unknown;

    try {
        fragment = compileShader(gl, gl.FRAGMENT_SHADER, WEBGL2_FRAG);
    } catch (error) {
        gl.deleteShader(vertex);
        throw error;
    }

    const program = gl.createProgram();

    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);

    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
        const log = gl.getProgramInfoLog(program) ?? 'unknown';

        gl.deleteProgram(program);
        throw new Error(`program: ${log}`);
    }

    return program;
}

/**
 * Bind and configure a WebGL2 2D texture for linear clamped video frame uploads.
 * @param gl - Active WebGL2 context.
 * @param texture - Texture handle to bind and configure.
 */
function configureWebGl2Texture(
    gl: StreamWebGl2ContextLike,
    texture: unknown
): void {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
}

/**
 * Build a renderer on a fresh canvas, taking the canvas down when it cannot
 * be built: nothing else would.
 * @param stage - Stage container port.
 * @param build - Builds the renderer.
 * @returns The renderer.
 */
function onCanvas(
    stage: StreamStagePort,
    build: (canvas: StreamCanvasHandle) => StreamFrameRenderer
): StreamFrameRenderer {
    const canvas = stage.mountCanvas();

    try {
        return build(canvas);
    } catch (error) {
        canvas.unmount();
        throw error;
    }
}

/**
 * Shrink and remove a mounted canvas from the stage on teardown.
 * @param canvas - Mounted canvas handle.
 */
function unmountCanvas(canvas: StreamCanvasHandle): void {
    canvas.resize(0, 0);
    canvas.unmount();
}

/**
 * Create a size-tracking canvas updater shared by 2D and WebGL2 renderers:
 * ignores zero-sized frames and resizes only when dimensions change.
 * @param canvas - Mounted canvas handle.
 * @param onResize - Optional backend callback invoked after canvas.resize.
 * @returns Returns false when the frame has non-positive dimensions.
 */
function createCanvasSizer(
    canvas: StreamCanvasHandle,
    onResize?: (width: number, height: number) => void
): (frame: StreamVideoFrameLike) => boolean {
    let lastHeight = 0;
    let lastWidth = 0;

    return (frame: StreamVideoFrameLike): boolean => {
        const { displayHeight, displayWidth } = frame;

        if (displayWidth <= 0 || displayHeight <= 0) {
            return false;
        }

        if (lastWidth !== displayWidth || lastHeight !== displayHeight) {
            lastWidth = displayWidth;
            lastHeight = displayHeight;
            canvas.resize(displayWidth, displayHeight);

            if (onResize !== undefined) {
                onResize(displayWidth, displayHeight);
            }
        }

        return true;
    };
}

/**
 * Create a desynchronized 2D canvas VideoFrame renderer.
 * @param canvas - Mounted canvas.
 * @returns Frozen StreamFrameRenderer.
 */
function create2dRenderer(canvas: StreamCanvasHandle): StreamFrameRenderer {
    const rawContext = canvas.getContext('2d', {
        alpha: false,
        desynchronized: true
    });

    if (!isCanvas2dContext(rawContext)) {
        throw unsupportedError('2D unavailable');
    }

    const sizeCanvas = createCanvasSizer(canvas);
    let drawn = 0;

    return Object.freeze({
        destroy: (): void => {
            unmountCanvas(canvas);
        },
        drawnCount: (): number => drawn,
        kind: '2d',
        render: (frame: StreamVideoFrameLike): void => {
            if (!sizeCanvas(frame)) {
                return;
            }

            rawContext.drawImage(
                frame,
                0,
                0,
                frame.displayWidth,
                frame.displayHeight
            );
            drawn += 1;
        }
    });
}

/**
 * Create a desynchronized WebGL2 fullscreen-triangle VideoFrame renderer that
 * reallocates its texture cleanly on coded-dimension switches and releases GPU
 * resources plus WEBGL_lose_context on destroy.
 * @param canvas - Mounted canvas.
 * @returns Frozen StreamFrameRenderer.
 */
function createWebGl2Renderer(canvas: StreamCanvasHandle): StreamFrameRenderer {
    const rawGl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        desynchronized: true,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
        stencil: false
    });

    if (!isWebGl2Context(rawGl)) {
        throw unsupportedError('WebGL2 unavailable');
    }

    let program: unknown;

    try {
        program = createWebGl2Program(rawGl);
    } catch (error) {
        releaseWebGl2Context(rawGl);
        throw error;
    }

    const vao = rawGl.createVertexArray();
    const sizeCanvas = createCanvasSizer(canvas, (width, height) => {
        rawGl.viewport(0, 0, width, height);
    });
    let drawn = 0;
    let lastTexHeight = 0;
    let lastTexWidth = 0;
    let texture = rawGl.createTexture();

    rawGl.useProgram(program);
    rawGl.bindVertexArray(vao);
    configureWebGl2Texture(rawGl, texture);
    rawGl.uniform1i(rawGl.getUniformLocation(program, 'u'), 0);

    return Object.freeze({
        destroy: (): void => {
            rawGl.deleteTexture(texture);
            rawGl.deleteVertexArray(vao);
            rawGl.deleteProgram(program);
            releaseWebGl2Context(rawGl);
            unmountCanvas(canvas);
        },
        drawnCount: (): number => drawn,
        kind: 'webgl2',
        render: (frame: StreamVideoFrameLike): void => {
            if (!sizeCanvas(frame)) {
                return;
            }

            const texWidth = frame.codedWidth ?? frame.displayWidth;
            const texHeight = frame.codedHeight ?? frame.displayHeight;

            if (
                lastTexWidth !== 0 &&
                (texWidth !== lastTexWidth || texHeight !== lastTexHeight)
            ) {
                rawGl.deleteTexture(texture);
                texture = rawGl.createTexture();
                configureWebGl2Texture(rawGl, texture);
            }

            lastTexWidth = texWidth;
            lastTexHeight = texHeight;

            rawGl.texImage2D(
                rawGl.TEXTURE_2D,
                0,
                rawGl.RGBA,
                rawGl.RGBA,
                rawGl.UNSIGNED_BYTE,
                frame
            );
            rawGl.drawArrays(rawGl.TRIANGLES, 0, 3);

            // A lost context takes every call and draws nothing.
            if (!rawGl.isContextLost()) {
                drawn += 1;
            }
        }
    });
}

/**
 * Create a MediaStreamTrackGenerator renderer feeding a fullscreen video
 * element with bounded in-flight write backpressure, desiredSize gating and
 * playback quality telemetry so slow video sinks never exhaust hardware
 * VideoFrame surface pools.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param onPlayError - Optional callback invoked if video.play() rejects.
 * @returns Frozen StreamFrameRenderer.
 */
function createMstgRenderer(
    scope: StreamScope,
    stage: StreamStagePort,
    onPlayError?: (error: unknown) => void
): StreamFrameRenderer {
    if (
        !isMstgCtor(scope.MediaStreamTrackGenerator) ||
        !isMediaStreamCtor(scope.MediaStream)
    ) {
        throw unsupportedError('MSTG unavailable');
    }

    const generator = new scope.MediaStreamTrackGenerator({ kind: 'video' });
    const writer = generator.writable.getWriter();
    const pump = createMstgPump(writer);
    const stream = new scope.MediaStream([generator]);
    const video = stage.mountVideo(true);

    let destroyed = false;
    let hasPicture = false;

    video.setSrcObject(stream);
    void startVideoPlayback(video, () => destroyed, onPlayError);

    video.onFirstPicture(() => {
        hasPicture = true;
    });

    return Object.freeze({
        destroy: (): void => {
            if (destroyed) {
                return;
            }

            destroyed = true;
            stopMstgMedia(writer, generator, video);
        },
        drawnCount: (): number => {
            const written = pump.written();

            if (!hasPicture || written === 0) {
                return 0;
            }

            const quality = video.getPlaybackQuality();
            const total = quality === null ? 0 : quality.totalVideoFrames;

            return total > 0 ? total : written;
        },
        droppedCount: pump.dropped,
        getPlaybackQuality: (): VideoPlaybackQualityLike | null =>
            video.getPlaybackQuality(),
        kind: 'mstg',
        render: (frame: StreamVideoFrameLike): void => {
            if (!destroyed) {
                pump.push(frame);
            }
        }
    });
}

/**
 * Select the fastest available WebCodecs video frame renderer in priority
 * order: MSTG zero-copy hardware overlay, WebGL2, then 2D canvas.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param onPlayError - Optional callback invoked if MSTG video.play() rejects.
 * @returns Frozen StreamFrameRenderer.
 */
function createAutoRenderer(
    scope: StreamScope,
    stage: StreamStagePort,
    onPlayError?: (error: unknown) => void
): StreamFrameRenderer {
    try {
        return createMstgRenderer(scope, stage, onPlayError);
    } catch {
        // Fall through to WebGL2 when video MSTG is unavailable or fails.
    }

    try {
        return onCanvas(stage, createWebGl2Renderer);
    } catch {
        return onCanvas(stage, create2dRenderer);
    }
}

/**
 * Instantiate the requested WebCodecs video frame renderer. Auto selects MSTG
 * (zero-copy hardware overlay) with automatic fallback to WebGL2 and finally
 * 2D canvas when earlier backends are unavailable or fail initialization.
 * @param kind - Render request (auto, 2d, webgl2 or mstg).
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param onPlayError - Optional callback invoked if MSTG video.play() rejects.
 * @returns Frozen StreamFrameRenderer.
 */
export function createWebCodecsRenderer(
    kind: WebCodecsRenderRequest,
    scope: StreamScope,
    stage: StreamStagePort,
    onPlayError?: (error: unknown) => void
): StreamFrameRenderer {
    switch (kind) {
        case 'auto':
            return createAutoRenderer(scope, stage, onPlayError);
        case '2d':
            return onCanvas(stage, create2dRenderer);
        case 'webgl2':
            return onCanvas(stage, createWebGl2Renderer);
        case 'mstg':
            return createMstgRenderer(scope, stage, onPlayError);
    }
}
