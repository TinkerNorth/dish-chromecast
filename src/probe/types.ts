export interface DecoderSupportLike {
    readonly supported?: boolean;
}

export interface VideoDecoderStatic {
    readonly isConfigSupported: (
        config: VideoDecoderConfig
    ) => Promise<DecoderSupportLike>;
}

export interface AudioDecoderStatic {
    readonly isConfigSupported: (
        config: AudioDecoderConfig
    ) => Promise<DecoderSupportLike>;
}

export interface MediaSourceStatic {
    readonly canConstructInDedicatedWorker?: boolean;
    readonly isTypeSupported: (type: string) => boolean;
}

export interface DecodingInfoLike {
    readonly powerEfficient: boolean;
    readonly smooth: boolean;
    readonly supported: boolean;
}

export interface MediaCapabilitiesLike {
    readonly decodingInfo: (
        configuration: MediaDecodingConfiguration
    ) => Promise<DecodingInfoLike>;
}

export interface RtpCodecLike {
    readonly channels?: number;
    readonly mimeType: string;
    readonly sdpFmtpLine?: string;
}

export interface RtpCapabilitiesLike {
    readonly codecs: readonly RtpCodecLike[];
}

export interface RtpReceiverStatic {
    readonly getCapabilities?: (kind: string) => RtpCapabilitiesLike | null;
    readonly prototype?: unknown;
}

export interface RtpTransceiverStatic {
    readonly prototype?: unknown;
}

export interface AudioContextLike {
    readonly audioWorklet?: unknown;
    readonly baseLatency?: number;
    readonly close: () => Promise<void>;
    readonly destination: { readonly maxChannelCount: number };
    readonly outputLatency?: number;
    readonly resume: () => Promise<void>;
    readonly sampleRate: number;
    readonly state: string;
}

export type AudioContextStatic = new (
    options: AudioContextOptions
) => AudioContextLike;

export interface UserAgentDataLike {
    readonly getHighEntropyValues?: (hints: string[]) => Promise<object>;
}

export interface MediaQueryResultLike {
    readonly matches: boolean;
}

export interface NavigatorLike {
    readonly deviceMemory?: number;
    readonly gpu?: unknown;
    readonly hardwareConcurrency: number;
    readonly mediaCapabilities?: MediaCapabilitiesLike;
    readonly userAgent: string;
    readonly userAgentData?: UserAgentDataLike;
}

export interface ProbeCancelSignal {
    readonly isCancelled: () => boolean;
    readonly onCancel: (listener: () => void) => () => void;
}

export interface ProbeCancelController {
    readonly cancel: () => void;
    readonly signal: ProbeCancelSignal;
}

/**
 * The part of the browser's global scope the capability probe reads. The live
 * page passes `window`; tests pass plain objects. Every API a Cast device may
 * lack is optional.
 */
export interface ProbeScope {
    readonly AudioContext?: AudioContextStatic;
    readonly AudioDecoder?: AudioDecoderStatic;
    readonly cancelAnimationFrame: (id: number) => void;
    readonly clearTimeout: (id: number) => void;
    readonly CompressionStream?: typeof CompressionStream;
    readonly crossOriginIsolated?: boolean;
    readonly devicePixelRatio: number;
    readonly document: { readonly createElement: (tagName: string) => unknown };
    readonly innerHeight: number;
    readonly innerWidth: number;
    readonly isSecureContext: boolean;
    readonly ManagedMediaSource?: unknown;
    readonly matchMedia?: (query: string) => MediaQueryResultLike;
    readonly MediaSource?: MediaSourceStatic;
    readonly MediaStreamTrackGenerator?: unknown;
    readonly navigator: NavigatorLike;
    readonly OffscreenCanvas?: unknown;
    readonly requestAnimationFrame: (
        callback: (time: number) => void
    ) => number;
    readonly RTCPeerConnection?: unknown;
    readonly RTCRtpReceiver?: RtpReceiverStatic;
    readonly RTCRtpScriptTransform?: unknown;
    readonly RTCRtpTransceiver?: RtpTransceiverStatic;
    readonly screen: {
        readonly colorDepth: number;
        readonly height: number;
        readonly width: number;
    };
    readonly setTimeout: (handler: () => void, timeout: number) => number;
    readonly VideoDecoder?: VideoDecoderStatic;
    readonly VideoFrame?: unknown;
    readonly WebTransport?: unknown;
}
