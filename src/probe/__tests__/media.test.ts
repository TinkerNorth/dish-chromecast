import { describe, expect, test } from 'vitest';
import { createFakeScope } from '../../test/fakeScope';
import {
    collectDecodingInfo,
    collectMediaSource,
    collectVideo,
    collectWebCodecs
} from '../media';

const refuse = (): Promise<never> =>
    Promise.reject(new Error('codec string rejected'));

describe('collectWebCodecs', () => {
    test('asks about every video codec with and without hardware, and audio', async () => {
        await expect(collectWebCodecs(createFakeScope())).resolves.toEqual({
            audio: {
                aacStereo: false,
                aacSurround: false,
                opusStereo: true,
                opusSurround: true
            },
            available: true,
            video: {
                av1: { any: false, hardware: false },
                h264High: { any: true, hardware: true },
                h264Main: { any: true, hardware: true },
                hevcMain: { any: false, hardware: false },
                vp8: { any: false, hardware: false },
                vp9: { any: false, hardware: false }
            }
        });
    });

    test('sends the Opus header with the 5.1 Opus question only', async () => {
        const asked: AudioDecoderConfig[] = [];
        const scope = createFakeScope({
            AudioDecoder: {
                isConfigSupported: (config) => {
                    asked.push(config);

                    return Promise.resolve({ supported: true });
                }
            }
        });

        await collectWebCodecs(scope);

        expect(
            asked.map((config) => [
                config.codec,
                config.numberOfChannels,
                config.description === undefined
                    ? null
                    : config.description.byteLength
            ])
        ).toEqual([
            ['mp4a.40.2', 2, null],
            ['mp4a.40.2', 6, null],
            ['opus', 2, null],
            ['opus', 6, 27]
        ]);
    });

    test('reports a failed question as its error and a missing AudioDecoder as null', async () => {
        const scope = createFakeScope({
            AudioDecoder: undefined,
            VideoDecoder: { isConfigSupported: refuse }
        });
        const result = await collectWebCodecs(scope);

        expect(result).toMatchObject({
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

    test('reports an audio question that failed', async () => {
        const scope = createFakeScope({
            AudioDecoder: { isConfigSupported: refuse }
        });

        await expect(collectWebCodecs(scope)).resolves.toMatchObject({
            audio: { opusStereo: 'codec string rejected' }
        });
    });

    test('treats an answer without a supported flag as unsupported', async () => {
        const scope = createFakeScope({
            VideoDecoder: { isConfigSupported: () => Promise.resolve({}) }
        });

        await expect(collectWebCodecs(scope)).resolves.toMatchObject({
            video: { h264High: { any: false, hardware: false } }
        });
    });

    test('says why WebCodecs is missing', async () => {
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
    test('asks about every stream type', () => {
        expect(
            collectMediaSource(createFakeScope({ ManagedMediaSource: {} }))
        ).toEqual({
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
    });

    test('reports MSE without worker support', () => {
        const scope = createFakeScope({
            MediaSource: { isTypeSupported: () => false }
        });

        expect(collectMediaSource(scope)).toMatchObject({
            managed: false,
            worker: false
        });
    });

    test('reports no MSE', () => {
        expect(
            collectMediaSource(createFakeScope({ MediaSource: undefined }))
        ).toEqual({ available: false });
    });
});

describe('collectDecodingInfo', () => {
    test('asks about MSE and WebRTC streams at 60 fps', async () => {
        const asked: MediaDecodingConfiguration[] = [];
        const scope = createFakeScope({
            navigator: {
                hardwareConcurrency: 4,
                mediaCapabilities: {
                    decodingInfo: (configuration) => {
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

        expect(asked).toHaveLength(12);
        expect(asked[0]).toEqual({
            type: 'media-source',
            video: {
                bitrate: 20_000_000,
                contentType: 'video/mp4; codecs="avc1.640028"',
                framerate: 60,
                height: 1080,
                width: 1920
            }
        });
        expect(asked[2]?.video?.contentType).toBe(
            'video/webm; codecs="vp09.00.41.08"'
        );
        expect(asked[4]?.video?.width).toBe(3840);
        expect(asked[5]?.video?.contentType).toBe(
            'video/webm; codecs="vp09.00.51.08"'
        );
        expect(result).toMatchObject({
            available: true,
            results: {
                mseH264_1080p60: {
                    powerEfficient: true,
                    smooth: false,
                    supported: true
                },
                webrtcAv1_1080p60: {
                    powerEfficient: true,
                    smooth: true,
                    supported: true
                }
            }
        });
    });

    test('reports a failed question as its error', async () => {
        const scope = createFakeScope({
            navigator: {
                hardwareConcurrency: 4,
                mediaCapabilities: { decodingInfo: refuse },
                userAgent: 'x'
            }
        });

        await expect(collectDecodingInfo(scope)).resolves.toMatchObject({
            results: { webrtcH264_1080p60: 'codec string rejected' }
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
    test('asks the video element what it plays', () => {
        expect(collectVideo(createFakeScope())).toEqual({
            available: true,
            canPlay: { h264Mp4: 'probably', hevcMp4: '', hls: '' },
            frameCallback: true
        });
    });

    test('reports no frame callback when the element lacks it', () => {
        expect(
            collectVideo(
                createFakeScope({ HTMLVideoElement: { prototype: {} } })
            )
        ).toMatchObject({ frameCallback: false });
        expect(
            collectVideo(createFakeScope({ HTMLVideoElement: undefined }))
        ).toMatchObject({ frameCallback: false });
    });

    test('reports no video element', () => {
        expect(
            collectVideo(
                createFakeScope({ document: { createElement: () => ({}) } })
            )
        ).toEqual({ available: false });
    });
});
