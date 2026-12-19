import type { StatsReportLike } from '../domain/webrtcStats';
import type {
    StreamCanvasHandle,
    StreamDataChannelLike,
    StreamGpuAdapterLike,
    StreamGpuDeviceLike,
    StreamIceCandidateLike,
    StreamMediaStreamLike,
    StreamMediaTrackLike,
    StreamMstgLike,
    StreamMstgWriterLike,
    StreamPeerConnectionLike,
    StreamRtpReceiverLike,
    StreamScope,
    StreamStagePort,
    StreamTransceiverLike,
    StreamVideoDecoderConfigLike,
    StreamVideoDecoderLike,
    StreamVideoFrameLike,
    StreamVideoHandle,
    StreamWebGl2ContextLike,
    StreamWebGpuContextLike,
    VideoFrameMetadataLike,
    VideoPlaybackQualityLike
} from '../stream/types';

export interface FakeDataChannel extends StreamDataChannelLike {
    readonly closed: () => boolean;
    readonly emitMessage: (data: unknown) => void;
    readonly emitOpen: () => void;
    readonly sent: (ArrayBufferView | string)[];
    setCloseThrows: (throws: boolean) => void;
    setReadyState: (state: string) => void;
    setSendThrows: (throws: boolean) => void;
}

/**
 * Create an in-memory RTCDataChannel fake.
 * @param label - Channel label.
 * @param initialState - Initial readyState (default 'connecting').
 * @returns Controllable FakeDataChannel.
 */
export function createFakeDataChannel(
    label: string,
    initialState = 'connecting'
): FakeDataChannel {
    const sent: (ArrayBufferView | string)[] = [];
    let closeCount = 0;
    let closeThrows = false;
    let readyState = initialState;
    let sendThrows = false;

    const channel: FakeDataChannel = {
        binaryType: 'blob',
        close: (): void => {
            closeCount += 1;
            readyState = 'closed';

            if (closeThrows) {
                throw new Error('channel close failed');
            }
        },
        closed: (): boolean => closeCount > 0,
        emitMessage: (data: unknown): void => {
            channel.onmessage?.({ data });
        },
        emitOpen: (): void => {
            readyState = 'open';
            channel.onopen?.();
        },
        label,
        onmessage: null,
        onopen: null,
        get readyState(): string {
            return readyState;
        },
        send: (data: ArrayBufferView | string): void => {
            if (sendThrows) {
                throw new Error('channel send failed');
            }

            sent.push(data);
        },
        sent,
        setCloseThrows: (throws: boolean): void => {
            closeThrows = throws;
        },
        setReadyState: (state: string): void => {
            readyState = state;
        },
        setSendThrows: (throws: boolean): void => {
            sendThrows = throws;
        }
    };

    return channel;
}

export interface FakePeerConnection extends StreamPeerConnectionLike {
    readonly addedIce: (RTCIceCandidateInit | null | undefined)[];
    readonly channels: FakeDataChannel[];
    readonly closed: () => boolean;
    readonly emitDataChannel: (channel: StreamDataChannelLike) => void;
    readonly emitIceCandidate: (
        candidate: StreamIceCandidateLike | null
    ) => void;
    readonly emitTrack: (
        track: StreamMediaTrackLike,
        receiver?: StreamRtpReceiverLike
    ) => void;
    readonly remoteAnswers: { readonly sdp: string; readonly type: 'answer' }[];
    readonly setConnectionState: (state: string | undefined) => void;
    readonly setIceConnectionState: (state: string | undefined) => void;
    readonly setOfferResult: (result: { readonly sdp?: string }) => void;
    readonly setStats: (stats: StatsReportLike) => void;
    readonly transceivers: {
        readonly direction: 'recvonly';
        readonly kind: 'audio' | 'video';
        readonly receiver: StreamRtpReceiverLike;
    }[];
}

export interface FakePeerConnectionOptions {
    readonly offerSdp?: string | undefined;
    readonly offerThrows?: Error | undefined;
    readonly receiver?: StreamRtpReceiverLike | undefined;
}

