import { describe, expect, test } from 'vitest';
import { buildOpusHead, OPUS_SURROUND_5_1 } from '../../domain/opusHead';
import { createFakeScope } from '../../test/fakeScope';
import {
    collectDecodingInfo,
    collectMediaSource,
    collectVideo,
    collectWebCodecs
} from '../media';
import { createProbeCancelController } from '../runProbe';

const refuse = async (): Promise<never> =>
    Promise.reject(new Error('codec string rejected'));

describe('collectWebCodecs', () => {
    test('queries Level 4.2/4.1 video codecs with both preferences and fresh Opus 5.1 description', async () => {
        const videoAsked: VideoDecoderConfig[] = [];
        const audioAsked: AudioDecoderConfig[] = [];
        const scope = createFakeScope({
            AudioDecoder: {
                isConfigSupported: async (config) => {
                    audioAsked.push(config);

                    return Promise.resolve({
                        supported: config.codec === 'opus'
                    });
                }
            },
            VideoDecoder: {
                isConfigSupported: async (config) => {
                    videoAsked.push(config);

                    return Promise.resolve({
                        supported:
                            config.codec.startsWith('avc1') &&
                            config.hardwareAcceleration !== 'prefer-hardware'
                    });
                }
            }
        });

        await expect(collectWebCodecs(scope)).resolves.toEqual({
            audio: {
                aacStereo: false,
                aacSurround: false,
                opusStereo: true,
                opusSurround: true
            },
            available: true,
            video: {
                av1: { any: false, hardware: false },
                av1_10Pq_2160p: { any: false, hardware: false },
                av1_2160p: { any: false, hardware: false },
                h264_2160p: { any: true, hardware: false },
                h264High: { any: true, hardware: false },
                h264Main: { any: true, hardware: false },
                hevc_2160p: { any: false, hardware: false },
                hevc10Pq_2160p: { any: false, hardware: false },
                hevcMain: { any: false, hardware: false },
                vp8: { any: false, hardware: false },
                vp9: { any: false, hardware: false }
            }
        });

        expect(
            videoAsked.map((config) => [
                config.codec,
                config.hardwareAcceleration,
                config.codedWidth,
                config.codedHeight,
                config.optimizeForLatency,
                Reflect.get(config, 'colorSpace')
            ])
        ).toEqual([
            ['avc1.64002a', 'no-preference', 1920, 1080, true, undefined],
            ['avc1.64002a', 'prefer-hardware', 1920, 1080, true, undefined],
            ['avc1.4d402a', 'no-preference', 1920, 1080, true, undefined],
            ['avc1.4d402a', 'prefer-hardware', 1920, 1080, true, undefined],
            ['hvc1.1.6.L123.B0', 'no-preference', 1920, 1080, true, undefined],
            [
                'hvc1.1.6.L123.B0',
                'prefer-hardware',
                1920,
                1080,
                true,
                undefined
            ],
            ['vp8', 'no-preference', 1920, 1080, true, undefined],
            ['vp8', 'prefer-hardware', 1920, 1080, true, undefined],
            ['vp09.00.41.08', 'no-preference', 1920, 1080, true, undefined],
            ['vp09.00.41.08', 'prefer-hardware', 1920, 1080, true, undefined],
            ['av01.0.09M.08', 'no-preference', 1920, 1080, true, undefined],
            ['av01.0.09M.08', 'prefer-hardware', 1920, 1080, true, undefined],
            ['avc1.640034', 'no-preference', 3840, 2160, true, undefined],
            ['avc1.640034', 'prefer-hardware', 3840, 2160, true, undefined],
            ['hvc1.1.6.L153.B0', 'no-preference', 3840, 2160, true, undefined],
            [
                'hvc1.1.6.L153.B0',
                'prefer-hardware',
                3840,
                2160,
                true,
                undefined
            ],
            [
                'hvc1.2.4.L153.B0',
                'no-preference',
                3840,
                2160,
                true,
                {
                    fullRange: false,
                    matrix: 'bt2020-ncl',
                    primaries: 'bt2020',
                    transfer: 'pq'
                }
            ],
            [
                'hvc1.2.4.L153.B0',
                'prefer-hardware',
                3840,
                2160,
                true,
                {
                    fullRange: false,
                    matrix: 'bt2020-ncl',
                    primaries: 'bt2020',
                    transfer: 'pq'
                }
            ],
            ['av01.0.13M.08', 'no-preference', 3840, 2160, true, undefined],
            ['av01.0.13M.08', 'prefer-hardware', 3840, 2160, true, undefined],
            [
                'av01.0.12M.10',
                'no-preference',
                3840,
                2160,
                true,
                {
                    fullRange: false,
                    matrix: 'bt2020-ncl',
                    primaries: 'bt2020',
                    transfer: 'pq'
                }
            ],
            [
                'av01.0.12M.10',
                'prefer-hardware',
                3840,
                2160,
                true,
                {
                    fullRange: false,
                    matrix: 'bt2020-ncl',
                    primaries: 'bt2020',
                    transfer: 'pq'
                }
            ]
        ]);

        expect(audioAsked).toHaveLength(4);
        expect(audioAsked[0]).toEqual({
            codec: 'mp4a.40.2',
            numberOfChannels: 2,
            sampleRate: 48_000
        });
        expect(audioAsked[1]).toEqual({
            codec: 'mp4a.40.2',
            numberOfChannels: 6,
            sampleRate: 48_000
        });
        expect(audioAsked[2]).toEqual({
            codec: 'opus',
            numberOfChannels: 2,
            sampleRate: 48_000
        });
        expect(audioAsked[3]?.codec).toBe('opus');
        expect(audioAsked[3]?.numberOfChannels).toBe(6);
        expect(audioAsked[3]?.sampleRate).toBe(48_000);
        expect(audioAsked[3]?.description).toBeInstanceOf(Uint8Array);
        expect(audioAsked[3]?.description).toEqual(
            buildOpusHead(OPUS_SURROUND_5_1)
        );

        const firstDescription = audioAsked[3]?.description;

        audioAsked.length = 0;
        await collectWebCodecs(scope);
        expect(audioAsked[3]?.description).not.toBe(firstDescription);
    });

    test('reports failed questions as errors and a missing AudioDecoder as null', async () => {
        const scope = createFakeScope({
            AudioDecoder: undefined,
            VideoDecoder: { isConfigSupported: refuse }
        });

        await expect(collectWebCodecs(scope)).resolves.toMatchObject({
            audio: null,
            available: true,
            video: {
                h264High: {
                    any: 'codec string rejected',
                    hardware: 'codec string rejected'
                }
            }
        });
    });

    test('reports an audio question that failed and missing supported flags', async () => {
        const scope = createFakeScope({
            AudioDecoder: { isConfigSupported: refuse },
            VideoDecoder: { isConfigSupported: async () => Promise.resolve({}) }
        });

        await expect(collectWebCodecs(scope)).resolves.toMatchObject({
            audio: { opusStereo: 'codec string rejected' },
            video: { h264High: { any: false, hardware: false } }
        });
    });

    test('short-circuits video and audio loops when cancelled', async () => {
        const preCancelled = createProbeCancelController();

        preCancelled.cancel();

        let preCalls = 0;
        const preScope = createFakeScope({
            AudioDecoder: {
                isConfigSupported: async () => {
                    preCalls += 1;

                    return Promise.resolve({ supported: true });
                }
            },
            VideoDecoder: {
                isConfigSupported: async () => {
                    preCalls += 1;

                    return Promise.resolve({ supported: true });
                }
            }
        });

        await expect(
            collectWebCodecs(preScope, preCancelled.signal)
        ).resolves.toEqual({
            audio: {},
            available: true,
            video: {}
        });
        expect(preCalls).toBe(0);

        const midVideo = createProbeCancelController();
        let videoCalls = 0;
        const midVideoScope = createFakeScope({
            AudioDecoder: {
                isConfigSupported: async () => {
                    videoCalls += 100;

                    return Promise.resolve({ supported: true });
                }
            },
            VideoDecoder: {
                isConfigSupported: async () => {
                    videoCalls += 1;
                    midVideo.cancel();

                    return Promise.resolve({ supported: true });
                }
            }
        });

        await expect(
            collectWebCodecs(midVideoScope, midVideo.signal)
        ).resolves.toEqual({
            audio: {},
            available: true,
            video: {}
        });
        expect(videoCalls).toBe(1);

        const midAudio = createProbeCancelController();
        let audioCalls = 0;
        const midAudioScope = createFakeScope({
            AudioDecoder: {
                isConfigSupported: async () => {
                    audioCalls += 1;
                    midAudio.cancel();

                    return Promise.resolve({ supported: true });
                }
            }
        });
        const midAudioResult = await collectWebCodecs(
            midAudioScope,
            midAudio.signal
        );

        expect(audioCalls).toBe(1);
        expect(midAudioResult).toMatchObject({
            audio: { aacStereo: true },
            available: true
        });
    });

    test('runs all 22 video and 4 audio decoder queries concurrently while preserving canonical key order', async () => {
        const videoResolvers: ((supported: boolean) => void)[] = [];
        const audioResolvers: ((supported: boolean) => void)[] = [];
        const scope = createFakeScope({
            AudioDecoder: {
                isConfigSupported: async () =>
                    new Promise((resolve) => {
                        audioResolvers.push((supported) => {
                            resolve({ supported });
                        });
                    })
            },
            VideoDecoder: {
                isConfigSupported: async () =>
                    new Promise((resolve) => {
                        videoResolvers.push((supported) => {
                            resolve({ supported });
                        });
                    })
            }
        });
        const pending = collectWebCodecs(scope);

        expect(videoResolvers).toHaveLength(22);
        expect(audioResolvers).toHaveLength(4);

        for (let index = videoResolvers.length - 1; index >= 0; index -= 1) {
            videoResolvers[index]?.(index % 2 === 0);
        }

        for (let index = audioResolvers.length - 1; index >= 0; index -= 1) {
            audioResolvers[index]?.(index >= 2);
        }

        const result = await pending;

        expect(result).toEqual({
            audio: {
                aacStereo: false,
                aacSurround: false,
                opusStereo: true,
                opusSurround: true
            },
            available: true,
            video: {
                av1: { any: true, hardware: false },
                av1_10Pq_2160p: { any: true, hardware: false },
                av1_2160p: { any: true, hardware: false },
                h264_2160p: { any: true, hardware: false },
                h264High: { any: true, hardware: false },
                h264Main: { any: true, hardware: false },
                hevc_2160p: { any: true, hardware: false },
                hevc10Pq_2160p: { any: true, hardware: false },
                hevcMain: { any: true, hardware: false },
                vp8: { any: true, hardware: false },
                vp9: { any: true, hardware: false }
            }
        });

        if (typeof result === 'object' && result !== null) {
            const video: unknown = Reflect.get(result, 'video');
            const audio: unknown = Reflect.get(result, 'audio');

            expect(
                typeof video === 'object' && video !== null
                    ? Object.keys(video)
                    : []
            ).toEqual([
                'h264High',
                'h264Main',
                'hevcMain',
                'vp8',
                'vp9',
                'av1',
                'h264_2160p',
                'hevc_2160p',
                'hevc10Pq_2160p',
                'av1_2160p',
                'av1_10Pq_2160p'
            ]);
            expect(
                typeof audio === 'object' && audio !== null
                    ? Object.keys(audio)
                    : []
            ).toEqual([
                'aacStereo',
                'aacSurround',
                'opusStereo',
                'opusSurround'
            ]);
        }
    });

    test('explains why WebCodecs is missing', async () => {
        await expect(
            collectWebCodecs(
                createFakeScope({
                    isSecureContext: false,
                    VideoDecoder: undefined
                })
            )
        ).resolves.toEqual({
            available: false,
            reason: 'needs a secure (HTTPS) page'
        });
        await expect(
            collectWebCodecs(createFakeScope({ VideoDecoder: undefined }))
        ).resolves.toEqual({
            available: false,
            reason: 'not offered by this device'
        });
    });
});

