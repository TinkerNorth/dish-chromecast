import { buildOpusHead, OPUS_SURROUND_5_1 } from '../domain/opusHead';
import { describeError, type JsonValue } from '../domain/report';
import { hasMethod, isVideoElement } from './guards';
import type {
    AudioDecoderStatic,
    MediaCapabilitiesLike,
    ProbeCancelSignal,
    ProbeScope,
    VideoDecoderStatic
} from './types';

const PQ_COLOR_SPACE = {
    fullRange: false,
    matrix: 'bt2020-ncl',
    primaries: 'bt2020',
    transfer: 'pq'
};

const C_AVC_42 = 'avc1.64002a';
const C_AVC_42M = 'avc1.4d402a';
const C_AVC_52 = 'avc1.640034';
const C_HEVC_41 = 'hvc1.1.6.L123.B0';
const C_HEVC_51 = 'hvc1.1.6.L153.B0';
const C_HEVC_PQ = 'hvc1.2.4.L153.B0';
const C_VP9_41 = 'vp09.00.41.08';
const C_VP9_51 = 'vp09.00.51.08';
const C_AV1_41 = 'av01.0.09M.08';
const C_AV1_51 = 'av01.0.13M.08';
const C_AV1_PQ = 'av01.0.12M.10';

const codecMime = (container: string, codec: string): string =>
    `${container}; codecs="${codec}"`;
const mp4 = (codec: string): string => codecMime('video/mp4', codec);
const webm = (codec: string): string => codecMime('video/webm', codec);

type DecodingSize = readonly [number, number, number, number, string, boolean?];

const HD: DecodingSize = [1920, 1080, 60, 20_000_000, '1080p60'];
const HD120: DecodingSize = [1920, 1080, 120, 30_000_000, '1080p120'];
const UHD: DecodingSize = [3840, 2160, 60, 40_000_000, '2160p60'];
const UHD_HDR: DecodingSize = [3840, 2160, 60, 50_000_000, '2160p60', true];

type VideoCodecCase = readonly [string, string, DecodingSize?];

const VIDEO_CODECS: readonly VideoCodecCase[] = [
    ['h264High', C_AVC_42],
    ['h264Main', C_AVC_42M],
    ['hevcMain', C_HEVC_41],
    ['vp8', 'vp8'],
    ['vp9', C_VP9_41],
    ['av1', C_AV1_41],
    ['h264_2160p', C_AVC_52, UHD],
    ['hevc_2160p', C_HEVC_51, UHD],
    ['hevc10Pq_2160p', C_HEVC_PQ, UHD_HDR],
    ['av1_2160p', C_AV1_51, UHD],
    ['av1_10Pq_2160p', C_AV1_PQ, UHD_HDR]
];

type AudioCase = readonly [string, string, number, boolean?];

const AUDIO_CODECS: readonly AudioCase[] = [
    ['aacStereo', 'mp4a.40.2', 2],
    ['aacSurround', 'mp4a.40.2', 6],
    ['opusStereo', 'opus', 2],
    ['opusSurround', 'opus', 6, true]
];

const MSE_TYPES = [
    ['h264High', mp4(C_AVC_42)],
    ['h264Main', mp4(C_AVC_42M)],
    ['hevcMain', mp4(C_HEVC_41)],
    ['vp9Webm', webm(C_VP9_41)],
    ['vp9Mp4', mp4(C_VP9_41)],
    ['av1Mp4', mp4(C_AV1_41)],
    ['aacLc', codecMime('audio/mp4', 'mp4a.40.2')],
    ['opusWebm', codecMime('audio/webm', 'opus')],
    ['opusMp4', codecMime('audio/mp4', 'opus')]
] as const;

type DecodingCase = readonly [
    string,
    'media-source' | 'webrtc',
    string,
    DecodingSize
];

const mseCase = (
    name: string,
    contentType: string,
    size: DecodingSize
): DecodingCase => [`mse${name}_${size[4]}`, 'media-source', contentType, size];
const rtcCase = (name: string, size: DecodingSize): DecodingCase => [
    `webrtc${name}_${size[4]}`,
    'webrtc',
    `video/${name.toLowerCase()}`,
    size
];

const FIRST_WEBRTC_NAME = 'webrtcH264_1080p60';

const INITIAL_DECODING_CASES: readonly DecodingCase[] = [
    mseCase('H264', mp4(C_AVC_42), HD),
    mseCase('Hevc', mp4(C_HEVC_41), HD),
    mseCase('Vp9', webm(C_VP9_41), HD),
    mseCase('Av1', mp4(C_AV1_41), HD),
    mseCase('H264', mp4('avc1.640032'), HD120),
    mseCase('Hevc', mp4(C_HEVC_41), HD120),
    mseCase('H264', mp4(C_AVC_52), UHD),
    mseCase('Hevc', mp4(C_HEVC_51), UHD),
    mseCase('Vp9', webm(C_VP9_51), UHD),
    mseCase('Av1', mp4(C_AV1_51), UHD),
    mseCase('HevcHdr10', mp4(C_HEVC_PQ), UHD_HDR),
    mseCase('Av1Hdr10', mp4(C_AV1_PQ), UHD_HDR),
    rtcCase('H264', HD)
];

