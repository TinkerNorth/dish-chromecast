import { describe, expect, test } from 'vitest';
import {
    buildOverlayViewModel,
    computeOverlayPhase,
    formatOverlayResolution,
    OVERLAY_INTRO_FADE_MS,
    OVERLAY_INTRO_HOLD_MS,
    OVERLAY_REFRESH_MS
} from '../overlay';
import type { WebCodecsDcMetrics, WebRtcMediaMetrics } from '../protocol';

const BASE_WC_METRICS: WebCodecsDcMetrics = {
    arrivalE2eP50Ms: 11.2,
    audioArrivalE2eP50Ms: null,
    audioChannels: null,
    audioCodec: null,
    audioDecodeP50Ms: null,
    audioError: null,
    audioFramesDecoded: 0,
    audioFramesDropped: 0,
    audioOutputLatencyMs: null,
    audioRender: null,
    bitrateKbps: null,
    channelsRefused: 0,
    codec: 'h264_avcc',
    decodeP50Ms: 2.3,
    decodeP95Ms: 4.1,
    drawP50Ms: 0.9,
    drawP95Ms: 1.5,
    fps: 59.9,
    frameHeight: 2160,
    framesDecoded: 120,
    framesDropped: 1,
    frameWidth: 3840,
    hdr10: false,
    keyframeRequests: 2,
    present: 'immediate',
    presentE2eP50Ms: 14.4,
    presentE2eP95Ms: 18.2,
    qMax: 3,
    rafFps: 60,
    render: 'webgl2',
    rttMs: 1.8,
    unorderedVideo: true,
    videoPlaybackDropped: null,
    videoPlaybackTotal: null
};

const BASE_WEBRTC_METRICS: WebRtcMediaMetrics = {
    audioArrivalE2eP50Ms: null,
    audioChannels: null,
    audioCodec: null,
    audioConcealedSamples: 0,
    audioDecodeP50Ms: null,
    audioError: null,
    audioFramesDecoded: 0,
    audioFramesDropped: 0,
    audioJbDelayMs: 18.5,
    audioJbMinDelayMs: 10.0,
    audioOutputLatencyMs: null,
    audioPacketsLost: 0,
    audioPacketsReceived: 500,
    audioPlayoutDelayMs: 24.3,
    audioRender: null,
    bitrateKbps: null,
    channelsRefused: 0,
    codec: 'video/H264',
    decodeMs: 3.1,
    e2eMinMs: 14.0,
    e2eP50Ms: 16.4,
    e2eP95Ms: 21.8,
    fps: 60,
    frameHeight: 1440,
    framesDecoded: 300,
    framesDropped: 2,
    framesReceived: 302,
    frameWidth: 2560,
    hdr10: false,
    jbDelayMs: 6.2,
    playbackDropped: 0,
    playbackTotal: 300,
    presE2eP50Ms: 12.0,
    processingDelayMs: 4.0,
    rafFps: 60,
    rttMs: 2.0,
    rvfcFps: 59.8,
    rxInternalMs: 7.5
};

describe('overlay phase and resolution formatting', () => {
    test('computes overlay phases across off, pinned and intro boundaries', () => {
        expect(OVERLAY_INTRO_HOLD_MS).toBe(8000);
        expect(OVERLAY_INTRO_FADE_MS).toBe(1200);
        expect(OVERLAY_REFRESH_MS).toBe(500);

        expect(computeOverlayPhase('off', 0)).toBe('hidden');
        expect(computeOverlayPhase('off', null)).toBe('hidden');
        expect(computeOverlayPhase('pinned', null)).toBe('visible');
        expect(computeOverlayPhase('pinned', 99_999)).toBe('visible');

        expect(computeOverlayPhase('intro', null)).toBe('hidden');
        expect(computeOverlayPhase('intro', Number.NaN)).toBe('hidden');
        expect(computeOverlayPhase('intro', 0)).toBe('visible');
        expect(computeOverlayPhase('intro', 7999)).toBe('visible');
        expect(computeOverlayPhase('intro', 8000)).toBe('fading');
        expect(computeOverlayPhase('intro', 9199)).toBe('fading');
        expect(computeOverlayPhase('intro', 9200)).toBe('hidden');
    });

    test('formats standard broadcast resolution tiers, custom dimensions and invalid values', () => {
        expect(formatOverlayResolution(3840, 2160)).toBe('4K');
        expect(formatOverlayResolution(2560, 1440)).toBe('1440p');
        expect(formatOverlayResolution(1920, 1080)).toBe('1080p');
        expect(formatOverlayResolution(1280, 720)).toBe('720p');
        expect(formatOverlayResolution(640, 360)).toBe('640x360');
        expect(formatOverlayResolution(null, 1080)).toBeNull();
        expect(formatOverlayResolution(1920, null)).toBeNull();
        expect(formatOverlayResolution(0, 1080)).toBeNull();
        expect(formatOverlayResolution(1920, 0)).toBeNull();
        expect(formatOverlayResolution(1920, -1)).toBeNull();
        expect(formatOverlayResolution(Number.NaN, 1080)).toBeNull();
        expect(
            formatOverlayResolution(1920, Number.POSITIVE_INFINITY)
        ).toBeNull();
    });
});