/**
 * Create an in-memory RTCPeerConnection fake.
 * @param options - Optional offer overrides and receiver hint surface.
 * @returns Controllable FakePeerConnection.
 */
export function createFakePeerConnection(
    options: FakePeerConnectionOptions = {}
): FakePeerConnection {
    const addedIce: (RTCIceCandidateInit | null | undefined)[] = [];
    const channels: FakeDataChannel[] = [];
    const remoteAnswers: { readonly sdp: string; readonly type: 'answer' }[] =
        [];
    const transceivers: {
        readonly direction: 'recvonly';
        readonly kind: 'audio' | 'video';
        readonly receiver: StreamRtpReceiverLike;
    }[] = [];
    let closed = false;
    let connectionState: string | undefined = 'connecting';
    let iceConnectionState: string | undefined = 'checking';
    let offerResult: { readonly sdp?: string } =
        options.offerSdp === undefined
            ? { sdp: 'v=0\r\n;fake-offer' }
            : { sdp: options.offerSdp };
    let stats: StatsReportLike = new Map<string, unknown>();

    const pc: FakePeerConnection = {
        addedIce,
        addIceCandidate: (candidate): Promise<void> => {
            addedIce.push(candidate);

            return Promise.resolve();
        },
        addTransceiver: (kind, init): StreamTransceiverLike => {
            const receiver: StreamRtpReceiverLike =
                kind === 'video' && options.receiver !== undefined
                    ? options.receiver
                    : { jitterBufferTarget: null, playoutDelayHint: null };

            transceivers.push({ direction: init.direction, kind, receiver });

            return { receiver };
        },
        channels,
        close: (): void => {
            closed = true;
            connectionState = 'closed';
        },
        closed: (): boolean => closed,
        get connectionState(): string | undefined {
            return connectionState;
        },
        createDataChannel: (label): StreamDataChannelLike => {
            const channel = createFakeDataChannel(label);

            channels.push(channel);

            return channel;
        },
        createOffer: (): Promise<{ readonly sdp?: string }> => {
            if (options.offerThrows !== undefined) {
                return Promise.reject(options.offerThrows);
            }

            return Promise.resolve(offerResult);
        },
        emitDataChannel: (channel): void => {
            pc.ondatachannel?.({ channel });
        },
        emitIceCandidate: (candidate): void => {
            pc.onicecandidate?.({ candidate });
        },
        emitTrack: (track, receiver): void => {
            pc.ontrack?.(
                receiver === undefined ? { track } : { receiver, track }
            );
        },
        getStats: (): Promise<StatsReportLike> => Promise.resolve(stats),
        get iceConnectionState(): string | undefined {
            return iceConnectionState;
        },
        onconnectionstatechange: null,
        ondatachannel: null,
        onicecandidate: null,
        oniceconnectionstatechange: null,
        ontrack: null,
        remoteAnswers,
        setConnectionState: (state): void => {
            connectionState = state;
        },
        setIceConnectionState: (state): void => {
            iceConnectionState = state;
        },
        setLocalDescription: (): Promise<void> => Promise.resolve(),
        setOfferResult: (result): void => {
            offerResult = result;
        },
        setRemoteDescription: (description): Promise<void> => {
            remoteAnswers.push(description);

            return Promise.resolve();
        },
        setStats: (next): void => {
            stats = next;
        },
        transceivers
    };

    return pc;
}

export interface FakeVideoFrame extends StreamVideoFrameLike {
    readonly closedCount: () => number;
    readonly clones: FakeVideoFrame[];
}

/**
 * Create a fake WebCodecs VideoFrame tracking close() and clone() calls.
 * @param timestamp - Frame timestamp in microseconds.
 * @param displayWidth - Frame display width.
 * @param displayHeight - Frame display height.
 * @returns Controllable FakeVideoFrame.
 */
