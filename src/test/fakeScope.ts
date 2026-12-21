import type {
    AudioContextLike,
    AudioContextStatic,
    ProbeScope
} from '../probe/types';

export const GL = {
    MAX_TEXTURE_SIZE: 0x0d33,
    RENDERER: 0x1f01,
    UNMASKED_RENDERER: 0x9246,
    UNMASKED_VENDOR: 0x9245,
    VENDOR: 0x1f00,
    VERSION: 0x1f02
} as const;

const GL_PARAMETERS = new Map<number, unknown>([
    [GL.MAX_TEXTURE_SIZE, 8192],
    [GL.RENDERER, 'WebKit WebGL'],
    [GL.UNMASKED_RENDERER, 'Mali-G31'],
    [GL.UNMASKED_VENDOR, 'ARM'],
    [GL.VENDOR, 'WebKit'],
    [GL.VERSION, 'WebGL 2.0']
]);

export interface FakeGlOptions {
    readonly astc?: boolean | undefined;
    readonly debug: boolean;
    readonly loseContext?: boolean | undefined;
    readonly onGetParameter?: ((parameter: number) => unknown) | undefined;
    readonly s3tc: boolean;
}

export interface FakeGlContext {
    readonly getExtension: (name: string) => object | null;
    readonly getParameter: (parameter: number) => unknown;
    readonly loseContextCalls: () => number;
    readonly MAX_TEXTURE_SIZE: number;
    readonly RENDERER: number;
    readonly VENDOR: number;
    readonly VERSION: number;
}

export interface FakeCanvasCall {
    readonly contextId: string;
    readonly height: number;
    readonly options: object | undefined;
    readonly width: number;
}

export interface FakeCanvas {
    readonly calls: FakeCanvasCall[];
    readonly getContext: (contextId: string, options?: object) => unknown;
    height: number;
    width: number;
}

export interface FakeCanvasOptions {
    readonly context2d?: unknown;
    readonly desynchronized2d?: boolean | undefined;
    readonly onGetContext?:
        ((contextId: string, options?: object) => unknown) | undefined;
    readonly webgl?: unknown;
    readonly webgl2?: unknown;
}

export interface FakeAudioRecord {
    closed: boolean;
    readonly latencyHint: unknown;
    state: string;
}

export interface FakeAudioOptions {
    readonly audioWorklet?: unknown;
    readonly baseLatency?: number | undefined;
    readonly closeError?: Error | undefined;
    readonly closeHangs?: boolean | undefined;
    readonly outputLatency?: number | undefined;
    readonly resumeError?: Error | undefined;
    readonly resumeHangs?: boolean | undefined;
}

interface FakeAudioBinding {
    readonly made: FakeAudioRecord[];
    readonly options: FakeAudioOptions;
}

export type FakeScopeOverrides = {
    readonly [K in keyof ProbeScope]?: ProbeScope[K] | undefined;
};

export interface FakeScope extends ProbeScope {
    readonly activeRafCount: () => number;
    readonly activeTimerCount: () => number;
    readonly cancelAnimationFrameCalls: () => number;
    readonly clearTimeoutCalls: () => number;
    readonly createdElements: readonly string[];
}

/**
 * Create a WebIDL-style prototype whose getters throw TypeError when invoked on
 * the prototype itself, verifying that feature checks use `'prop' in prototype`.
 * @param getters - Accessor property names to define on the prototype.
 * @returns A prototype object with throwing getters.
 */
export function createWebIdlPrototype(getters: readonly string[]): object {
    const descriptors: PropertyDescriptorMap = {};

    for (const name of getters) {
        descriptors[name] = {
            configurable: true,
            enumerable: true,
            get(): never {
                throw new TypeError('Illegal invocation');
            }
        };
    }

    return Object.defineProperties({}, descriptors);
}

/**
 * Create a fake WebGL context with debug, compressed texture and lose-context extensions.
 * @param options - Which extensions it offers and optional getParameter hook.
 * @returns An object shaped like a WebGL context with loseContext tracking.
 */
