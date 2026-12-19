import type {
    WebCodecsRenderMode,
    WebGpuAdapterInfo
} from '../domain/protocol';
import {
    isCanvas2dContext,
    isGpuLike,
    isMediaStreamCtor,
    isMstgCtor,
    isWebGl2Context,
    isWebGpuContext,
    readRenderAttachmentUsage,
    readWebGpuAdapterInfo,
    releaseWebGl2Context
} from './guards';
import type {
    StreamFrameRenderer,
    StreamMstgWriterLike,
    StreamScope,
    StreamStagePort,
    StreamVideoFrameLike,
    StreamWebGl2ContextLike
} from './types';

const WEBGL2_VERT = `#version 300 es
out vec2 vUv;
void main() {
  vec2 pos[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  vec2 p = pos[gl_VertexID];
  vUv = vec2((p.x + 1.0) * 0.5, 1.0 - (p.y + 1.0) * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const WEBGL2_FRAG = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 fragColor;
void main() {
  fragColor = texture(uTex, vUv);
}`;

const WEBGPU_SHADER = `
struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) idx: u32) -> VsOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  let p = positions[idx];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>((p.x + 1.0) * 0.5, 1.0 - (p.y + 1.0) * 0.5);
  return out;
}

@group(0) @binding(0) var uSampler: sampler;
@group(0) @binding(1) var uExtTex: texture_external;

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  return textureSampleBaseClampToEdge(uExtTex, uSampler, in.uv);
}
`;

const WEBGPU_CLEAR_COLOR = Object.freeze({ a: 1, b: 0, g: 0, r: 0 });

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
        const log = gl.getShaderInfoLog(shader) ?? 'unknown shader error';

        gl.deleteShader(shader);
        throw new Error(`Shader compile error: ${log}`);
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
        const log = gl.getProgramInfoLog(program) ?? 'unknown link error';

        gl.deleteProgram(program);
        throw new Error(`Program link error: ${log}`);
    }

    return program;
}

/**
 * Create a desynchronized 2D canvas VideoFrame renderer.
 * @param stage - Stage container port.
 * @param webgpuAdapter - Probed WebGPU adapter metadata.
 * @returns Frozen StreamFrameRenderer.
 */
function create2dRenderer(
    stage: StreamStagePort,
    webgpuAdapter: WebGpuAdapterInfo | null
): StreamFrameRenderer {
    const canvas = stage.mountCanvas();
    const rawContext = canvas.getContext('2d', {
        alpha: false,
        desynchronized: true
    });

    if (!isCanvas2dContext(rawContext)) {
        stage.clear();
        throw new Error('2D canvas context unavailable');
    }

    return Object.freeze({
        destroy: (): void => {
            stage.clear();
        },
        render: (frame: StreamVideoFrameLike): void => {
            if (
                canvas.getWidth() !== frame.displayWidth ||
                canvas.getHeight() !== frame.displayHeight
            ) {
                canvas.resize(frame.displayWidth, frame.displayHeight);
            }

            rawContext.drawImage(
                frame,
                0,
                0,
                frame.displayWidth,
                frame.displayHeight
            );
        },
        webgpuAdapter
    });
}

/**
 * Create a desynchronized WebGL2 fullscreen-triangle VideoFrame renderer that
 * releases GPU resources and calls WEBGL_lose_context on destroy.
 * @param stage - Stage container port.
 * @param webgpuAdapter - Probed WebGPU adapter metadata.
 * @returns Frozen StreamFrameRenderer.
 */
