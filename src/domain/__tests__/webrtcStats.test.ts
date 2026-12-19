import { describe, expect, test } from 'vitest';
import {
    computeDeltaPerCount,
    createMetaFrameTable,
    extractWebRtcStats,
    parseMetaChannelMessage
} from '../webrtcStats';

describe('computeDeltaPerCount', () => {
    test('returns scaled per-item delta and rejects missing or non-monotonic inputs', () => {
        expect(computeDeltaPerCount(1.5, 1.0, 100, 50, 1000)).toBe(10);
        expect(computeDeltaPerCount(2, 1, 5, 3)).toBe(0.5);
        expect(computeDeltaPerCount(null, 1, 2, 1, 1000)).toBeNull();
        expect(computeDeltaPerCount(1, null, 2, 1, 1000)).toBeNull();
        expect(computeDeltaPerCount(1, 0, null, 1, 1000)).toBeNull();
        expect(computeDeltaPerCount(1, 0, 2, null, 1000)).toBeNull();
        expect(computeDeltaPerCount(1, 0, 10, 10, 1000)).toBeNull();
        expect(computeDeltaPerCount(0.5, 1.0, 20, 10, 1000)).toBeNull();
    });
});

describe('extractWebRtcStats', () => {
    test('extracts modern inbound-rtp video, audio, codec and transport candidate-pair deltas', () => {
        const firstMap = new Map<string, unknown>([
            ['bad', 'ignored'],
            ['codec-v', { mimeType: 'video/H264', type: 'codec' }],
            [
                'v-in',
                {
                    codecId: 'codec-v',
                    frameHeight: 1080,
                    framesDecoded: 60,
                    framesDropped: 1,
                    framesPerSecond: 59.94,
                    framesReceived: 61,
                    frameWidth: 1920,
                    jitterBufferDelay: 0.6,
                    jitterBufferEmittedCount: 60,
                    kind: 'video',
                    timestamp: 1000,
                    totalDecodeTime: 0.12,
                    totalProcessingDelay: 0.3,
                    type: 'inbound-rtp'
                }
            ],
            [
                'a-in',
                {
                    jitterBufferDelay: 0.2,
                    jitterBufferEmittedCount: 50,
                    mediaType: 'audio',
                    type: 'inbound-rtp'
                }
            ],
            [
                'pair-1',
                {
                    currentRoundTripTime: 0.0045,
                    nominated: false,
                    state: 'succeeded',
                    type: 'candidate-pair'
                }
            ],
            [
                'pair-2',
                {
                    currentRoundTripTime: 0.0022,
                    nominated: true,
                    state: 'succeeded',
                    type: 'candidate-pair'
                }
            ],
            [
                'transport-1',
                {
                    selectedCandidatePairId: 'pair-2',
                    type: 'transport'
                }
            ]
        ]);
        const first = extractWebRtcStats(firstMap, null, 999);

        expect(Object.isFrozen(first)).toBe(true);
        expect(first.codec).toBe('video/H264');
        expect(first.fps).toBe(59.94);
        expect(first.frameWidth).toBe(1920);
        expect(first.frameHeight).toBe(1080);
        expect(first.framesReceived).toBe(61);
        expect(first.framesDecoded).toBe(60);
        expect(first.framesDropped).toBe(1);
        expect(first.jbDelayMs).toBeNull();
        expect(first.decodeMs).toBeNull();
        expect(first.processingDelayMs).toBeNull();
        expect(first.audioJbDelayMs).toBeNull();
        expect(first.rttMs).toBe(2.2);

        const secondMap = new Map<string, unknown>([
            ['codec-v', { mimeType: 'video/H264', type: 'codec' }],
            [
                'v-in',
                {
                    codecId: 'codec-v',
                    frameHeight: 1080,
                    framesDecoded: 120,
                    framesDropped: 2,
                    framesPerSecond: 60,
                    framesReceived: 122,
                    frameWidth: 1920,
                    jitterBufferDelay: 1.5,
                    jitterBufferEmittedCount: 120,
                    kind: 'video',
                    timestamp: 2000,
                    totalDecodeTime: 0.3,
                    totalProcessingDelay: 0.72,
                    type: 'inbound-rtp'
                }
            ],
            [
                'a-in',
                {
                    jitterBufferDelay: 0.5,
                    jitterBufferEmittedCount: 100,
                    kind: 'audio',
                    type: 'inbound-rtp'
                }
            ],
            [
                'pair-2',
                {
                    currentRoundTripTime: 0.0018,
                    nominated: true,
                    state: 'succeeded',
                    type: 'candidate-pair'
                }
            ]
        ]);
        const second = extractWebRtcStats(secondMap, first.cursor, 2000);

        expect(second.jbDelayMs).toBe(15);
        expect(second.decodeMs).toBe(3);
        expect(second.processingDelayMs).toBe(7);
        expect(second.audioJbDelayMs).toBe(6);
        expect(second.rttMs).toBe(1.8);
    });

    test('falls back to Chrome 90 legacy track report, computes delta fps and handles missing or invalid records', () => {
        const firstMap = new Map<string, unknown>([
            [
                'v-track',
                {
                    frameHeight: 720,
                    framesDecoded: 30,
                    framesDropped: 0,
                    framesReceived: 30,
                    frameWidth: 1280,
                    jitterBufferDelay: 0.3,
                    jitterBufferEmittedCount: 30,
                    kind: 'video',
                    remoteSource: true,
                    type: 'track'
                }
            ],
            [
                'transport-empty',
                {
                    selectedCandidatePairId: '',
                    type: 'transport'
                }
            ]
        ]);
        const first = extractWebRtcStats(firstMap, null, 1000);

        expect(first.frameWidth).toBe(1280);
        expect(first.frameHeight).toBe(720);
        expect(first.fps).toBeNull();
        expect(first.codec).toBeNull();
        expect(first.rttMs).toBeNull();

        const secondMap = new Map<string, unknown>([
            [
                'v-in',
                {
                    codecId: 'codec-bad',
                    mediaType: 'video',
                    type: 'inbound-rtp'
                }
            ],
            ['codec-bad', 'not-an-object'],
            [
                'v-track',
                {
                    framesDecoded: 90,
                    jitterBufferDelay: 0.9,
                    jitterBufferEmittedCount: 90,
                    kind: 'video',
                    remoteSource: true,
                    type: 'track'
                }
            ],
            [
                'pair-a',
                {
                    currentRoundTripTime: 0.005,
                    nominated: false,
                    state: 'succeeded',
                    type: 'candidate-pair'
                }
            ],
            [
                'pair-b',
                {
                    currentRoundTripTime: 0.008,
                    nominated: false,
                    state: 'succeeded',
                    type: 'candidate-pair'
                }
            ],
            [
                'transport-bad-pair',
                {
                    selectedCandidatePairId: 'pair-bad',
                    type: 'transport'
                }
            ],
            ['pair-bad', 'not-a-record'],
            [
                'a-in',
                {
                    jitterBufferDelay: 0.1,
                    jitterBufferEmittedCount: 10,
                    kind: 'audio',
                    type: 'inbound-rtp'
                }
            ]
        ]);
        const second = extractWebRtcStats(secondMap, first.cursor, 2000);

        expect(second.fps).toBe(60);
        expect(second.jbDelayMs).toBe(10);
        expect(second.codec).toBeNull();
        expect(second.rttMs).toBe(5);
        expect(second.audioJbDelayMs).toBeNull();

        const empty = extractWebRtcStats(new Map<string, unknown>(), null, 500);

        expect(empty.framesDecoded).toBeNull();
        expect(empty.rttMs).toBeNull();
    });
});