describe('collectMediaSource', () => {
    test('asks about every Level 4.2/4.1 stream type', () => {
        const asked: string[] = [];
        const scope = createFakeScope({
            ManagedMediaSource: {},
            MediaSource: {
                canConstructInDedicatedWorker: true,
                isTypeSupported: (type: string): boolean => {
                    asked.push(type);

                    return type.includes('avc1');
                }
            }
        });

        expect(collectMediaSource(scope)).toEqual({
            available: true,
            managed: true,
            types: {
                aacLc: false,
                av1Mp4: false,
                h264High: true,
                h264Main: true,
                hevcMain: false,
                opusMp4: false,
                opusWebm: false,
                vp9Mp4: false,
                vp9Webm: false
            },
            worker: true
        });
        expect(asked).toEqual([
            'video/mp4; codecs="avc1.64002a"',
            'video/mp4; codecs="avc1.4d402a"',
            'video/mp4; codecs="hvc1.1.6.L123.B0"',
            'video/webm; codecs="vp09.00.41.08"',
            'video/mp4; codecs="vp09.00.41.08"',
            'video/mp4; codecs="av01.0.09M.08"',
            'audio/mp4; codecs="mp4a.40.2"',
            'audio/webm; codecs="opus"',
            'audio/mp4; codecs="opus"'
        ]);
    });

    test('reports MSE without worker or managed support and missing MSE', () => {
        expect(
            collectMediaSource(
                createFakeScope({
                    MediaSource: { isTypeSupported: () => false }
                })
            )
        ).toMatchObject({
            managed: false,
            worker: false
        });
        expect(
            collectMediaSource(createFakeScope({ MediaSource: undefined }))
        ).toEqual({ available: false });
    });
});