export function createFakeGl(options: FakeGlOptions): FakeGlContext {
    let loseCalls = 0;

    return {
        getExtension: (name: string): object | null => {
            if (name === 'WEBGL_debug_renderer_info') {
                return options.debug
                    ? {
                          UNMASKED_RENDERER_WEBGL: GL.UNMASKED_RENDERER,
                          UNMASKED_VENDOR_WEBGL: GL.UNMASKED_VENDOR
                      }
                    : null;
            }

            if (name === 'WEBGL_lose_context') {
                return options.loseContext === false
                    ? null
                    : {
                          loseContext: (): void => {
                              loseCalls += 1;
                          }
                      };
            }

            if (name === 'WEBGL_compressed_texture_astc') {
                return options.astc === true ? {} : null;
            }

            if (name === 'WEBGL_compressed_texture_s3tc') {
                return options.s3tc ? {} : null;
            }

            return null;
        },
        getParameter: (parameter: number): unknown =>
            options.onGetParameter !== undefined
                ? options.onGetParameter(parameter)
                : GL_PARAMETERS.get(parameter),
        loseContextCalls: (): number => loseCalls,
        MAX_TEXTURE_SIZE: GL.MAX_TEXTURE_SIZE,
        RENDERER: GL.RENDERER,
        VENDOR: GL.VENDOR,
        VERSION: GL.VERSION
    };
}

/**
 * Create a fake canvas element starting at HTML's 300x150 default, recording
 * dimensions and options on every getContext call.
 * @param options - The contexts getContext hands out.
 * @returns An object shaped like a canvas with recorded calls and mutable dimensions.
 */
export function createFakeCanvas(options: FakeCanvasOptions): FakeCanvas {
    const calls: FakeCanvasCall[] = [];
    const canvas: FakeCanvas = {
        calls,
        getContext: (contextId: string, contextOptions?: object): unknown => {
            calls.push({
                contextId,
                height: canvas.height,
                options: contextOptions,
                width: canvas.width
            });

            if (options.onGetContext !== undefined) {
                return options.onGetContext(contextId, contextOptions);
            }

            if (contextId === '2d') {
                if (options.context2d !== undefined) {
                    return options.context2d;
                }

                if (options.desynchronized2d !== undefined) {
                    const requested =
                        contextOptions !== undefined &&
                        Reflect.get(contextOptions, 'desynchronized') === true;

                    return {
                        fillRect: (): void => undefined,
                        getContextAttributes: (): {
                            readonly desynchronized: boolean;
                        } => ({
                            desynchronized:
                                options.desynchronized2d === true && requested
                        })
                    };
                }

                return null;
            }

            if (contextId === 'webgl') {
                return options.webgl ?? null;
            }

            if (contextId === 'webgl2') {
                return options.webgl2 ?? null;
            }

            return null;
        },
        height: 150,
        width: 300
    };

    return canvas;
}

/**
 * Stand-in for AudioContext bound to one createFakeAudioContext call.
 */
class FakeProbeAudioContext implements AudioContextLike {
    public readonly audioWorklet?: unknown;
    public readonly baseLatency?: number;
    public readonly destination = { maxChannelCount: 6 };
    public readonly outputLatency?: number;
    public readonly sampleRate = 48_000;
    public state = 'suspended';
    private readonly options: FakeAudioOptions;
    private readonly record: FakeAudioRecord;

    public constructor(
        binding: FakeAudioBinding,
        contextOptions: AudioContextOptions
    ) {
        const { made, options } = binding;

        this.options = options;

        if (options.audioWorklet !== undefined) {
            this.audioWorklet = options.audioWorklet;
        }

        if (options.baseLatency !== undefined) {
            this.baseLatency = options.baseLatency;
        }

        if (options.outputLatency !== undefined) {
            this.outputLatency = options.outputLatency;
        }

        this.record = {
            closed: false,
            latencyHint: contextOptions.latencyHint,
            state: this.state
        };
        made.push(this.record);
    }

    public async close(): Promise<void> {
        this.record.closed = true;

        if (this.options.closeHangs === true) {
            return neverSettles();
        }

        if (this.options.closeError !== undefined) {
            throw this.options.closeError;
        }

        this.state = 'closed';
        this.record.state = 'closed';
    }

    public async resume(): Promise<void> {
        if (this.options.resumeHangs === true) {
            return neverSettles();
        }

        if (this.options.resumeError !== undefined) {
            throw this.options.resumeError;
        }

        this.state = 'running';
        this.record.state = 'running';
    }
}

/**
 * Promise executor that never calls its settlers.
 */
function keepPending(): void {
    // Intentionally never settles: models a browser call that hangs.
}

/**
 * Create a promise that never settles, standing in for a hung browser call.
 * @returns A forever-pending promise.
 */
async function neverSettles(): Promise<void> {
    return new Promise<void>(keepPending);
}

/**
 * Create a fake AudioContext class that transitions to closed on close().
 * @param options - Latencies, worklet and whether resume or close fails or hangs.
 * @returns The class and the contexts it made.
 */