describe('parseMetaChannelMessage', () => {
    test('parses valid pong and frame messages and rejects invalid payloads', () => {
        expect(
            parseMetaChannelMessage(
                JSON.stringify({ senderNowMs: 500.5, t: 'pong', t0: 10.25 })
            )
        ).toEqual({
            senderNowMs: 500.5,
            t: 'pong',
            t0: 10.25
        });

        expect(
            parseMetaChannelMessage(
                JSON.stringify({ drawMs: 100.5, rtpTs: 90000, t: 'frame' })
            )
        ).toEqual({
            drawMs: 100.5,
            rtpTs: 90000,
            t: 'frame'
        });

        expect(
            parseMetaChannelMessage(
                JSON.stringify({ drawMs: 100.5, rtpTs: null, t: 'frame' })
            )
        ).toEqual({
            drawMs: 100.5,
            rtpTs: null,
            t: 'frame'
        });

        expect(parseMetaChannelMessage(123)).toBeNull();
        expect(parseMetaChannelMessage('{not-json')).toBeNull();
        expect(parseMetaChannelMessage('[]')).toBeNull();
        expect(parseMetaChannelMessage('{}')).toBeNull();
        expect(
            parseMetaChannelMessage(JSON.stringify({ t: 'ping', t0: 1 }))
        ).toBeNull();
        expect(
            parseMetaChannelMessage(
                JSON.stringify({ senderNowMs: 'bad', t: 'pong', t0: 1 })
            )
        ).toBeNull();
        expect(
            parseMetaChannelMessage(
                JSON.stringify({ drawMs: 'bad', t: 'frame' })
            )
        ).toBeNull();
    });
});

describe('createMetaFrameTable', () => {
    test('matches by RTP timestamp, falls back to latest untagged entry, bounds capacity and resets', () => {
        const table = createMetaFrameTable(3);

        expect(Object.isFrozen(table)).toBe(true);
        expect(table.matchDrawMs(90_000)).toBeNull();

        table.record(Number.NaN, 90_000);
        expect(table.matchDrawMs(90_000)).toBeNull();

        table.record(10.5, 90_000);
        table.record(27.2, 91_500);
        expect(table.matchDrawMs(90_000)).toBe(10.5);
        expect(table.matchDrawMs(91_500)).toBe(27.2);
        expect(table.matchDrawMs(99_999)).toBeNull();

        table.record(44.0, null);
        expect(table.matchDrawMs(null)).toBe(44.0);
        expect(table.matchDrawMs(99_999)).toBe(44.0);

        table.record(60.0, 93_000);
        expect(table.matchDrawMs(90_000)).toBeNull();
        expect(table.matchDrawMs(93_000)).toBe(60.0);

        table.reset();
        expect(table.matchDrawMs(93_000)).toBeNull();
    });
});