describe('collectDecodingInfo', () => {
    test('queries all 21 MSE and WebRTC cases including 1080p120, 4K60 and 4K60 HDR10 PQ', async () => {
        const asked: MediaDecodingConfiguration[] = [];
        const scope = createFakeScope({
            navigator: {
                hardwareConcurrency: 4,
                mediaCapabilities: {
                    decodingInfo: async (configuration) => {
                        asked.push(configuration);

                        return Promise.resolve({
                            powerEfficient: true,
                            smooth: configuration.type === 'webrtc',
                            supported: true
                        });
                    }
                },
                userAgent: 'x'
            }
        });
        const result = await collectDecodingInfo(scope);

        expect(asked).toEqual([
            {
                type: 'media-source',
                video: {
                    bitrate: 20_000_000,
                    contentType: 'video/mp4; codecs="avc1.64002a"',
                    framerate: 60,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 20_000_000,
                    contentType: 'video/mp4; codecs="hvc1.1.6.L123.B0"',
                    framerate: 60,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 20_000_000,
                    contentType: 'video/webm; codecs="vp09.00.41.08"',
                    framerate: 60,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 20_000_000,
                    contentType: 'video/mp4; codecs="av01.0.09M.08"',
                    framerate: 60,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 30_000_000,
                    contentType: 'video/mp4; codecs="avc1.640032"',
                    framerate: 120,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 30_000_000,
                    contentType: 'video/mp4; codecs="hvc1.1.6.L123.B0"',
                    framerate: 120,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 40_000_000,
                    contentType: 'video/mp4; codecs="avc1.640034"',
                    framerate: 60,
                    height: 2160,
                    width: 3840
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 40_000_000,
                    contentType: 'video/mp4; codecs="hvc1.1.6.L153.B0"',
                    framerate: 60,
                    height: 2160,
                    width: 3840
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 40_000_000,
                    contentType: 'video/webm; codecs="vp09.00.51.08"',
                    framerate: 60,
                    height: 2160,
                    width: 3840
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 40_000_000,
                    contentType: 'video/mp4; codecs="av01.0.13M.08"',
                    framerate: 60,
                    height: 2160,
                    width: 3840
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 50_000_000,
                    colorGamut: 'rec2020',
                    contentType: 'video/mp4; codecs="hvc1.2.4.L153.B0"',
                    framerate: 60,
                    hdrMetadataType: 'smpteSt2086',
                    height: 2160,
                    transferFunction: 'pq',
                    width: 3840
                }
            },
            {
                type: 'media-source',
                video: {
                    bitrate: 50_000_000,
                    colorGamut: 'rec2020',
                    contentType: 'video/mp4; codecs="av01.0.12M.10"',
                    framerate: 60,
                    hdrMetadataType: 'smpteSt2086',
                    height: 2160,
                    transferFunction: 'pq',
                    width: 3840
                }
            },
            {
                type: 'webrtc',
                video: {
                    bitrate: 20_000_000,
                    contentType: 'video/h264',
                    framerate: 60,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'webrtc',
                video: {
                    bitrate: 20_000_000,
                    contentType: 'video/h265',
                    framerate: 60,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'webrtc',
                video: {
                    bitrate: 20_000_000,
                    contentType: 'video/vp8',
                    framerate: 60,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'webrtc',
                video: {
                    bitrate: 20_000_000,
                    contentType: 'video/vp9',
                    framerate: 60,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'webrtc',
                video: {
                    bitrate: 20_000_000,
                    contentType: 'video/av1',
                    framerate: 60,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'webrtc',
                video: {
                    bitrate: 30_000_000,
                    contentType: 'video/h264',
                    framerate: 120,
                    height: 1080,
                    width: 1920
                }
            },
            {
                type: 'webrtc',
                video: {
                    bitrate: 40_000_000,
                    contentType: 'video/h264',
                    framerate: 60,
                    height: 2160,
                    width: 3840
                }
            },
            {
                type: 'webrtc',
                video: {
                    bitrate: 40_000_000,
                    contentType: 'video/h265',
                    framerate: 60,
                    height: 2160,
                    width: 3840
                }
            },
            {
                type: 'webrtc',
                video: {
                    bitrate: 40_000_000,
                    contentType: 'video/av1',
                    framerate: 60,
                    height: 2160,
                    width: 3840
                }
            }
        ]);
        expect(result).toEqual({
            available: true,
            results: {
                mseAv1_1080p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseAv1_2160p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseAv1Hdr10_2160p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseH264_1080p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseH264_1080p120: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseH264_2160p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseHevc_1080p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseHevc_1080p120: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseHevc_2160p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseHevcHdr10_2160p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseVp9_1080p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                mseVp9_2160p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                webrtcAv1_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcAv1_2160p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcH264_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcH264_1080p120: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcH264_2160p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcH265_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcH265_2160p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcVp8_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcVp9_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                }
            },
            webrtcSupported: true
        });
    });

    test('short-circuits WebRTC cases on Chrome 90 WebRTC enum TypeError', async () => {
        let calls = 0;
        const scope = createFakeScope({
            navigator: {
                hardwareConcurrency: 4,
                mediaCapabilities: {
                    decodingInfo: async (configuration) => {
                        calls += 1;

                        if (configuration.type === 'webrtc') {
                            return Promise.reject(
                                new TypeError(
                                    "Failed to execute 'decodingInfo': The provided value 'webrtc' is not a valid enum value of type MediaDecodingType."
                                )
                            );
                        }

                        return Promise.resolve({
                            powerEfficient: true,
                            smooth: true,
                            supported: true
                        });
                    }
                },
                userAgent: 'x'
            }
        });
        const result = await collectDecodingInfo(scope);

        expect(calls).toBe(13);
        expect(result).toEqual({
            available: true,
            results: {
                mseAv1_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseAv1_2160p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseAv1Hdr10_2160p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseH264_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseH264_1080p120: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseH264_2160p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseHevc_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseHevc_1080p120: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseHevc_2160p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseHevcHdr10_2160p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseVp9_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                mseVp9_2160p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                }
            },
            webrtcSupported: false
        });
    });

    test('continues remaining cases on non-webrtc errors', async () => {
        let calls = 0;
        const scope = createFakeScope({
            navigator: {
                hardwareConcurrency: 4,
                mediaCapabilities: {
                    decodingInfo: async () => {
                        calls += 1;

                        return refuse();
                    }
                },
                userAgent: 'x'
            }
        });

        await expect(collectDecodingInfo(scope)).resolves.toMatchObject({
            available: true,
            results: {
                mseH264_1080p60: 'codec string rejected',
                webrtcAv1_1080p60: 'codec string rejected',
                webrtcH264_1080p60: 'codec string rejected'
            },
            webrtcSupported: true
        });
        expect(calls).toBe(21);
    });

    test('does not flip webrtcSupported false when a later WebRTC codec error mentions webrtc', async () => {
        let calls = 0;
        const scope = createFakeScope({
            navigator: {
                hardwareConcurrency: 4,
                mediaCapabilities: {
                    decodingInfo: async (configuration) => {
                        calls += 1;

                        if (
                            configuration.type === 'webrtc' &&
                            configuration.video?.contentType === 'video/h265'
                        ) {
                            return Promise.reject(
                                new Error('webrtc codec not supported')
                            );
                        }

                        return Promise.resolve({
                            powerEfficient: true,
                            smooth: true,
                            supported: true
                        });
                    }
                },
                userAgent: 'x'
            }
        });

        await expect(collectDecodingInfo(scope)).resolves.toMatchObject({
            available: true,
            results: {
                webrtcAv1_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcH264_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcH265_1080p60: 'webrtc codec not supported',
                webrtcVp8_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcVp9_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                }
            },
            webrtcSupported: true
        });
        expect(calls).toBe(21);
    });

    test('runs 12 MSE + 1st WebRTC probes concurrently, then remaining 8 WebRTC probes concurrently in canonical order', async () => {
        const pendingCalls: {
            readonly config: MediaDecodingConfiguration;
            readonly resolve: () => void;
        }[] = [];
        const scope = createFakeScope({
            navigator: {
                hardwareConcurrency: 4,
                mediaCapabilities: {
                    decodingInfo: async (config) =>
                        new Promise((resolve) => {
                            pendingCalls.push({
                                config,
                                resolve: (): void => {
                                    resolve({
                                        powerEfficient:
                                            config.type === 'media-source',
                                        smooth: true,
                                        supported: true
                                    });
                                }
                            });
                        })
                },
                userAgent: 'x'
            }
        });
        const pending = collectDecodingInfo(scope);

        expect(pendingCalls).toHaveLength(13);
        expect(
            pendingCalls.filter((item) => item.config.type === 'media-source')
        ).toHaveLength(12);
        expect(
            pendingCalls.filter((item) => item.config.type === 'webrtc')
        ).toHaveLength(1);

        for (let index = pendingCalls.length - 1; index >= 0; index -= 1) {
            pendingCalls[index]?.resolve();
        }

        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });

        expect(pendingCalls).toHaveLength(21);

        for (let index = pendingCalls.length - 1; index >= 13; index -= 1) {
            pendingCalls[index]?.resolve();
        }

        const result = await pending;

        expect(result).toMatchObject({
            available: true,
            webrtcSupported: true
        });

        if (typeof result === 'object' && result !== null) {
            const results: unknown = Reflect.get(result, 'results');

            expect(
                typeof results === 'object' && results !== null
                    ? Object.keys(results)
                    : []
            ).toEqual([
                'mseH264_1080p60',
                'mseHevc_1080p60',
                'mseVp9_1080p60',
                'mseAv1_1080p60',
                'mseH264_1080p120',
                'mseHevc_1080p120',
                'mseH264_2160p60',
                'mseHevc_2160p60',
                'mseVp9_2160p60',
                'mseAv1_2160p60',
                'mseHevcHdr10_2160p60',
                'mseAv1Hdr10_2160p60',
                'webrtcH264_1080p60',
                'webrtcH265_1080p60',
                'webrtcVp8_1080p60',
                'webrtcVp9_1080p60',
                'webrtcAv1_1080p60',
                'webrtcH264_1080p120',
                'webrtcH264_2160p60',
                'webrtcH265_2160p60',
                'webrtcAv1_2160p60'
            ]);
        }
    });

    test('stops early when cancelled in wave 1 or wave 2', async () => {
        const controller = createProbeCancelController();
        let calls = 0;
        const scope = createFakeScope({
            navigator: {
                hardwareConcurrency: 4,
                mediaCapabilities: {
                    decodingInfo: async () => {
                        calls += 1;
                        controller.cancel();

                        return Promise.resolve({
                            powerEfficient: true,
                            smooth: true,
                            supported: true
                        });
                    }
                },
                userAgent: 'x'
            }
        });
        const result = await collectDecodingInfo(scope, controller.signal);

        expect(calls).toBe(1);
        expect(result).toEqual({
            available: true,
            results: {
                mseH264_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                }
            },
            webrtcSupported: true
        });

        const wave2Controller = createProbeCancelController();
        let wave2Calls = 0;
        const wave2Scope = createFakeScope({
            navigator: {
                hardwareConcurrency: 4,
                mediaCapabilities: {
                    decodingInfo: async (configuration) => {
                        wave2Calls += 1;

                        if (
                            configuration.type === 'webrtc' &&
                            configuration.video?.contentType === 'video/h265'
                        ) {
                            wave2Controller.cancel();
                        }

                        return Promise.resolve({
                            powerEfficient: true,
                            smooth: true,
                            supported: true
                        });
                    }
                },
                userAgent: 'x'
            }
        });
        const wave2Result = await collectDecodingInfo(
            wave2Scope,
            wave2Controller.signal
        );

        expect(wave2Calls).toBe(14);
        expect(wave2Result).toMatchObject({
            available: true,
            results: {
                webrtcH264_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                },
                webrtcH265_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                }
            },
            webrtcSupported: true
        });
    });

    test('reports no media capabilities API', async () => {
        const scope = createFakeScope({
            navigator: { hardwareConcurrency: 4, userAgent: 'x' }
        });

        await expect(collectDecodingInfo(scope)).resolves.toEqual({
            available: false
        });
    });
});

