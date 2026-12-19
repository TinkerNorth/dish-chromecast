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
    keyframeRequests: 2,
    present: 'immediate',
    presentE2eP50Ms: 14.4,
    presentE2eP95Ms: 18.2,
    qMax: 3,
    rafFps: 60,
    render: 'webgl2',
    rttMs: 1.8,
    unorderedVideo: true,
    webgpuAdapter: null
};

const BASE_WEBRTC_METRICS: WebRtcMediaMetrics = {
    audioJbDelayMs: 18.5,
    codec: 'video/H264',
    decodeMs: 3.1,
    e2eP50Ms: 16.4,
    fps: 60,
    frameHeight: 1440,
    framesDecoded: 300,
    framesDropped: 2,
    framesReceived: 302,
    frameWidth: 2560,
    jbDelayMs: 6.2,
    playbackDropped: 0,
    playbackTotal: 300,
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
            title: 'Northern Light'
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
            title: 'Northern Light'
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
            title: 'Northern Light'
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
            title: 'Northern Light'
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
                'FPS 59.9  E2E 14.4ms  RTT 1.8ms',
                'DEC 2.3ms  DRAW 0.9ms  DROP 1  Q 3  IDR 2',
                'AUD DEC 0.7ms  E2E 9.4ms  DROP 1'
            ],
            phase: 'visible',
            title: 'Northern Light'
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
            'FPS 59.9  E2E 11.2ms  RTT 1.8ms',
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
        expect(audioNoSink.lines[0]).toBe('FPS --  E2E --  RTT --');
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
    });

    test('renders webrtc-media metrics with and without optional codec, resolution and audio JB', () => {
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
                'FPS 60.0  E2E 16.4ms  RTT 2.0ms',
                'DEC 3.1ms  JB 6.2ms  DROP 2',
                'AUD JB 18.5ms'
            ],
            phase: 'visible',
            title: 'Northern Light'
        });

        const sparse = buildOverlayViewModel(
            'pinned',
            {
                metrics: {
                    ...BASE_WEBRTC_METRICS,
                    audioJbDelayMs: null,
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
            lines: ['FPS 59.5  E2E --  RTT --', 'DEC --  JB --  DROP 0'],
            phase: 'visible',
            title: 'Northern Light'
        });
    });
});
