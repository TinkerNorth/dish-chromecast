import { describe, expect, test } from 'vitest';
import { createFakeScope } from '../../test/fakeScope';
import { collectWebRtc } from '../webrtc';

describe('collectWebRtc', () => {
    test('reports codecs, H.264 profiles and latency controls', () => {
        expect(
            collectWebRtc(createFakeScope({ RTCRtpScriptTransform: {} }))
        ).toEqual({
            audioCodecs: ['audio/opus/2', 'audio/PCMU'],
            available: true,
            encodedStreams: false,
            h264Profiles: ['profile-level-id=640c1f', ''],
            jitterBufferTarget: true,
            playoutDelayHint: false,
            scriptTransform: true,
            videoCodecs: ['video/VP8', 'video/H264']
        });
    });

    test('reports empty codec lists when the receiver offers none', () => {
        const scope = createFakeScope({
            RTCRtpReceiver: {
                getCapabilities: () => null,
                prototype: { createEncodedStreams: {}, playoutDelayHint: 0 }
            }
        });

        expect(collectWebRtc(scope)).toEqual({
            audioCodecs: [],
            available: true,
            encodedStreams: true,
            h264Profiles: [],
            jitterBufferTarget: false,
            playoutDelayHint: true,
            scriptTransform: false,
            videoCodecs: []
        });
    });

    test('reports no WebRTC without a peer connection or a receiver', () => {
        expect(
            collectWebRtc(createFakeScope({ RTCPeerConnection: undefined }))
        ).toEqual({ available: false });
        expect(
            collectWebRtc(createFakeScope({ RTCRtpReceiver: undefined }))
        ).toEqual({ available: false });
    });
});