describe('collectVideo', () => {
    test('creates a video element and checks canPlayType, frameCallback and playbackQuality', () => {
        const scope = createFakeScope();

        expect(collectVideo(scope)).toEqual({
            available: true,
            canPlay: { h264Mp4: 'probably', hevcMp4: '', hls: '' },
            frameCallback: true,
            playbackQuality: true
        });
        expect(scope.createdElements).toEqual(['video']);
    });

    test('queries exact Level 4.2 video play types and detects missing optional methods', () => {
        const asked: string[] = [];
        const scope = createFakeScope({
            document: {
                createElement: (tagName: string): unknown => {
                    expect(tagName).toBe('video');

                    return {
                        canPlayType: (type: string): string => {
                            asked.push(type);

                            return type.includes('hvc1') ? 'maybe' : '';
                        }
                    };
                }
            }
        });

        expect(collectVideo(scope)).toEqual({
            available: true,
            canPlay: { h264Mp4: '', hevcMp4: 'maybe', hls: '' },
            frameCallback: false,
            playbackQuality: false
        });
        expect(asked).toEqual([
            'video/mp4; codecs="avc1.64002a"',
            'video/mp4; codecs="hvc1.1.6.L123.B0"',
            'application/vnd.apple.mpegurl'
        ]);
    });

    test('reports no video element when createElement does not return one', () => {
        expect(
            collectVideo(
                createFakeScope({ document: { createElement: () => ({}) } })
            )
        ).toEqual({ available: false });
    });
});