export function createFakeAudioContext(options: FakeAudioOptions): {
    readonly Context: AudioContextStatic;
    readonly made: FakeAudioRecord[];
} {
    const made: FakeAudioRecord[] = [];

    return {
        Context: FakeProbeAudioContext.bind(null, { made, options }),
        made
    };
}

/**
 * Resolve an override field, preserving an explicit undefined override while
 * falling back to the default when the property was omitted.
 * @param overrides - Partial scope overrides.
 * @param key - Scope property key.
 * @param fallback - Default value when key is omitted.
 * @returns The chosen value.
 */
function pickOverride<K extends keyof ProbeScope>(
    overrides: FakeScopeOverrides,
    key: K,
    fallback: ProbeScope[K] | undefined
): ProbeScope[K] | undefined {
    return Object.prototype.hasOwnProperty.call(overrides, key)
        ? overrides[key]
        : fallback;
}

/**
 * Create a fake browser scope for a capable Cast device with tracked timers,
 * animation frames and created elements.
 * @param overrides - Members to replace; pass undefined to remove an optional API.
 * @returns The tracked fake scope.
 */
export function createFakeScope(overrides: FakeScopeOverrides = {}): FakeScope {
    const activeRafs = new Set<number>();
    const activeTimers = new Map<
        number,
        ReturnType<typeof globalThis.setTimeout>
    >();
    const createdElements: string[] = [];
    let cancelledRafs = 0;
    let clearedTimers = 0;
    let frameTime = 1000;
    let nextRafId = 1;
    let nextTimerId = 1;

    const audioContext = pickOverride(
        overrides,
        'AudioContext',
        createFakeAudioContext({
            audioWorklet: {},
            baseLatency: 0.0854,
            outputLatency: 0.305
        }).Context
    );
    const audioDecoder = pickOverride(overrides, 'AudioDecoder', {
        isConfigSupported: async (config) =>
            Promise.resolve({ supported: config.codec === 'opus' })
    });
    const compressionStream = pickOverride(
        overrides,
        'CompressionStream',
        globalThis.CompressionStream
    );
    const crossOriginIsolated = pickOverride(
        overrides,
        'crossOriginIsolated',
        undefined
    );
    const managedMediaSource = pickOverride(
        overrides,
        'ManagedMediaSource',
        undefined
    );
    const matchMedia = pickOverride(
        overrides,
        'matchMedia',
        (query: string) => ({
            matches: query === '(color-gamut: p3)'
        })
    );
    const mediaSource = pickOverride(overrides, 'MediaSource', {
        canConstructInDedicatedWorker: true,
        isTypeSupported: (type: string): boolean => type.includes('avc1')
    });
    const mediaStreamTrackGenerator = pickOverride(
        overrides,
        'MediaStreamTrackGenerator',
        undefined
    );
    const offscreenCanvas = pickOverride(
        overrides,
        'OffscreenCanvas',
        undefined
    );
    const rtcPeerConnection = pickOverride(overrides, 'RTCPeerConnection', {});
    const rtcRtpReceiver = pickOverride(overrides, 'RTCRtpReceiver', {
        getCapabilities: (kind: string) =>
            kind === 'video'
                ? {
                      codecs: [
                          { mimeType: 'video/VP8' },
                          {
                              mimeType: 'video/H264',
                              sdpFmtpLine: 'profile-level-id=640c1f'
                          },
                          { mimeType: 'video/H264' }
                      ]
                  }
                : {
                      codecs: [
                          { channels: 2, mimeType: 'audio/opus' },
                          { mimeType: 'audio/PCMU' }
                      ]
                  },
        prototype: createWebIdlPrototype([
            'jitterBufferTarget',
            'playoutDelayHint'
        ])
    });
    const rtcRtpScriptTransform = pickOverride(
        overrides,
        'RTCRtpScriptTransform',
        undefined
    );
    const rtcRtpTransceiver = pickOverride(overrides, 'RTCRtpTransceiver', {
        prototype: {
            setCodecPreferences: (): void => undefined
        }
    });
    const videoDecoder = pickOverride(overrides, 'VideoDecoder', {
        isConfigSupported: async (config) =>
            Promise.resolve({ supported: config.codec.startsWith('avc1') })
    });
    const videoFrame = pickOverride(overrides, 'VideoFrame', undefined);
    const webTransport = pickOverride(overrides, 'WebTransport', undefined);

    return {
        activeRafCount: (): number => activeRafs.size,
        activeTimerCount: (): number => activeTimers.size,
        ...(audioContext === undefined ? {} : { AudioContext: audioContext }),
        ...(audioDecoder === undefined ? {} : { AudioDecoder: audioDecoder }),
        cancelAnimationFrame:
            overrides.cancelAnimationFrame ??
            ((id: number): void => {
                cancelledRafs += 1;
                activeRafs.delete(id);
            }),
        cancelAnimationFrameCalls: (): number => cancelledRafs,
        clearTimeout:
            overrides.clearTimeout ??
            ((id: number): void => {
                clearedTimers += 1;

                const handle = activeTimers.get(id);

                if (handle !== undefined) {
                    activeTimers.delete(id);
                    globalThis.clearTimeout(handle);
                }
            }),
        clearTimeoutCalls: (): number => clearedTimers,
        ...(compressionStream === undefined
            ? {}
            : { CompressionStream: compressionStream }),
        createdElements,
        ...(crossOriginIsolated === undefined ? {} : { crossOriginIsolated }),
        devicePixelRatio: overrides.devicePixelRatio ?? 2,
        document: overrides.document ?? {
            createElement: (tagName: string): unknown => {
                createdElements.push(tagName);

                if (tagName === 'canvas') {
                    return createFakeCanvas({
                        desynchronized2d: true,
                        webgl2: createFakeGl({
                            astc: false,
                            debug: true,
                            s3tc: false
                        })
                    });
                }

                if (tagName === 'video') {
                    return {
                        canPlayType: (type: string): string =>
                            type.includes('avc1') ? 'probably' : '',
                        getVideoPlaybackQuality: (): object => ({}),
                        requestVideoFrameCallback: (): number => 0
                    };
                }

                return {};
            }
        },
        innerHeight: overrides.innerHeight ?? 540,
        innerWidth: overrides.innerWidth ?? 960,
        isSecureContext: overrides.isSecureContext ?? true,
        ...(managedMediaSource === undefined
            ? {}
            : { ManagedMediaSource: managedMediaSource }),
        ...(matchMedia === undefined ? {} : { matchMedia }),
        ...(mediaSource === undefined ? {} : { MediaSource: mediaSource }),
        ...(mediaStreamTrackGenerator === undefined
            ? {}
            : { MediaStreamTrackGenerator: mediaStreamTrackGenerator }),
        navigator: overrides.navigator ?? {
            deviceMemory: 2,
            hardwareConcurrency: 4,
            mediaCapabilities: {
                decodingInfo: async (configuration) =>
                    Promise.resolve({
                        powerEfficient: configuration.type === 'media-source',
                        smooth: true,
                        supported: true
                    })
            },
            userAgent: 'Mozilla/5.0 (Fuchsia) CrKey/1.56.500000',
            userAgentData: {
                getHighEntropyValues: async (hints: string[]) =>
                    Promise.resolve({ asked: hints.length, model: 'Fake TV' })
            }
        },
        ...(offscreenCanvas === undefined
            ? {}
            : { OffscreenCanvas: offscreenCanvas }),
        requestAnimationFrame:
            overrides.requestAnimationFrame ??
            ((onFrame: (time: number) => void): number => {
                const id = nextRafId;

                nextRafId += 1;
                frameTime += 16;

                const time = frameTime;

                activeRafs.add(id);
                queueMicrotask(() => {
                    if (!activeRafs.delete(id)) {
                        return;
                    }

                    onFrame(time);
                });

                return id;
            }),
        ...(rtcPeerConnection === undefined
            ? {}
            : { RTCPeerConnection: rtcPeerConnection }),
        ...(rtcRtpReceiver === undefined
            ? {}
            : { RTCRtpReceiver: rtcRtpReceiver }),
        ...(rtcRtpScriptTransform === undefined
            ? {}
            : { RTCRtpScriptTransform: rtcRtpScriptTransform }),
        ...(rtcRtpTransceiver === undefined
            ? {}
            : { RTCRtpTransceiver: rtcRtpTransceiver }),
        screen: overrides.screen ?? {
            colorDepth: 24,
            height: 1080,
            width: 1920
        },
        setTimeout:
            overrides.setTimeout ??
            ((handler: () => void, timeout: number): number => {
                const id = nextTimerId;

                nextTimerId += 1;

                const handle = globalThis.setTimeout(() => {
                    activeTimers.delete(id);
                    handler();
                }, timeout);

                activeTimers.set(id, handle);

                return id;
            }),
        ...(videoDecoder === undefined ? {} : { VideoDecoder: videoDecoder }),
        ...(videoFrame === undefined ? {} : { VideoFrame: videoFrame }),
        ...(webTransport === undefined ? {} : { WebTransport: webTransport })
    };
}
