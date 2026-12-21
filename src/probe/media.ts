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

const VIDEO_CODECS = Object.freeze([
    ['h264High', 'avc1.64002a'],
    ['h264Main', 'avc1.4d402a'],
    ['hevcMain', 'hvc1.1.6.L123.B0'],
    ['vp8', 'vp8'],
    ['vp9', 'vp09.00.41.08'],
    ['av1', 'av01.0.09M.08']
] as const);

interface AudioCase {
    readonly buildDescription?: () => Uint8Array<ArrayBuffer>;
    readonly codec: string;
    readonly name: string;
    readonly numberOfChannels: number;
}

const AUDIO_CODECS: readonly AudioCase[] = Object.freeze([
    Object.freeze({
        codec: 'mp4a.40.2',
        name: 'aacStereo',
        numberOfChannels: 2
    }),
    Object.freeze({
        codec: 'mp4a.40.2',
        name: 'aacSurround',
        numberOfChannels: 6
    }),
    Object.freeze({
        codec: 'opus',
        name: 'opusStereo',
        numberOfChannels: 2
    }),
    Object.freeze({
        buildDescription: (): Uint8Array<ArrayBuffer> =>
            buildOpusHead(OPUS_SURROUND_5_1),
        codec: 'opus',
        name: 'opusSurround',
        numberOfChannels: 6
    })
]);

const MSE_TYPES = Object.freeze([
    ['h264High', 'video/mp4; codecs="avc1.64002a"'],
    ['h264Main', 'video/mp4; codecs="avc1.4d402a"'],
    ['hevcMain', 'video/mp4; codecs="hvc1.1.6.L123.B0"'],
    ['vp9Webm', 'video/webm; codecs="vp09.00.41.08"'],
    ['vp9Mp4', 'video/mp4; codecs="vp09.00.41.08"'],
    ['av1Mp4', 'video/mp4; codecs="av01.0.09M.08"'],
    ['aacLc', 'audio/mp4; codecs="mp4a.40.2"'],
    ['opusWebm', 'audio/webm; codecs="opus"'],
    ['opusMp4', 'audio/mp4; codecs="opus"']
] as const);

const HD = Object.freeze({ bitrate: 20_000_000, height: 1080, width: 1920 });
const UHD = Object.freeze({ bitrate: 40_000_000, height: 2160, width: 3840 });

interface DecodingSize {
    readonly bitrate: number;
    readonly height: number;
    readonly width: number;
}

type DecodingCase = readonly [
    string,
    'media-source' | 'webrtc',
    string,
    DecodingSize
];

const FIRST_WEBRTC_NAME = 'webrtcH264_1080p60';

