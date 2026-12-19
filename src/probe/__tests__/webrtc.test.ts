import { describe, expect, test } from 'vitest';
import { createFakeScope, createWebIdlPrototype } from '../../test/fakeScope';
import { collectWebRtc } from '../webrtc';

describe('collectWebRtc', () => {
    test('reports codecs, H.264 profiles and latency controls without invoking WebIDL getters', () => {
        expect(
            collectWebRtc(createFakeScope({ RTCRtpScriptTransform: {} }))
        ).toEqual({
            audioCodecs: ['audio/opus/2', 'audio/PCMU'],
            available: true,
            encodedStreams: false,
            h264Profiles: ['profile-level-id=640c1f'],
            jitterBufferTarget: true,
            playoutDelayHint: true,
            scriptTransform: true,
            setCodecPreferences: true,
            videoCodecs: ['video/VP8', 'video/H264']
        });
    });

    test('matches H.264 case-insensitively, filters empty fmtp lines and deduplicates profiles and audio codecs', () => {
        const scope = createFakeScope({
            RTCRtpReceiver: {
                getCapabilities: (kind: string) =>
                    kind === 'video'
                        ? {
                              codecs: [
                                  {
                                      mimeType: 'video/h264',
                                      sdpFmtpLine: 'profile-level-id=42e01f'
                                  },
                                  {
                                      mimeType: 'video/H264',
                                      sdpFmtpLine: 'profile-level-id=42e01f'
                                  },
                                  {
                                      mimeType: 'video/h264',
                                      sdpFmtpLine: ''
                                  },
                                  { mimeType: 'video/H264' },
                                  {
                                      mimeType: 'video/H264',
                                      sdpFmtpLine: 'profile-level-id=64002a'
                                  },
                                  {
                                      mimeType: 'video/VP9',
                                      sdpFmtpLine: 'profile-id=0'
                                  }
                              ]
                          }
                        : {
                              codecs: [
                                  { channels: 2, mimeType: 'audio/opus' },
                                  { channels: 2, mimeType: 'audio/opus' },
                                  { channels: 6, mimeType: 'audio/opus' },
                                  { mimeType: 'audio/PCMU' },
                                  { mimeType: 'audio/PCMU' }
                              ]
                          },
                prototype: createWebIdlPrototype([
                    'createEncodedStreams',
                    'playoutDelayHint'
                ])
            },
            RTCRtpTransceiver: {
                prototype: createWebIdlPrototype(['setCodecPreferences'])
            }
        });

        expect(collectWebRtc(scope)).toEqual({
            audioCodecs: ['audio/opus/2', 'audio/opus/6', 'audio/PCMU'],
            available: true,
            encodedStreams: true,
            h264Profiles: [
                'profile-level-id=42e01f',
                'profile-level-id=64002a'
            ],
            jitterBufferTarget: false,
            playoutDelayHint: true,
            scriptTransform: false,
            setCodecPreferences: true,
            videoCodecs: ['video/h264', 'video/H264', 'video/VP9']
        });
    });

    test('handles null capabilities, missing getCapabilities and non-object prototypes', () => {
        expect(
            collectWebRtc(
                createFakeScope({
                    RTCRtpReceiver: {
                        getCapabilities: () => null,
                        prototype: null
                    },
                    RTCRtpTransceiver: undefined
                })
            )
        ).toEqual({
            audioCodecs: [],
            available: true,
            encodedStreams: false,
            h264Profiles: [],
            jitterBufferTarget: false,
            playoutDelayHint: false,
            scriptTransform: false,
            setCodecPreferences: false,
            videoCodecs: []
        });

        expect(
            collectWebRtc(
                createFakeScope({
                    RTCRtpReceiver: {
                        prototype: 'not-an-object'
                    },
                    RTCRtpTransceiver: {
                        prototype: {}
                    }
                })
            )
        ).toEqual({
            audioCodecs: [],
            available: true,
            encodedStreams: false,
            h264Profiles: [],
            jitterBufferTarget: false,
            playoutDelayHint: false,
            scriptTransform: false,
            setCodecPreferences: false,
            videoCodecs: []
        });
    });

    test('reports no WebRTC without RTCPeerConnection or RTCRtpReceiver', () => {
        expect(
            collectWebRtc(createFakeScope({ RTCPeerConnection: undefined }))
        ).toEqual({ available: false });
        expect(
            collectWebRtc(createFakeScope({ RTCRtpReceiver: undefined }))
        ).toEqual({ available: false });
    });
});
