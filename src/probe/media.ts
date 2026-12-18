import { describeError, type JsonValue } from '../domain/report';
import { isVideoElement } from './guards';
import { buildOpusHead, OPUS_SURROUND_5_1 } from './opusHead';
import type {
    AudioDecoderStatic,
    MediaCapabilitiesLike,
    ProbeScope,
    VideoDecoderStatic
} from './types';

const VIDEO_CODECS = [
    ['h264High', 'avc1.640028'],
    ['h264Main', 'avc1.4d4028'],
    ['hevcMain', 'hvc1.1.6.L120.90'],
    ['vp8', 'vp8'],
    ['vp9', 'vp09.00.41.08'],
    ['av1', 'av01.0.08M.08']
] as const;

interface AudioCase {
    readonly codec: string;
    readonly description?: Uint8Array<ArrayBuffer>;
    readonly name: string;
    readonly numberOfChannels: number;
}

const AUDIO_CODECS: readonly AudioCase[] = [
    { codec: 'mp4a.40.2', name: 'aacStereo', numberOfChannels: 2 },
    { codec: 'mp4a.40.2', name: 'aacSurround', numberOfChannels: 6 },
    { codec: 'opus', name: 'opusStereo', numberOfChannels: 2 },
    {
        codec: 'opus',
        description: buildOpusHead(OPUS_SURROUND_5_1),
        name: 'opusSurround',
        numberOfChannels: 6
    }
];

const MSE_TYPES = [
    ['h264High', 'video/mp4; codecs="avc1.640028"'],
    ['h264Main', 'video/mp4; codecs="avc1.4d4028"'],
    ['hevcMain', 'video/mp4; codecs="hvc1.1.6.L120.90"'],
    ['vp9Webm', 'video/webm; codecs="vp9"'],
    ['vp9Mp4', 'video/mp4; codecs="vp09.00.41.08"'],
    ['av1Mp4', 'video/mp4; codecs="av01.0.08M.08"'],
    ['aacLc', 'audio/mp4; codecs="mp4a.40.2"'],
    ['opusWebm', 'audio/webm; codecs="opus"'],
    ['opusMp4', 'audio/mp4; codecs="opus"']
] as const;

const HD = { bitrate: 20_000_000, height: 1080, width: 1920 } as const;
const UHD = { bitrate: 40_000_000, height: 2160, width: 3840 } as const;

const DECODING_CASES = [
    ['mseH264_1080p60', 'media-source', 'video/mp4; codecs="avc1.640028"', HD],
    [
        'mseHevc_1080p60',
        'media-source',
        'video/mp4; codecs="hvc1.1.6.L120.90"',
        HD
    ],
    [
        'mseVp9_1080p60',
        'media-source',
        'video/webm; codecs="vp09.00.41.08"',
        HD
    ],
    ['mseAv1_1080p60', 'media-source', 'video/mp4; codecs="av01.0.08M.08"', HD],
    [
        'mseHevc_2160p60',
        'media-source',
        'video/mp4; codecs="hvc1.1.6.L153.90"',
        UHD
    ],
    [
        'mseVp9_2160p60',
        'media-source',
        'video/webm; codecs="vp09.00.51.08"',
        UHD
    ],
    [
        'mseAv1_2160p60',
        'media-source',
        'video/mp4; codecs="av01.0.13M.08"',
        UHD
    ],
    ['webrtcH264_1080p60', 'webrtc', 'video/h264', HD],
    ['webrtcH265_1080p60', 'webrtc', 'video/h265', HD],
    ['webrtcVp8_1080p60', 'webrtc', 'video/vp8', HD],
    ['webrtcVp9_1080p60', 'webrtc', 'video/vp9', HD],
    ['webrtcAv1_1080p60', 'webrtc', 'video/av1', HD]
] as const;

const PLAY_TYPES = [
    ['h264Mp4', 'video/mp4; codecs="avc1.640028"'],
    ['hevcMp4', 'video/mp4; codecs="hvc1.1.6.L120.90"'],
    ['hls', 'application/vnd.apple.mpegurl']
] as const;

/**
 * Ask whether a video decoder configuration is supported.
 * @param decoder - The VideoDecoder class.
 * @param codec - WebCodecs codec string.
 * @param hardwareAcceleration - Decoder preference.
 * @returns True or false, or the error text when the question itself failed.
 */
async function videoSupport(
    decoder: VideoDecoderStatic,
    codec: string,
    hardwareAcceleration: HardwareAcceleration
): Promise<JsonValue> {
    try {
        const support = await decoder.isConfigSupported({
            codec,
            codedHeight: HD.height,
            codedWidth: HD.width,
            hardwareAcceleration,
            optimizeForLatency: true
        });

        return support.supported === true;
    } catch (error) {
        return describeError(error);
    }
}

