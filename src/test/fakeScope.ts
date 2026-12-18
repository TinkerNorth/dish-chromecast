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
    readonly debug: boolean;
    readonly s3tc: boolean;
}

export interface FakeCanvasOptions {
    readonly context2d?: unknown;
    readonly webgl?: unknown;
    readonly webgl2?: unknown;
}

export interface FakeAudioOptions {
    readonly audioWorklet?: unknown;
    readonly baseLatency?: number;
    readonly outputLatency?: number;
    readonly resumeError?: Error;
    readonly resumeHangs?: boolean;
}

/**
 * Create a fake WebGL context.
 * @param options - Which extensions it offers.
 * @returns An object shaped like a WebGL context.
 */
export function createFakeGl(options: FakeGlOptions): object {
    return {
        getExtension: (name: string): object | null => {
            if (name === 'WEBGL_debug_renderer_info') {
                return options.debug ? {} : null;
            }

            return name === 'WEBGL_compressed_texture_s3tc' && options.s3tc
                ? {}
                : null;
        },
        getParameter: (parameter: number): unknown =>
            GL_PARAMETERS.get(parameter),
        MAX_TEXTURE_SIZE: GL.MAX_TEXTURE_SIZE,
        RENDERER: GL.RENDERER,
        VENDOR: GL.VENDOR,
        VERSION: GL.VERSION
    };
}

/**
 * Create a fake canvas element.
 * @param options - The contexts getContext hands out.
 * @returns An object shaped like a canvas.
 */
export function createFakeCanvas(options: FakeCanvasOptions): object {
    const contexts = new Map<string, unknown>([
        ['2d', options.context2d ?? null],
        ['webgl', options.webgl ?? null],
        ['webgl2', options.webgl2 ?? null]
    ]);

    return {
        getContext: (contextId: string): unknown =>
            contexts.get(contextId) ?? null
    };
}

/**
 * Create a fake AudioContext class.
 * @param options - Latencies, worklet and whether resume fails.
 * @returns The class and the contexts it made.
 */
export function createFakeAudioContext(options: FakeAudioOptions): {
    readonly Context: AudioContextStatic;
    readonly made: { closed: boolean; latencyHint: unknown }[];
} {
    const made: { closed: boolean; latencyHint: unknown }[] = [];

    /**
     * Stand-in for AudioContext.
     */
    class FakeAudioContext implements AudioContextLike {
        public readonly audioWorklet = options.audioWorklet;
        public readonly baseLatency = options.baseLatency;
        public readonly destination = { maxChannelCount: 6 };
        public readonly outputLatency = options.outputLatency;
        public readonly sampleRate = 48_000;
        public state = 'suspended';
        private readonly record: { closed: boolean; latencyHint: unknown };

        public constructor(contextOptions: AudioContextOptions) {
            this.record = {
                closed: false,
                latencyHint: contextOptions.latencyHint
            };
            made.push(this.record);
        }

        public close(): Promise<void> {
            this.record.closed = true;

            return Promise.resolve();
        }

        public resume(): Promise<void> {
            if (options.resumeHangs === true) {
                return new Promise(() => undefined);
            }

            if (options.resumeError !== undefined) {
                return Promise.reject(options.resumeError);
            }

            this.state = 'running';

            return Promise.resolve();
        }
    }

    return { Context: FakeAudioContext, made };
}

/**
 * Create a fake browser scope for a capable Cast device.
 * @param overrides - Members to replace; pass undefined to remove an API.
 * @returns The scope.
 */
export function createFakeScope(
    overrides: Partial<ProbeScope> = {}
): ProbeScope {
    let frameTime = 1000;

    const base: ProbeScope = {
        AudioContext: createFakeAudioContext({
            audioWorklet: {},
            baseLatency: 0.0854,
            outputLatency: 0.305
        }).Context,
        AudioDecoder: {
            isConfigSupported: (config) =>
                Promise.resolve({ supported: config.codec === 'opus' })
        },
        CompressionStream: globalThis.CompressionStream,
        devicePixelRatio: 2,
        document: {
            createElement: (tagName: string): unknown => {
                if (tagName === 'canvas') {
                    return createFakeCanvas({
                        context2d: {
                            getContextAttributes: () => ({
                                desynchronized: true
                            })
                        },
                        webgl2: createFakeGl({ debug: true, s3tc: false })
                    });
                }

                return {
                    canPlayType: (type: string): string =>
                        type.includes('avc1') ? 'probably' : ''
                };
            }
        },
        HTMLVideoElement: {
            prototype: { requestVideoFrameCallback: (): number => 0 }
        },
        innerHeight: 540,
        innerWidth: 960,
        isSecureContext: true,
        MediaSource: {
            canConstructInDedicatedWorker: true,
            isTypeSupported: (type: string): boolean => type.includes('avc1')
        },
        navigator: {
            deviceMemory: 2,
            hardwareConcurrency: 4,
            mediaCapabilities: {
                decodingInfo: (configuration) =>
                    Promise.resolve({
                        powerEfficient: configuration.type === 'media-source',
                        smooth: true,
                        supported: true
                    })
            },
            userAgent: 'Mozilla/5.0 (Fuchsia) CrKey/1.56.500000',
            userAgentData: {
                getHighEntropyValues: (hints: string[]) =>
                    Promise.resolve({ asked: hints.length, model: 'Fake TV' })
            }
        },
        requestAnimationFrame: (onFrame: (time: number) => void): number => {
            frameTime += 16;

            const time = frameTime;

            queueMicrotask(() => {
                onFrame(time);
            });

            return time;
        },
        RTCPeerConnection: {},
        RTCRtpReceiver: {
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
            prototype: { jitterBufferTarget: null }
        },
        screen: { colorDepth: 24, height: 1080, width: 1920 },
        setTimeout: (handler: () => void, timeout: number): number =>
            Number(globalThis.setTimeout(handler, timeout)),
        VideoDecoder: {
            isConfigSupported: (config) =>
                Promise.resolve({ supported: config.codec.startsWith('avc1') })
        }
    };

    return { ...base, ...overrides };
}