export function createFakeVideoFrame(
    timestamp: number,
    displayWidth = 1920,
    displayHeight = 1080
): FakeVideoFrame {
    const clones: FakeVideoFrame[] = [];
    let closes = 0;

    return {
        clone: (): FakeVideoFrame => {
            const copy = createFakeVideoFrame(
                timestamp,
                displayWidth,
                displayHeight
            );

            clones.push(copy);

            return copy;
        },
        clones,
        close: (): void => {
            closes += 1;
        },
        closedCount: (): number => closes,
        displayHeight,
        displayWidth,
        timestamp
    };
}

export interface FakeWebGl2Bundle {
    readonly gl: StreamWebGl2ContextLike;
    readonly lostCount: () => number;
    readonly ops: string[];
}

export interface FakeWebGl2Options {
    readonly failFragment?: boolean | undefined;
    readonly failLink?: boolean | undefined;
    readonly failVertex?: boolean | undefined;
    readonly loseExtension?: boolean | undefined;
    readonly nullInfoLog?: boolean | undefined;
}

/**
 * Create an in-memory WebGL2RenderingContext fake.
 * @param options - Optional compile/link failure flags.
 * @returns Fake WebGL2 context and operation log.
 */
export function createFakeWebGl2(
    options: FakeWebGl2Options = {}
): FakeWebGl2Bundle {
    const ops: string[] = [];
    let lost = 0;

    const gl: StreamWebGl2ContextLike = {
        activeTexture: (): void => {
            ops.push('activeTexture');
        },
        attachShader: (): void => {
            ops.push('attachShader');
        },
        bindTexture: (): void => {
            ops.push('bindTexture');
        },
        bindVertexArray: (): void => {
            ops.push('bindVertexArray');
        },
        CLAMP_TO_EDGE: 33_071,
        COMPILE_STATUS: 35_713,
        compileShader: (): void => {
            ops.push('compileShader');
        },
        createProgram: (): unknown => ({ kind: 'program' }),
        createShader: (type: number): unknown => ({ kind: 'shader', type }),
        createTexture: (): unknown => ({ kind: 'texture' }),
        createVertexArray: (): unknown => ({ kind: 'vao' }),
        deleteProgram: (): void => {
            ops.push('deleteProgram');
        },
        deleteShader: (): void => {
            ops.push('deleteShader');
        },
        deleteTexture: (): void => {
            ops.push('deleteTexture');
        },
        deleteVertexArray: (): void => {
            ops.push('deleteVertexArray');
        },
        drawArrays: (): void => {
            ops.push('drawArrays');
        },
        FRAGMENT_SHADER: 35_632,
        getExtension: (name: string): unknown => {
            if (
                name === 'WEBGL_lose_context' &&
                options.loseExtension !== false
            ) {
                return {
                    loseContext: (): void => {
                        lost += 1;
                    }
                };
            }

            return null;
        },
        getProgramInfoLog: (): string | null =>
            options.nullInfoLog === true ? null : 'link failed',
        getProgramParameter: (): unknown => options.failLink !== true,
        getShaderInfoLog: (): string | null =>
            options.nullInfoLog === true ? null : 'compile failed',
        getShaderParameter: (shader: unknown): unknown => {
            const type: unknown =
                typeof shader === 'object' && shader !== null
                    ? Reflect.get(shader, 'type')
                    : 0;

            if (type === 35_633 && options.failVertex === true) {
                return false;
            }

            if (type === 35_632 && options.failFragment === true) {
                return false;
            }

            return true;
        },
        getUniformLocation: (): unknown => ({ kind: 'uniform' }),
        LINEAR: 9729,
        LINK_STATUS: 35_714,
        linkProgram: (): void => {
            ops.push('linkProgram');
        },
        RGBA: 6408,
        shaderSource: (): void => {
            ops.push('shaderSource');
        },
        texImage2D: (): void => {
            ops.push('texImage2D');
        },
        texParameteri: (): void => {
            ops.push('texParameteri');
        },
        TEXTURE_2D: 3553,
        TEXTURE_MAG_FILTER: 10_240,
        TEXTURE_MIN_FILTER: 10_241,
        TEXTURE_WRAP_S: 10_242,
        TEXTURE_WRAP_T: 10_243,
        TEXTURE0: 33_984,
        TRIANGLES: 4,
        uniform1i: (): void => {
            ops.push('uniform1i');
        },
        UNSIGNED_BYTE: 5121,
        useProgram: (): void => {
            ops.push('useProgram');
        },
        VERTEX_SHADER: 35_633,
        viewport: (_x, _y, width, height): void => {
            ops.push(`viewport:${width}x${height}`);
        }
    };

    return {
        gl,
        lostCount: (): number => lost,
        ops
    };
}