/**
 * Ask whether an audio decoder configuration is supported.
 * @param decoder - The AudioDecoder class.
 * @param audioCase - Codec, channel count and, where the codec needs it, its header.
 * @returns True or false, or the error text when the question itself failed.
 */
async function audioSupport(
    decoder: AudioDecoderStatic,
    audioCase: AudioCase
): Promise<JsonValue> {
    const { codec, description, numberOfChannels } = audioCase;

    try {
        const support = await decoder.isConfigSupported({
            codec,
            numberOfChannels,
            sampleRate: 48_000,
            ...(description === undefined ? {} : { description })
        });

        return support.supported === true;
    } catch (error) {
        return describeError(error);
    }
}

/**
 * Collect which codecs WebCodecs decodes, with and without hardware.
 * @param scope - Browser scope.
 * @returns Per-codec video and audio answers, or why WebCodecs is missing.
 */
export async function collectWebCodecs(scope: ProbeScope): Promise<JsonValue> {
    const { AudioDecoder, VideoDecoder } = scope;

    if (VideoDecoder === undefined) {
        return {
            available: false,
            reason: scope.isSecureContext
                ? 'not offered by this device'
                : 'needs a secure (HTTPS) page'
        };
    }

    const video: Record<string, JsonValue> = {};

    for (const [name, codec] of VIDEO_CODECS) {
        video[name] = {
            any: await videoSupport(VideoDecoder, codec, 'no-preference'),
            hardware: await videoSupport(VideoDecoder, codec, 'prefer-hardware')
        };
    }

    const audio: Record<string, JsonValue> = {};

    if (AudioDecoder !== undefined) {
        for (const audioCase of AUDIO_CODECS) {
            audio[audioCase.name] = await audioSupport(AudioDecoder, audioCase);
        }
    }

    return {
        audio: AudioDecoder === undefined ? null : audio,
        available: true,
        video
    };
}

/**
 * Collect which stream formats Media Source Extensions accept.
 * @param scope - Browser scope.
 * @returns One answer per type, plus Managed and worker MSE, or available false.
 */
export function collectMediaSource(scope: ProbeScope): JsonValue {
    const { MediaSource } = scope;

    if (MediaSource === undefined) {
        return { available: false };
    }

    const types: Record<string, JsonValue> = {};

    for (const [name, type] of MSE_TYPES) {
        types[name] = MediaSource.isTypeSupported(type);
    }

    return {
        available: true,
        managed: scope.ManagedMediaSource !== undefined,
        types,
        worker: MediaSource.canConstructInDedicatedWorker === true
    };
}

/**
 * Ask the media capabilities API about one stream.
 * @param capabilities - navigator.mediaCapabilities.
 * @param configuration - Stream description.
 * @returns Supported, smooth and power-efficient flags, or the error text.
 */
async function decodingCase(
    capabilities: MediaCapabilitiesLike,
    configuration: MediaDecodingConfiguration
): Promise<JsonValue> {
    try {
        const info = await capabilities.decodingInfo(configuration);

        return {
            powerEfficient: info.powerEfficient,
            smooth: info.smooth,
            supported: info.supported
        };
    } catch (error) {
        return describeError(error);
    }
}

/**
 * Collect whether 60 fps streams decode smoothly, through MSE and through WebRTC.
 * @param scope - Browser scope.
 * @returns One answer per stream, or available false.
 */
export async function collectDecodingInfo(
    scope: ProbeScope
): Promise<JsonValue> {
    const capabilities = scope.navigator.mediaCapabilities;

    if (capabilities === undefined) {
        return { available: false };
    }

    const results: Record<string, JsonValue> = {};

    for (const [name, type, contentType, size] of DECODING_CASES) {
        results[name] = await decodingCase(capabilities, {
            type,
            video: {
                bitrate: size.bitrate,
                contentType,
                framerate: 60,
                height: size.height,
                width: size.width
            }
        });
    }

    return { available: true, results };
}

/**
 * Collect what a plain video element plays and whether it reports frames.
 * @param scope - Browser scope.
 * @returns canPlayType answers and requestVideoFrameCallback support, or available false.
 */
export function collectVideo(scope: ProbeScope): JsonValue {
    const element = scope.document.createElement('video');

    if (!isVideoElement(element)) {
        return { available: false };
    }

    const canPlay: Record<string, JsonValue> = {};

    for (const [name, type] of PLAY_TYPES) {
        canPlay[name] = element.canPlayType(type);
    }

    return {
        available: true,
        canPlay,
        frameCallback:
            scope.HTMLVideoElement !== undefined &&
            'requestVideoFrameCallback' in scope.HTMLVideoElement.prototype
    };
}