const EXTRA_WEBRTC_DECODING_CASES: readonly DecodingCase[] = [
    rtcCase('H265', HD),
    rtcCase('Vp8', HD),
    rtcCase('Vp9', HD),
    rtcCase('Av1', HD),
    rtcCase('H264', HD120),
    rtcCase('H264', UHD),
    rtcCase('H265', UHD),
    rtcCase('Av1', UHD)
];

const PLAY_TYPES = [
    ['h264Mp4', mp4(C_AVC_42)],
    ['hevcMp4', mp4(C_HEVC_41)],
    ['hls', 'application/vnd.apple.mpegurl']
] as const;

/**
 * Tell whether an optional probe cancel signal has already fired.
 * @param signal - Optional cancellation signal.
 * @returns True when cancellation has been requested.
 */
function isCancelled(signal: ProbeCancelSignal | undefined): boolean {
    return signal?.isCancelled() === true;
}

/**
 * Ask whether a video decoder configuration is supported.
 * @param decoder - The VideoDecoder class.
 * @param entry - Video codec probe tuple.
 * @param hardwareAcceleration - Decoder preference.
 * @returns True or false, or the error text when the question itself failed.
 */
async function videoSupport(
    decoder: VideoDecoderStatic,
    entry: VideoCodecCase,
    hardwareAcceleration: HardwareAcceleration
): Promise<JsonValue> {
    const [, codec, [codedWidth, codedHeight, , , , hdr10 = false] = HD] =
        entry;

    try {
        const config: VideoDecoderConfig = {
            codec,
            codedHeight,
            codedWidth,
            hardwareAcceleration,
            optimizeForLatency: true
        };

        if (hdr10) {
            Reflect.set(config, 'colorSpace', PQ_COLOR_SPACE);
        }

        const support = await decoder.isConfigSupported(config);

        return support.supported === true;
    } catch (error) {
        return describeError(error);
    }
}

/**
 * Ask whether an audio decoder configuration is supported, building a fresh
 * identification header buffer whenever the codec needs one.
 * @param decoder - The AudioDecoder class.
 * @param audioCase - Codec, channel count and optional header builder.
 * @returns True or false, or the error text when the question itself failed.
 */
async function audioSupport(
    decoder: AudioDecoderStatic,
    audioCase: AudioCase
): Promise<JsonValue> {
    const [, codec, numberOfChannels, surround = false] = audioCase;
    const config: AudioDecoderConfig = {
        codec,
        ...(surround ? { description: buildOpusHead(OPUS_SURROUND_5_1) } : {}),
        numberOfChannels,
        sampleRate: 48_000
    };

    try {
        const support = await decoder.isConfigSupported(config);

        return support.supported === true;
    } catch (error) {
        return describeError(error);
    }
}

/**
 * Collect which video and audio codecs WebCodecs decodes, running all
 * video and audio decoder queries concurrently while preserving canonical
 * output ordering and stopping dispatch early if cancelled.
 * @param scope - Browser scope.
 * @param signal - Optional cancellation signal.
 * @returns Per-codec video and audio answers, or why WebCodecs is missing.
 */