export interface FakeWebGpuBundle {
    readonly adapter: StreamGpuAdapterLike;
    readonly context: StreamWebGpuContextLike;
    readonly destroyedCount: () => number;
    readonly device: StreamGpuDeviceLike;
    readonly ops: string[];
    readonly unconfiguredCount: () => number;
}

/**
 * Create an in-memory WebGPU adapter, device and canvas context fake.
 * @param withUnconfigure - Whether the context exposes unconfigure().
 * @returns Fake WebGPU bundle.
 */
export function createFakeWebGpu(withUnconfigure = true): FakeWebGpuBundle {
    const ops: string[] = [];
    let destroyed = 0;
    let unconfigured = 0;

    const device: StreamGpuDeviceLike = {
        createBindGroup: (): unknown => ({ kind: 'bindGroup' }),
        createCommandEncoder: () => ({
            beginRenderPass: () => ({
                draw: (vertices: number): void => {
                    ops.push(`draw:${vertices}`);
                },
                end: (): void => {
                    ops.push('passEnd');
                },
                setBindGroup: (): void => {
                    ops.push('setBindGroup');
                },
                setPipeline: (): void => {
                    ops.push('setPipeline');
                }
            }),
            finish: (): unknown => ({ kind: 'cmdBuf' })
        }),
        createRenderPipeline: () => ({
            getBindGroupLayout: (): unknown => ({ kind: 'layout' })
        }),
        createSampler: (): unknown => ({ kind: 'sampler' }),
        createShaderModule: (): unknown => ({ kind: 'module' }),
        destroy: (): void => {
            destroyed += 1;
        },
        importExternalTexture: (): unknown => {
            ops.push('importExternalTexture');

            return { kind: 'extTex' };
        },
        queue: {
            submit: (): void => {
                ops.push('submit');
            }
        }
    };
    const adapter: StreamGpuAdapterLike = {
        info: {
            architecture: 'rdna',
            description: 'Fake GPU',
            device: 'fake-0',
            isFallbackAdapter: false,
            vendor: 'tinkernorth'
        },
        isFallbackAdapter: false,
        requestDevice: (): Promise<StreamGpuDeviceLike> =>
            Promise.resolve(device)
    };
    const context: StreamWebGpuContextLike = {
        configure: (): void => {
            ops.push('configure');
        },
        getCurrentTexture: () => ({
            createView: (): unknown => ({ kind: 'view' })
        }),
        ...(withUnconfigure
            ? {
                  unconfigure: (): void => {
                      unconfigured += 1;
                  }
              }
            : {})
    };

    return {
        adapter,
        context,
        destroyedCount: (): number => destroyed,
        device,
        ops,
        unconfiguredCount: (): number => unconfigured
    };
}

export interface FakeStageBundle {
    readonly clearCalls: () => number;
    readonly drawnFrames: unknown[];
    readonly emitRvfc: (now: number, meta: VideoFrameMetadataLike) => void;
    readonly pauseCalls: () => number;
    readonly playCalls: () => number;
    readonly port: StreamStagePort;
    readonly setPlaybackQuality: (
        quality: VideoPlaybackQualityLike | null
    ) => void;
    readonly srcObjects: unknown[];
}

export interface FakeStageOptions {
    readonly canvasContext?: ((contextId: string) => unknown) | undefined;
    readonly hasRvfc?: boolean | undefined;
}

/**
 * Create an in-memory StreamStagePort fake for session and renderer tests.
 * @param options - Optional canvas context factory and rVFC support toggle.
 * @returns Controllable FakeStageBundle.
 */