const INITIAL_DECODING_CASES: readonly DecodingCase[] = Object.freeze([
    ['mseH264_1080p60', 'media-source', 'video/mp4; codecs="avc1.64002a"', HD],
    [
        'mseHevc_1080p60',
        'media-source',
        'video/mp4; codecs="hvc1.1.6.L123.B0"',
        HD
    ],
    [
        'mseVp9_1080p60',
        'media-source',
        'video/webm; codecs="vp09.00.41.08"',
        HD
    ],
    ['mseAv1_1080p60', 'media-source', 'video/mp4; codecs="av01.0.09M.08"', HD],
    [
        'mseHevc_2160p60',
        'media-source',
        'video/mp4; codecs="hvc1.1.6.L153.B0"',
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
    [FIRST_WEBRTC_NAME, 'webrtc', 'video/h264', HD]
]);

const EXTRA_WEBRTC_DECODING_CASES: readonly DecodingCase[] = Object.freeze([
    ['webrtcH265_1080p60', 'webrtc', 'video/h265', HD],
    ['webrtcVp8_1080p60', 'webrtc', 'video/vp8', HD],
    ['webrtcVp9_1080p60', 'webrtc', 'video/vp9', HD],
    ['webrtcAv1_1080p60', 'webrtc', 'video/av1', HD]
]);

const PLAY_TYPES = Object.freeze([
    ['h264Mp4', 'video/mp4; codecs="avc1.64002a"'],
    ['hevcMp4', 'video/mp4; codecs="hvc1.1.6.L123.B0"'],
    ['hls', 'application/vnd.apple.mpegurl']
] as const);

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
    const { buildDescription, codec, numberOfChannels } = audioCase;
    const config: AudioDecoderConfig =
        buildDescription === undefined
            ? { codec, numberOfChannels, sampleRate: 48_000 }
            : {
                  codec,
                  description: buildDescription(),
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
 * Pair a video codec name with its resolved `'no-preference'` and
 * `'prefer-hardware'` decoder answers.
 * @param name - Report key for this video codec.
 * @param anyPromise - Pending `'no-preference'` check.
 * @param hardwarePromise - Pending `'prefer-hardware'` check.
 * @returns Key-value entry preserving report key order.
 */
async function videoCodecEntry(
    name: string,
    anyPromise: Promise<JsonValue>,
    hardwarePromise: Promise<JsonValue>
): Promise<readonly [string, JsonValue]> {
    const [any, hardware] = await Promise.all([anyPromise, hardwarePromise]);

    return [name, { any, hardware }];
}

/**
 * Pair an audio codec name with its resolved decoder answer.
 * @param name - Report key for this audio codec.
 * @param supportPromise - Pending audio support check.
 * @returns Key-value entry preserving report key order.
 */
async function audioCodecEntry(
    name: string,
    supportPromise: Promise<JsonValue>
): Promise<readonly [string, JsonValue]> {
    return [name, await supportPromise];
}

/**
 * Collect which video and audio codecs WebCodecs decodes, running all 12
 * video and 4 audio decoder queries concurrently while preserving canonical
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

    for (const [name, codec] of VIDEO_CODECS) {
        if (isCancelled(signal)) {
            break;
        }

        const anyPromise = videoSupport(VideoDecoder, codec, 'no-preference');

        if (isCancelled(signal)) {
            break;
        }

        const hardwarePromise = videoSupport(
            VideoDecoder,
            codec,
            'prefer-hardware'
        );

        videoTasks.push(videoCodecEntry(name, anyPromise, hardwarePromise));
    }

    const audioTasks: Promise<readonly [string, JsonValue]>[] = [];

    if (AudioDecoder !== undefined) {
        for (const audioCase of AUDIO_CODECS) {
            if (isCancelled(signal)) {
                break;
            }

            audioTasks.push(
                audioCodecEntry(
                    audioCase.name,
                    audioSupport(AudioDecoder, audioCase)
                )
            );
        }
    }

    const [videoEntries, audioEntries] = await Promise.all([
        Promise.all(videoTasks),
        Promise.all(audioTasks)
    ]);
    const video: Record<string, JsonValue> = Object.fromEntries(videoEntries);

    return {
        audio:
            AudioDecoder === undefined
                ? null
                : Object.fromEntries(audioEntries),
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
 * Query one decodingInfo case and pair the report key with its result.
 * @param capabilities - navigator.mediaCapabilities.
 * @param entry - Case tuple describing the stream.
 * @returns Key-value entry preserving canonical ordering.
 */
async function decodingEntry(
    capabilities: MediaCapabilitiesLike,
    entry: DecodingCase
): Promise<readonly [string, JsonValue]> {
    const [name, type, contentType, size] = entry;
    const answer = await decodingCase(capabilities, {
        type,
        video: {
            bitrate: size.bitrate,
            contentType,
            framerate: 60,
            height: size.height,
            width: size.width
        }
    });

    return [name, answer];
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
        const extraEntries = await runDecodingBatch(
            capabilities,
            EXTRA_WEBRTC_DECODING_CASES,
            signal
        );

        for (const [name, answer] of extraEntries) {
            results[name] = answer;
        }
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