function createWebGl2Renderer(
    stage: StreamStagePort,
    webgpuAdapter: WebGpuAdapterInfo | null
): StreamFrameRenderer {
    const canvas = stage.mountCanvas();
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
        stage.clear();
        throw new Error('WebGL2 context unavailable');
    }

    let program: unknown;

    try {
        program = createWebGl2Program(rawGl);
    } catch (error) {
        releaseWebGl2Context(rawGl);
        stage.clear();
        throw error;
    }

    const vao = rawGl.createVertexArray();
    const texture = rawGl.createTexture();

    rawGl.useProgram(program);
    rawGl.bindVertexArray(vao);
    rawGl.activeTexture(rawGl.TEXTURE0);
    rawGl.bindTexture(rawGl.TEXTURE_2D, texture);
    rawGl.texParameteri(
        rawGl.TEXTURE_2D,
        rawGl.TEXTURE_WRAP_S,
        rawGl.CLAMP_TO_EDGE
    );
    rawGl.texParameteri(
        rawGl.TEXTURE_2D,
        rawGl.TEXTURE_WRAP_T,
        rawGl.CLAMP_TO_EDGE
    );
    rawGl.texParameteri(
        rawGl.TEXTURE_2D,
        rawGl.TEXTURE_MIN_FILTER,
        rawGl.LINEAR
    );
    rawGl.texParameteri(
        rawGl.TEXTURE_2D,
        rawGl.TEXTURE_MAG_FILTER,
        rawGl.LINEAR
    );
    rawGl.uniform1i(rawGl.getUniformLocation(program, 'uTex'), 0);

    return Object.freeze({
        destroy: (): void => {
            rawGl.deleteTexture(texture);
            rawGl.deleteVertexArray(vao);
            rawGl.deleteProgram(program);
            releaseWebGl2Context(rawGl);
            stage.clear();
        },
        render: (frame: StreamVideoFrameLike): void => {
            if (
                canvas.getWidth() !== frame.displayWidth ||
                canvas.getHeight() !== frame.displayHeight
            ) {
                canvas.resize(frame.displayWidth, frame.displayHeight);
                rawGl.viewport(0, 0, frame.displayWidth, frame.displayHeight);
            }

            rawGl.texImage2D(
                rawGl.TEXTURE_2D,
                0,
                rawGl.RGBA,
                rawGl.RGBA,
                rawGl.UNSIGNED_BYTE,
                frame
            );
            rawGl.drawArrays(rawGl.TRIANGLES, 0, 3);
        },
        webgpuAdapter
    });
}

/**
 * Create a WebGPU importExternalTexture VideoFrame renderer.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @returns Frozen StreamFrameRenderer.
 */
async function createWebGpuRenderer(
    scope: StreamScope,
    stage: StreamStagePort
): Promise<StreamFrameRenderer> {
    if (!isGpuLike(scope.navigator.gpu)) {
        throw new Error('navigator.gpu unavailable');
    }

    const adapter = await scope.navigator.gpu.requestAdapter({
        powerPreference: 'high-performance'
    });

    if (adapter === null) {
        throw new Error('WebGPU adapter unavailable');
    }

    const device = await adapter.requestDevice();
    const canvas = stage.mountCanvas();
    const rawContext = canvas.getContext('webgpu');

    if (!isWebGpuContext(rawContext)) {
        device.destroy();
        stage.clear();
        throw new Error('WebGPU canvas context unavailable');
    }

    const format = scope.navigator.gpu.getPreferredCanvasFormat();

    rawContext.configure({
        alphaMode: 'opaque',
        device,
        format,
        usage: readRenderAttachmentUsage(scope.GPUTextureUsage)
    });

    const shaderModule = device.createShaderModule({ code: WEBGPU_SHADER });
    const pipeline = device.createRenderPipeline({
        fragment: {
            entryPoint: 'fsMain',
            module: shaderModule,
            targets: [{ format }]
        },
        layout: 'auto',
        primitive: { topology: 'triangle-list' },
        vertex: { entryPoint: 'vsMain', module: shaderModule }
    });
    const bindGroupLayout = pipeline.getBindGroupLayout(0);
    const sampler = device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear'
    });
    const adapterInfo = readWebGpuAdapterInfo(adapter);

    return Object.freeze({
        destroy: (): void => {
            rawContext.unconfigure?.();
            device.destroy();
            stage.clear();
        },
        render: (frame: StreamVideoFrameLike): void => {
            if (
                canvas.getWidth() !== frame.displayWidth ||
                canvas.getHeight() !== frame.displayHeight
            ) {
                canvas.resize(frame.displayWidth, frame.displayHeight);
            }

            const extTex = device.importExternalTexture({ source: frame });
            const bindGroup = device.createBindGroup({
                entries: [
                    { binding: 0, resource: sampler },
                    { binding: 1, resource: extTex }
                ],
                layout: bindGroupLayout
            });
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginRenderPass({
                colorAttachments: [
                    {
                        clearValue: WEBGPU_CLEAR_COLOR,
                        loadOp: 'clear',
                        storeOp: 'store',
                        view: rawContext.getCurrentTexture().createView()
                    }
                ]
            });

            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup);
            pass.draw(3);
            pass.end();
            device.queue.submit([encoder.finish()]);
        },
        webgpuAdapter: adapterInfo
    });
}