describe('buildOverlayViewModel', () => {
    test('returns deeply frozen hidden model when off or intro expired', () => {
        const offModel = buildOverlayViewModel(
            'off',
            {
                metrics: BASE_WC_METRICS,
                mode: 'webcodecs-dc',
                state: 'connected'
            },
            0
        );

        expect(offModel).toEqual({
            badges: [],
            lines: [],
            phase: 'hidden',
            title: 'Dish'
        });
        expect(Object.isFrozen(offModel)).toBe(true);
        expect(Object.isFrozen(offModel.badges)).toBe(true);
        expect(Object.isFrozen(offModel.lines)).toBe(true);

        const expiredIntro = buildOverlayViewModel(
            'intro',
            {
                metrics: BASE_WC_METRICS,
                mode: 'webcodecs-dc',
                state: 'connected'
            },
            9200
        );

        expect(expiredIntro.phase).toBe('hidden');
    });

    test('renders idle and null-metrics fallback states cleanly', () => {
        const idle = buildOverlayViewModel(
            'pinned',
            { metrics: null, mode: null, state: 'idle' },
            0
        );

        expect(idle).toEqual({
            badges: [],
            lines: ['STATE IDLE'],
            phase: 'visible',
            title: 'Dish'
        });

        const wcConnecting = buildOverlayViewModel(
            'intro',
            { metrics: null, mode: 'webcodecs-dc', state: 'connecting' },
            8500
        );

        expect(wcConnecting).toEqual({
            badges: ['WC-DC'],
            lines: ['STATE CONNECTING'],
            phase: 'fading',
            title: 'Dish'
        });

        const webrtcStarting = buildOverlayViewModel(
            'pinned',
            { metrics: null, mode: 'webrtc-media', state: 'starting' },
            100
        );

        expect(webrtcStarting).toEqual({
            badges: ['WEBRTC'],
            lines: ['STATE STARTING'],
            phase: 'visible',
            title: 'Dish'
        });
    });

    test('renders webcodecs-dc metrics across unordered video, codecs, audio sinks and audio errors', () => {
        const fullAudioMstg = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WC_METRICS,
                    audioArrivalE2eP50Ms: 9.4,
                    audioChannels: 6,
                    audioCodec: 'opus',
                    audioDecodeP50Ms: 0.7,
                    audioFramesDecoded: 50,
                    audioFramesDropped: 1,
                    audioOutputLatencyMs: null,
                    audioRender: 'mstg'
                },
                mode: 'webcodecs-dc',
                state: 'connected'
            },
            0
        );

        expect(fullAudioMstg).toEqual({
            badges: ['WC-DC U', 'WEBGL2', 'H264', '4K', 'OPUS 5.1 \u00b7 MSTG'],
            lines: [
                'FPS 59.9  BIT --  E2E 14.4ms  RTT 1.8ms',
                'DEC 2.3ms  DRAW 0.9ms  DROP 1  Q 3  IDR 2',
                'AUD DEC 0.7ms  E2E 9.4ms  DROP 1'
            ],
            phase: 'visible',
            title: 'Dish'
        });
        expect(Object.isFrozen(fullAudioMstg)).toBe(true);

        const webAudioAac = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WC_METRICS,
                    audioArrivalE2eP50Ms: 12.1,
                    audioChannels: 2,
                    audioCodec: 'aac',
                    audioDecodeP50Ms: 1.1,
                    audioFramesDecoded: 40,
                    audioOutputLatencyMs: 25.4,
                    audioRender: 'webaudio',
                    codec: 'hevc_annexb',
                    frameHeight: 1080,
                    frameWidth: 1920,
                    presentE2eP50Ms: null,
                    unorderedVideo: false
                },
                mode: 'webcodecs-dc',
                state: 'connected'
            },
            0
        );

        expect(webAudioAac.badges).toEqual([
            'WC-DC',
            'WEBGL2',
            'HEVC',
            '1080p',
            'AAC 2.0 \u00b7 WA'
        ]);
        expect(webAudioAac.lines).toEqual([
            'FPS 59.9  BIT --  E2E 11.2ms  RTT 1.8ms',
            'DEC 2.3ms  DRAW 0.9ms  DROP 1  Q 3  IDR 2',
            'AUD DEC 1.1ms  E2E 12.1ms  DROP 0  OUT 25.4ms'
        ]);

        const audioNoSink = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WC_METRICS,
                    arrivalE2eP50Ms: null,
                    audioChannels: 2,
                    audioCodec: 'opus',
                    audioRender: null,
                    channelsRefused: 0,
                    codec: 'vp9',
                    decodeP50Ms: null,
                    drawP50Ms: null,
                    fps: null,
                    frameHeight: null,
                    frameWidth: null,
                    presentE2eP50Ms: null,
                    rttMs: null
                },
                mode: 'webcodecs-dc',
                state: 'connected'
            },
            0
        );

        expect(audioNoSink.badges).toEqual([
            'WC-DC U',
            'WEBGL2',
            'VP9',
            'OPUS 2.0'
        ]);
        expect(audioNoSink.lines[0]).toBe('FPS --  BIT --  E2E --  RTT --');
        expect(audioNoSink.lines[1]).toBe(
            'DEC --  DRAW --  DROP 1  Q 3  IDR 2'
        );

        const audioErrorModel = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WC_METRICS,
                    audioError: 'AudioDecoder unavailable',
                    codec: null
                },
                mode: 'webcodecs-dc',
                state: 'connected'
            },
            0
        );

        expect(audioErrorModel.badges).toEqual(['WC-DC U', 'WEBGL2', '4K']);
        expect(audioErrorModel.lines[2]).toBe(
            'AUD ERR AudioDecoder unavailable'
        );

        const noAudioModel = buildOverlayViewModel(
            'pinned',
            {
                metrics: BASE_WC_METRICS,
                mode: 'webcodecs-dc',
                state: 'connected'
            },
            0
        );

        expect(noAudioModel.lines).toHaveLength(2);

        // Each non-idle DC audio field independently activates the AUD line.
        for (const partial of [
            { audioRender: 'mstg' as const },
            { audioFramesDecoded: 1 },
            { audioFramesDropped: 2 }
        ]) {
            expect(
                buildOverlayViewModel(
                    'pinned',
                    {
                        metrics: { ...BASE_WC_METRICS, ...partial },
                        mode: 'webcodecs-dc',
                        state: 'connected'
                    },
                    0
                ).lines
            ).toHaveLength(3);
        }

        // Exact bitrate boundary values: 0 kbps and 1000 kbps (1.0Mbps).
        expect(
            buildOverlayViewModel(
                'pinned',
                {
                    metrics: { ...BASE_WC_METRICS, bitrateKbps: 0 },
                    mode: 'webcodecs-dc',
                    state: 'connected'
                },
                0
            ).lines[0]
        ).toContain('BIT 0kbps');
        expect(
            buildOverlayViewModel(
                'pinned',
                {
                    metrics: { ...BASE_WC_METRICS, bitrateKbps: 1000 },
                    mode: 'webcodecs-dc',
                    state: 'connected'
                },
                0
            ).lines[0]
        ).toContain('BIT 1.0Mbps');
    });

    test('renders webrtc-media metrics with and without optional codec, resolution, audio JB and audio playout OUT', () => {
        const full = buildOverlayViewModel(
            'pinned',
            {
                metrics: BASE_WEBRTC_METRICS,
                mode: 'webrtc-media',
                state: 'connected'
            },
            0
        );

        expect(full).toEqual({
            badges: ['WEBRTC', 'VIDEO', 'H264', '1440p'],
            lines: [
                'FPS 60.0  BIT --  E2E 16.4ms  RTT 2.0ms',
                'DEC 3.1ms  JB 6.2ms  DROP 2',
                'AUD JB 18.5ms  OUT 24.3ms'
            ],
            phase: 'visible',
            title: 'Dish'
        });

        const jbOnly = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WEBRTC_METRICS,
                    audioPlayoutDelayMs: null
                },
                mode: 'webrtc-media',
                state: 'connected'
            },
            0
        );

        expect(jbOnly.lines[2]).toBe('AUD JB 18.5ms');

        const playoutOnly = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WEBRTC_METRICS,
                    audioJbDelayMs: null
                },
                mode: 'webrtc-media',
                state: 'connected'
            },
            0
        );

        expect(playoutOnly.lines[2]).toBe('AUD JB --  OUT 24.3ms');

        const hybridDcAudio = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WEBRTC_METRICS,
                    audioArrivalE2eP50Ms: 8.5,
                    audioChannels: 6,
                    audioCodec: 'opus',
                    audioDecodeP50Ms: 0.8,
                    audioFramesDecoded: 40,
                    audioFramesDropped: 1,
                    audioJbDelayMs: null,
                    audioPlayoutDelayMs: null,
                    audioRender: 'mstg'
                },
                mode: 'webrtc-media',
                state: 'connected'
            },
            0
        );

        expect(hybridDcAudio).toEqual({
            badges: [
                'WEBRTC',
                'VIDEO',
                'H264',
                '1440p',
                'OPUS 5.1 \u00b7 MSTG'
            ],
            lines: [
                'FPS 60.0  BIT --  E2E 16.4ms  RTT 2.0ms',
                'DEC 3.1ms  JB 6.2ms  DROP 2',
                'AUD DEC 0.8ms  E2E 8.5ms  DROP 1'
            ],
            phase: 'visible',
            title: 'Dish'
        });

        const sparse = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WEBRTC_METRICS,
                    audioJbDelayMs: null,
                    audioPlayoutDelayMs: null,
                    codec: null,
                    decodeMs: null,
                    e2eP50Ms: null,
                    fps: null,
                    frameHeight: null,
                    framesDropped: null,
                    frameWidth: null,
                    jbDelayMs: null,
                    rttMs: null,
                    rvfcFps: 59.5
                },
                mode: 'webrtc-media',
                state: 'connected'
            },
            0
        );

        expect(sparse).toEqual({
            badges: ['WEBRTC', 'VIDEO'],
            lines: [
                'FPS 59.5  BIT --  E2E --  RTT --',
                'DEC --  JB --  DROP 0'
            ],
            phase: 'visible',
            title: 'Dish'
        });
    });

    test('includes optional captureStrategy across pending, webcodecs-dc and webrtc-media views', () => {
        expect(
            buildOverlayViewModel(
                'pinned',
                { metrics: null, mode: 'webcodecs-dc', state: 'connecting' },
                0,
                'virtual'
            ).badges
        ).toEqual(['WC-DC', 'Virtual']);

        expect(
            buildOverlayViewModel(
                'pinned',
                {
                    metrics: { ...BASE_WC_METRICS, codec: 'hevc_avcc' },
                    mode: 'webcodecs-dc',
                    state: 'connected'
                },
                0,
                'virtual'
            ).badges
        ).toEqual(['WC-DC U', 'WEBGL2', 'HEVC \u00b7 Virtual', '4K']);

        expect(
            buildOverlayViewModel(
                'pinned',
                {
                    metrics: { ...BASE_WC_METRICS, codec: null },
                    mode: 'webcodecs-dc',
                    state: 'connected'
                },
                0,
                'mirror'
            ).badges
        ).toEqual(['WC-DC U', 'WEBGL2', 'Mirror', '4K']);

        expect(
            buildOverlayViewModel(
                'pinned',
                {
                    metrics: BASE_WEBRTC_METRICS,
                    mode: 'webrtc-media',
                    state: 'connected'
                },
                0,
                'mirror'
            ).badges
        ).toEqual(['WEBRTC', 'VIDEO', 'H264 \u00b7 Mirror', '1440p']);
    });

    test('surfaces accurate HDR10 vs HDR->SDR badges and bitrate formatting without latching static streamHdr10', () => {
        expect(
            buildOverlayViewModel(
                'off',
                {
                    metrics: { ...BASE_WC_METRICS, hdr10: true },
                    mode: 'webcodecs-dc',
                    state: 'connected'
                },
                0,
                'virtual',
                true
            ).phase
        ).toBe('hidden');

        expect(
            buildOverlayViewModel(
                'pinned',
                { metrics: null, mode: 'webcodecs-dc', state: 'connecting' },
                0,
                null,
                true
            ).badges
        ).toEqual(['WC-DC', 'HDR10']);

        // 8-bit SDR canvas renderers report HDR->SDR accurately instead of HDR10.
        expect(
            buildOverlayViewModel(
                'pinned',
                {
                    metrics: {
                        ...BASE_WC_METRICS,
                        bitrateKbps: 24_500,
                        codec: 'hevc_avcc',
                        hdr10: true,
                        render: 'webgl2'
                    },
                    mode: 'webcodecs-dc',
                    state: 'connected'
                },
                0,
                'virtual',
                false
            )
        ).toMatchObject({
            badges: [
                'WC-DC U',
                'WEBGL2',
                'HEVC \u00b7 Virtual',
                '4K \u00b7 HDR->SDR'
            ],
            lines: [
                'FPS 59.9  BIT 24.5Mbps  E2E 14.4ms  RTT 1.8ms',
                'DEC 2.3ms  DRAW 0.9ms  DROP 1  Q 3  IDR 2'
            ]
        });

        // MSTG preserves 10-bit PQ and reports HDR10; bitrate < 1000 formats in kbps.
        expect(
            buildOverlayViewModel(
                'pinned',
                {
                    metrics: {
                        ...BASE_WC_METRICS,
                        bitrateKbps: 850.4,
                        frameHeight: null,
                        frameWidth: null,
                        hdr10: true,
                        render: 'mstg'
                    },
                    mode: 'webcodecs-dc',
                    state: 'connected'
                },
                0,
                null,
                false
            )
        ).toMatchObject({
            badges: ['WC-DC U', 'MSTG', 'H264', 'HDR10'],
            lines: [
                'FPS 59.9  BIT 850kbps  E2E 14.4ms  RTT 1.8ms',
                'DEC 2.3ms  DRAW 0.9ms  DROP 1  Q 3  IDR 2'
            ]
        });

        // Live SDR metrics clear the badge even when STREAM_START requested hdr10: true.
        expect(
            buildOverlayViewModel(
                'pinned',
                {
                    metrics: {
                        ...BASE_WC_METRICS,
                        bitrateKbps: -10,
                        hdr10: false,
                        render: 'mstg'
                    },
                    mode: 'webcodecs-dc',
                    state: 'connected'
                },
                0,
                null,
                true
            )
        ).toMatchObject({
            badges: ['WC-DC U', 'MSTG', 'H264', '4K'],
            lines: [
                'FPS 59.9  BIT --  E2E 14.4ms  RTT 1.8ms',
                'DEC 2.3ms  DRAW 0.9ms  DROP 1  Q 3  IDR 2'
            ]
        });

        expect(
            buildOverlayViewModel(
                'pinned',
                {
                    metrics: {
                        ...BASE_WEBRTC_METRICS,
                        bitrateKbps: 12_340,
                        hdr10: true
                    },
                    mode: 'webrtc-media',
                    state: 'connected'
                },
                0
            )
        ).toMatchObject({
            badges: ['WEBRTC', 'VIDEO', 'H264', '1440p \u00b7 HDR10'],
            lines: [
                'FPS 60.0  BIT 12.3Mbps  E2E 16.4ms  RTT 2.0ms',
                'DEC 3.1ms  JB 6.2ms  DROP 2',
                'AUD JB 18.5ms  OUT 24.3ms'
            ]
        });
    });

    test('renders 7.1 audio channel badges and N VIEWERS badge when viewerCount > 1', () => {
        const surround71 = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WC_METRICS,
                    audioChannels: 8,
                    audioCodec: 'opus',
                    audioRender: 'mstg'
                },
                mode: 'webcodecs-dc',
                state: 'connected'
            },
            0,
            null,
            false,
            3
        );

        expect(surround71.badges).toEqual([
            'WC-DC U',
            'WEBGL2',
            'H264',
            '4K',
            'OPUS 7.1 \u00b7 MSTG',
            '3 VIEWERS'
        ]);

        const pendingMultiViewer = buildOverlayViewModel(
            'pinned',
            { metrics: null, mode: 'webrtc-media', state: 'connecting' },
            0,
            'virtual',
            false,
            2
        );

        expect(pendingMultiViewer.badges).toEqual([
            'WEBRTC',
            'Virtual',
            '2 VIEWERS'
        ]);

        const singleViewer = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WEBRTC_METRICS,
                    audioChannels: 8,
                    audioCodec: 'opus',
                    audioRender: 'webaudio'
                },
                mode: 'webrtc-media',
                state: 'connected'
            },
            0,
            null,
            false,
            1
        );

        expect(singleViewer.badges).toEqual([
            'WEBRTC',
            'VIDEO',
            'H264',
            '1440p',
            'OPUS 7.1 \u00b7 WA'
        ]);
    });
});
