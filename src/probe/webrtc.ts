import type { JsonValue } from '../domain/report';
import type { ProbeScope, RtpCodecLike } from './types';

/**
 * Tell whether a value is a non-null object that exposes a named property on
 * itself or its prototype chain.
 * @param target - Candidate object or prototype.
 * @param property - Property name to check.
 * @returns True when property is in target.
 */
function hasProperty(target: unknown, property: string): boolean {
    return typeof target === 'object' && target !== null && property in target;
}

/**
 * Name an audio codec with its channel count when it has one.
 * @param codec - Codec from RTCRtpReceiver.getCapabilities.
 * @returns For example audio/opus/2.
 */
function audioCodecName(codec: RtpCodecLike): string {
    return codec.channels === undefined
        ? codec.mimeType
        : `${codec.mimeType}/${String(codec.channels)}`;
}

/**
 * Collect unique, non-empty H.264 SDP format parameter lines from video codecs,
 * matching the MIME type case-insensitively.
 * @param codecs - Video codecs from RTCRtpReceiver.getCapabilities.
 * @returns Deduplicated non-empty sdpFmtpLine strings.
 */
function h264ProfilesFrom(codecs: readonly RtpCodecLike[]): string[] {
    const profiles = new Set<string>();

    for (const codec of codecs) {
        if (
            codec.mimeType.toLowerCase() === 'video/h264' &&
            codec.sdpFmtpLine !== undefined &&
            codec.sdpFmtpLine !== ''
        ) {
            profiles.add(codec.sdpFmtpLine);
        }
    }

    return [...profiles];
}

/**
 * Collect what a WebRTC receiver on this device can take.
 * @param scope - Browser scope.
 * @returns Codecs, H.264 profiles and the receiver's latency controls, or available false.
 */
export function collectWebRtc(scope: ProbeScope): JsonValue {
    const receiver = scope.RTCRtpReceiver;

    if (scope.RTCPeerConnection === undefined || receiver === undefined) {
        return { available: false };
    }

    let videoCodecs: readonly RtpCodecLike[] = [];
    let audioCodecs: readonly RtpCodecLike[] = [];

    if (typeof receiver.getCapabilities === 'function') {
        videoCodecs = receiver.getCapabilities('video')?.codecs ?? [];
        audioCodecs = receiver.getCapabilities('audio')?.codecs ?? [];
    }

    const prototype = receiver.prototype;

    return {
        audioCodecs: [...new Set(audioCodecs.map(audioCodecName))],
        available: true,
        encodedStreams: hasProperty(prototype, 'createEncodedStreams'),
        h264Profiles: h264ProfilesFrom(videoCodecs),
        jitterBufferTarget: hasProperty(prototype, 'jitterBufferTarget'),
        playoutDelayHint: hasProperty(prototype, 'playoutDelayHint'),
        scriptTransform: scope.RTCRtpScriptTransform !== undefined,
        setCodecPreferences: hasProperty(
            scope.RTCRtpTransceiver?.prototype,
            'setCodecPreferences'
        ),
        videoCodecs: [...new Set(videoCodecs.map((codec) => codec.mimeType))]
    };
}