/**
 * Write a cloned VideoFrame to an MSTG writer and close the clone if write fails.
 * @param writer - MediaStreamTrackGenerator writable stream writer.
 * @param clone - Cloned VideoFrame owned by this write call.
 */
async function writeMstgFrame(
    writer: StreamMstgWriterLike,
    clone: StreamVideoFrameLike
): Promise<void> {
    try {
        await writer.write(clone);
    } catch {
        clone.close();
    }
}

/**
 * Close an MSTG writer cleanly, swallowing close races during teardown.
 * @param writer - MediaStreamTrackGenerator writable stream writer.
 */
async function closeMstgWriter(writer: StreamMstgWriterLike): Promise<void> {
    try {
        await writer.close();
    } catch {
        return;
    }
}

/**
 * Create a MediaStreamTrackGenerator renderer feeding a fullscreen video element.
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param webgpuAdapter - Probed WebGPU adapter metadata.
 * @returns Frozen StreamFrameRenderer.
 */
function createMstgRenderer(
    scope: StreamScope,
    stage: StreamStagePort,
    webgpuAdapter: WebGpuAdapterInfo | null
): StreamFrameRenderer {
    if (
        !isMstgCtor(scope.MediaStreamTrackGenerator) ||
        !isMediaStreamCtor(scope.MediaStream)
    ) {
        throw new Error('MediaStreamTrackGenerator unavailable');
    }

    const generator = new scope.MediaStreamTrackGenerator({ kind: 'video' });
    const stream = new scope.MediaStream([generator]);
    const video = stage.mountVideo(true);

    video.setSrcObject(stream);
    void video.play();

    const writer = generator.writable.getWriter();

    return Object.freeze({
        destroy: (): void => {
            void closeMstgWriter(writer);
            generator.stop();
            video.pause();
            video.setSrcObject(null);
            stage.clear();
        },
        render: (frame: StreamVideoFrameLike): void => {
            const clone = frame.clone();

            void writeMstgFrame(writer, clone);
        },
        webgpuAdapter
    });
}

/**
 * Instantiate the requested WebCodecs video frame renderer.
 * @param kind - Render backend (2d, webgl2, webgpu or mstg).
 * @param scope - Injected browser scope.
 * @param stage - Stage container port.
 * @param webgpuAdapter - Probed WebGPU adapter metadata.
 * @returns Frozen StreamFrameRenderer.
 */
export async function createWebCodecsRenderer(
    kind: WebCodecsRenderMode,
    scope: StreamScope,
    stage: StreamStagePort,
    webgpuAdapter: WebGpuAdapterInfo | null
): Promise<StreamFrameRenderer> {
    if (kind === '2d') {
        return create2dRenderer(stage, webgpuAdapter);
    }

    if (kind === 'webgl2') {
        return createWebGl2Renderer(stage, webgpuAdapter);
    }

    if (kind === 'webgpu') {
        return createWebGpuRenderer(scope, stage);
    }

    return createMstgRenderer(scope, stage, webgpuAdapter);
}
