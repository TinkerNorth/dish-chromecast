import type { JsonValue } from '../domain/report';
import type { RtpCodecLike, ProbeScope } from './types';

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
 * Collect what a WebRTC receiver on this device can take.
 * @param scope - Browser scope.
 * @returns Codecs, H.264 profiles and the receiver's latency controls, or available false.
 */
export function collectWebRtc(scope: ProbeScope): JsonValue {
    const receiver = scope.RTCRtpReceiver;

    if (scope.RTCPeerConnection === undefined || receiver === undefined) {
        return { available: false };
    }

    const videoCodecs = receiver.getCapabilities('video')?.codecs ?? [];
    const audioCodecs = receiver.getCapabilities('audio')?.codecs ?? [];
    const prototype = receiver.prototype;

    return {
        audioCodecs: [...new Set(audioCodecs.map(audioCodecName))],
        available: true,
        encodedStreams: 'createEncodedStreams' in prototype,
        h264Profiles: videoCodecs
            .filter((codec) => codec.mimeType === 'video/H264')
            .map((codec) => codec.sdpFmtpLine ?? ''),
        jitterBufferTarget: 'jitterBufferTarget' in prototype,
        playoutDelayHint: 'playoutDelayHint' in prototype,
        scriptTransform: scope.RTCRtpScriptTransform !== undefined,
        videoCodecs: [...new Set(videoCodecs.map((codec) => codec.mimeType))]
    };
}
