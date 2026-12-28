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
        const videoCap = receiver.getCapabilities('video');
        const audioCap = receiver.getCapabilities('audio');

        videoCodecs = videoCap === null ? [] : videoCap.codecs;
        audioCodecs = audioCap === null ? [] : audioCap.codecs;
    }

    const profiles = new Set<string>();

    for (const codec of videoCodecs) {
        if (
            codec.mimeType.toLowerCase() === 'video/h264' &&
            codec.sdpFmtpLine !== undefined &&
            codec.sdpFmtpLine !== ''
        ) {
            profiles.add(codec.sdpFmtpLine);
        }
    }

    const prototype = receiver.prototype;
    const transceiver = scope.RTCRtpTransceiver;

    return {
        audioCodecs: [
            ...new Set(
                audioCodecs.map((codec) =>
                    codec.channels === undefined
                        ? codec.mimeType
                        : `${codec.mimeType}/${String(codec.channels)}`
                )
            )
        ],
        available: true,
        encodedStreams: hasProperty(prototype, 'createEncodedStreams'),
        h264Profiles: [...profiles],
        jitterBufferTarget: hasProperty(prototype, 'jitterBufferTarget'),
        playoutDelayHint: hasProperty(prototype, 'playoutDelayHint'),
        scriptTransform: scope.RTCRtpScriptTransform !== undefined,
        setCodecPreferences: hasProperty(
            transceiver === undefined ? undefined : transceiver.prototype,
            'setCodecPreferences'
        ),
        videoCodecs: [...new Set(videoCodecs.map((codec) => codec.mimeType))]
    };
}