export function createFakeStage(
    options: FakeStageOptions = {}
): FakeStageBundle {
    const drawnFrames: unknown[] = [];
    const srcObjects: unknown[] = [];
    let clears = 0;
    let height = 0;
    let nextRvfcId = 1;
    let pauses = 0;
    let playbackQuality: VideoPlaybackQualityLike | null = null;
    let plays = 0;
    let rvfcCb: ((now: number, meta: VideoFrameMetadataLike) => void) | null =
        null;
    let width = 0;

    const canvas: StreamCanvasHandle = {
        getContext: (contextId: string): unknown => {
            if (options.canvasContext !== undefined) {
                return options.canvasContext(contextId);
            }

            if (contextId === '2d') {
                return {
                    drawImage: (image: unknown): void => {
                        drawnFrames.push(image);
                    }
                };
            }

            return null;
        },
        getHeight: (): number => height,
        getWidth: (): number => width,
        resize: (nextWidth: number, nextHeight: number): void => {
            width = nextWidth;
            height = nextHeight;
        }
    };
    const video: StreamVideoHandle = {
        cancelVideoFrameCallback: (): void => {
            rvfcCb = null;
        },
        getPlaybackQuality: (): VideoPlaybackQualityLike | null =>
            playbackQuality,
        hasRvfc: (): boolean => options.hasRvfc !== false,
        pause: (): void => {
            pauses += 1;
        },
        play: (): Promise<void> => {
            plays += 1;

            return Promise.resolve();
        },
        requestVideoFrameCallback: (onFrame): number => {
            rvfcCb = onFrame;

            const id = nextRvfcId;

            nextRvfcId += 1;

            return id;
        },
        setSrcObject: (stream: unknown): void => {
            srcObjects.push(stream);
        }
    };

    return {
        clearCalls: (): number => clears,
        drawnFrames,
        emitRvfc: (now, meta): void => {
            const listener = rvfcCb;

            rvfcCb = null;
            listener?.(now, meta);
        },
        pauseCalls: (): number => pauses,
        playCalls: (): number => plays,
        port: {
            clear: (): void => {
                clears += 1;
            },
            mountCanvas: (): StreamCanvasHandle => canvas,
            mountVideo: (): StreamVideoHandle => video
        },
        setPlaybackQuality: (quality): void => {
            playbackQuality = quality;
        },
        srcObjects
    };
}

export interface FakeDecoderInstance {
    readonly closedCount: () => number;
    readonly configs: StreamVideoDecoderConfigLike[];
    readonly decodedChunks: unknown[];
    readonly emitError: (error: unknown) => void;
    readonly emitOutput: (frame: StreamVideoFrameLike) => void;
    readonly setCloseThrows: (throws: boolean) => void;
    readonly setDecodeQueueSize: (size: number) => void;
    readonly setDecodeThrows: (throws: boolean) => void;
    readonly setState: (state: string) => void;
}

export interface FakeStreamEnv {
    readonly advanceTime: (ms: number) => void;
    readonly decoders: FakeDecoderInstance[];
    readonly fireIntervals: () => void;
    readonly fireRaf: () => void;
    readonly fireTimeouts: () => void;
    readonly mstgGenerators: {
        readonly stopped: () => boolean;
        readonly writerClosed: () => boolean;
        readonly written: StreamVideoFrameLike[];
    }[];
    readonly pcs: FakePeerConnection[];
    readonly scope: StreamScope;
    readonly streams: StreamMediaStreamLike[];
}

export interface FakeStreamEnvOptions {
    readonly gpu?: unknown;
    readonly isConfigSupported?:
        | ((config: StreamVideoDecoderConfigLike) => Promise<{
              readonly config?: StreamVideoDecoderConfigLike;
              readonly supported?: boolean;
          }>)
        | undefined;
    readonly mstgCloseThrows?: boolean | undefined;
    readonly mstgWriteThrows?: boolean | undefined;
    readonly noEncodedVideoChunk?: boolean | undefined;
    readonly noMediaStream?: boolean | undefined;
    readonly noMstg?: boolean | undefined;
    readonly noPeerConnection?: boolean | undefined;
    readonly noVideoDecoder?: boolean | undefined;
    readonly pcOptions?: FakePeerConnectionOptions | undefined;
}