export async function collectWebCodecs(
    scope: ProbeScope,
    signal?: ProbeCancelSignal
): Promise<JsonValue> {
    const { AudioDecoder, VideoDecoder } = scope;

    if (VideoDecoder === undefined) {
        return {
            available: false,
            reason: scope.isSecureContext
                ? 'not offered by this device'
                : 'needs a secure (HTTPS) page'
        };
    }

    const videoTasks: Promise<readonly [string, JsonValue]>[] = [];

    for (const entry of VIDEO_CODECS) {
        if (isCancelled(signal)) {
            break;
        }

        const anyPromise = videoSupport(VideoDecoder, entry, 'no-preference');

        if (isCancelled(signal)) {
            break;
        }

        const hardwarePromise = videoSupport(
            VideoDecoder,
            entry,
            'prefer-hardware'
        );

        videoTasks.push(
            (async (): Promise<readonly [string, JsonValue]> => {
                const [any, hardware] = await Promise.all([
                    anyPromise,
                    hardwarePromise
                ]);

                return [entry[0], { any, hardware }];
            })()
        );
    }

    const audioTasks: Promise<readonly [string, JsonValue]>[] = [];

    if (AudioDecoder !== undefined) {
        for (const audioCase of AUDIO_CODECS) {
            if (isCancelled(signal)) {
                break;
            }

            audioTasks.push(
                (async (): Promise<readonly [string, JsonValue]> => [
                    audioCase[0],
                    await audioSupport(AudioDecoder, audioCase)
                ])()
            );
        }
    }

    const [videoEntries, audioEntries] = await Promise.all([
        Promise.all(videoTasks),
        Promise.all(audioTasks)
    ]);

    return {
        audio:
            AudioDecoder === undefined
                ? null
                : Object.fromEntries(audioEntries),
        available: true,
        video: Object.fromEntries(videoEntries)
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
 * Query one decodingInfo case and pair the report key with its result.
 * @param capabilities - navigator.mediaCapabilities.
 * @param entry - Case tuple describing the stream.
 * @returns Key-value entry preserving canonical ordering.
 */
async function decodingEntry(
    capabilities: MediaCapabilitiesLike,
    entry: DecodingCase
): Promise<readonly [string, JsonValue]> {
    const [
        name,
        type,
        contentType,
        [width, height, framerate, bitrate, , hdr]
    ] = entry;

    try {
        const info = await capabilities.decodingInfo({
            type,
            video: {
                bitrate,
                ...(hdr === true
                    ? {
                          colorGamut: 'rec2020',
                          hdrMetadataType: 'smpteSt2086',
                          transferFunction: 'pq'
                      }
                    : {}),
                contentType,
                framerate,
                height,
                width
            }
        });

        return [
            name,
            {
                powerEfficient: info.powerEfficient,
                smooth: info.smooth,
                supported: info.supported
            }
        ];
    } catch (error) {
        return [name, describeError(error)];
    }
}

/**
 * Dispatch a batch of decodingInfo queries concurrently, stopping dispatch
 * early if cancelled, and resolve them in canonical input order.
 * @param capabilities - navigator.mediaCapabilities.
 * @param cases - Decoding cases to query concurrently.
 * @param signal - Optional cancellation signal.
 * @returns Resolved key-value entries in input order.
 */
async function runDecodingBatch(
    capabilities: MediaCapabilitiesLike,
    cases: readonly DecodingCase[],
    signal?: ProbeCancelSignal
): Promise<(readonly [string, JsonValue])[]> {
    const tasks: Promise<readonly [string, JsonValue]>[] = [];

    for (const entry of cases) {
        if (isCancelled(signal)) {
            break;
        }

        tasks.push(decodingEntry(capabilities, entry));
    }

    return Promise.all(tasks);
}

/**
 * Collect whether 60 fps streams decode smoothly through MSE and WebRTC.
 * Runs all 7 MSE cases and the first WebRTC case concurrently; if WebRTC
 * decodingInfo is supported, runs the remaining 4 WebRTC cases concurrently.
 * Stops querying further WebRTC entries when the browser rejects the `'webrtc'`
 * decoding type (such as Chrome 90) so reports stay compact, and stops early
 * when cancelled.
 * @param scope - Browser scope.
 * @param signal - Optional cancellation signal.
 * @returns Per-stream answers and whether WebRTC decodingInfo is supported, or available false.
 */
export async function collectDecodingInfo(
    scope: ProbeScope,
    signal?: ProbeCancelSignal
): Promise<JsonValue> {
    const capabilities = scope.navigator.mediaCapabilities;

    if (capabilities === undefined) {
        return { available: false };
    }

    const initialEntries = await runDecodingBatch(
        capabilities,
        INITIAL_DECODING_CASES,
        signal
    );
    const results: Record<string, JsonValue> = {};
    let sawFirstWebrtc = false;
    let webrtcSupported = true;

    for (const [name, answer] of initialEntries) {
        if (name === FIRST_WEBRTC_NAME) {
            sawFirstWebrtc = true;

            if (
                typeof answer === 'string' &&
                answer.toLowerCase().includes('webrtc')
            ) {
                webrtcSupported = false;
                continue;
            }
        }

        results[name] = answer;
    }

    if (sawFirstWebrtc && webrtcSupported) {
        Object.assign(
            results,
            Object.fromEntries(
                await runDecodingBatch(
                    capabilities,
                    EXTRA_WEBRTC_DECODING_CASES,
                    signal
                )
            )
        );
    }

    return { available: true, results, webrtcSupported };
}

/**
 * Collect what a plain video element plays and whether it exposes frame
 * callbacks and playback quality counters.
 * @param scope - Browser scope.
 * @returns canPlayType answers, requestVideoFrameCallback and getVideoPlaybackQuality support, or available false.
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
        frameCallback: hasMethod(element, 'requestVideoFrameCallback'),
        playbackQuality: hasMethod(element, 'getVideoPlaybackQuality')
    };
}