/**
 * Create a full deterministic browser StreamScope fake with controllable
 * clocks, rAF, timers, RTCPeerConnection, VideoDecoder and MSTG.
 * @param options - Optional feature availability and behaviour hooks.
 * @returns Controllable FakeStreamEnv.
 */
export function createFakeStreamEnv(
    options: FakeStreamEnvOptions = {}
): FakeStreamEnv {
    const decoders: FakeDecoderInstance[] = [];
    const intervals = new Map<number, () => void>();
    const mstgGenerators: FakeStreamEnv['mstgGenerators'] = [];
    const pcs: FakePeerConnection[] = [];
    const rafs = new Map<number, (time: number) => void>();
    const streams: StreamMediaStreamLike[] = [];
    const timeouts = new Map<number, () => void>();
    let nextId = 1;
    let nowMs = 1000;

    /**
     * In-memory RTCPeerConnection constructor factory.
     * @returns Fresh FakePeerConnection instance.
     */
    function FakeRtcPeerConnection(): FakePeerConnection {
        const pc = createFakePeerConnection(options.pcOptions);

        pcs.push(pc);

        return pc;
    }

    /**
     * In-memory MediaStream stand-in.
     */
    class FakeMediaStream implements StreamMediaStreamLike {
        private readonly tracks: StreamMediaTrackLike[] = [];

        public constructor(initial?: readonly StreamMediaTrackLike[]) {
            if (initial !== undefined) {
                for (const track of initial) {
                    this.tracks.push(track);
                }
            }

            streams.push(this);
        }

        public addTrack(track: StreamMediaTrackLike): void {
            this.tracks.push(track);
        }

        public getTracks(): readonly StreamMediaTrackLike[] {
            return [...this.tracks];
        }
    }

    /**
     * In-memory EncodedVideoChunk stand-in.
     */
    class FakeEncodedVideoChunk {
        public readonly data: Uint8Array;
        public readonly timestamp: number;
        public readonly type: 'delta' | 'key';

        public constructor(init: {
            readonly data: Uint8Array;
            readonly timestamp: number;
            readonly type: 'delta' | 'key';
        }) {
            this.data = init.data;
            this.timestamp = init.timestamp;
            this.type = init.type;
        }
    }

    /**
     * In-memory VideoDecoder stand-in.
     */
    class FakeVideoDecoder implements StreamVideoDecoderLike {
        public static isConfigSupported(
            config: StreamVideoDecoderConfigLike
        ): Promise<{
            readonly config?: StreamVideoDecoderConfigLike;
            readonly supported?: boolean;
        }> {
            if (options.isConfigSupported !== undefined) {
                return options.isConfigSupported(config);
            }

            return Promise.resolve({ config, supported: true });
        }

        private closeCount = 0;
        private closeThrows = false;
        private readonly configs: StreamVideoDecoderConfigLike[] = [];
        private readonly decodedChunks: unknown[] = [];
        private decodeThrows = false;
        private queueSize = 0;
        private currentState = 'unconfigured';

        public constructor(init: {
            readonly error: (error: unknown) => void;
            readonly output: (frame: StreamVideoFrameLike) => void;
        }) {
            decoders.push({
                closedCount: (): number => this.closeCount,
                configs: this.configs,
                decodedChunks: this.decodedChunks,
                emitError: (error: unknown): void => {
                    init.error(error);
                },
                emitOutput: (frame: StreamVideoFrameLike): void => {
                    init.output(frame);
                },
                setCloseThrows: (throws: boolean): void => {
                    this.closeThrows = throws;
                },
                setDecodeQueueSize: (size: number): void => {
                    this.queueSize = size;
                },
                setDecodeThrows: (throws: boolean): void => {
                    this.decodeThrows = throws;
                },
                setState: (state: string): void => {
                    this.currentState = state;
                }
            });
        }

        public get decodeQueueSize(): number {
            return this.queueSize;
        }

        public get state(): string {
            return this.currentState;
        }

        public close(): void {
            this.closeCount += 1;
            this.currentState = 'closed';

            if (this.closeThrows) {
                throw new Error('decoder close failed');
            }
        }

        public configure(config: StreamVideoDecoderConfigLike): void {
            this.configs.push(config);
            this.currentState = 'configured';
        }

        public decode(chunk: unknown): void {
            if (this.decodeThrows) {
                throw new Error('decode failed');
            }

            this.decodedChunks.push(chunk);
        }
    }

    /**
     * In-memory MediaStreamTrackGenerator stand-in.
     */
    class FakeMstg implements StreamMstgLike {
        private isStopped = false;
        private isWriterClosed = false;
        private readonly written: StreamVideoFrameLike[] = [];

        public readonly writable: {
            readonly getWriter: () => StreamMstgWriterLike;
        };

        public constructor() {
            this.writable = {
                getWriter: (): StreamMstgWriterLike => ({
                    close: (): Promise<void> => {
                        this.isWriterClosed = true;

                        if (options.mstgCloseThrows === true) {
                            return Promise.reject(new Error('close failed'));
                        }

                        return Promise.resolve();
                    },
                    write: (frame: StreamVideoFrameLike): Promise<void> => {
                        this.written.push(frame);

                        if (options.mstgWriteThrows === true) {
                            return Promise.reject(new Error('write failed'));
                        }

                        return Promise.resolve();
                    }
                })
            };
            mstgGenerators.push({
                stopped: (): boolean => this.isStopped,
                writerClosed: (): boolean => this.isWriterClosed,
                written: this.written
            });
        }

        public stop(): void {
            this.isStopped = true;
        }
    }

    const scope: StreamScope = {
        cancelAnimationFrame: (id: number): void => {
            rafs.delete(id);
        },
        clearInterval: (id: number): void => {
            intervals.delete(id);
        },
        clearTimeout: (id: number): void => {
            timeouts.delete(id);
        },
        ...(options.noEncodedVideoChunk === true
            ? {}
            : { EncodedVideoChunk: FakeEncodedVideoChunk }),
        GPUTextureUsage: { RENDER_ATTACHMENT: 0x10 },
        ...(options.noMediaStream === true
            ? {}
            : { MediaStream: FakeMediaStream }),
        ...(options.noMstg === true
            ? {}
            : { MediaStreamTrackGenerator: FakeMstg }),
        navigator: options.gpu === undefined ? {} : { gpu: options.gpu },
        performance: {
            now: (): number => nowMs
        },
        requestAnimationFrame: (onTick: (time: number) => void): number => {
            const id = nextId;

            nextId += 1;
            rafs.set(id, onTick);

            return id;
        },
        ...(options.noPeerConnection === true
            ? {}
            : { RTCPeerConnection: FakeRtcPeerConnection }),
        setInterval: (handler: () => void): number => {
            const id = nextId;

            nextId += 1;
            intervals.set(id, handler);

            return id;
        },
        setTimeout: (handler: () => void): number => {
            const id = nextId;

            nextId += 1;
            timeouts.set(id, handler);

            return id;
        },
        ...(options.noVideoDecoder === true
            ? {}
            : { VideoDecoder: FakeVideoDecoder })
    };

    return {
        advanceTime: (ms: number): void => {
            nowMs += ms;
        },
        decoders,
        fireIntervals: (): void => {
            for (const handler of [...intervals.values()]) {
                handler();
            }
        },
        fireRaf: (): void => {
            const pending = [...rafs.entries()];

            rafs.clear();

            for (const [, onTick] of pending) {
                onTick(nowMs);
            }
        },
        fireTimeouts: (): void => {
            const pending = [...timeouts.entries()];

            timeouts.clear();

            for (const [, handler] of pending) {
                handler();
            }
        },
        mstgGenerators,
        pcs,
        scope,
        streams
    };
}
