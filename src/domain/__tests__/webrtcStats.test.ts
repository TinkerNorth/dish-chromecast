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
        expect(computeDeltaPerCount(10, 10, 5, 4, 1000)).toBe(0);
        expect(computeDeltaPerCount(2, 1, 5, 3)).toBe(0.5);
        expect(computeDeltaPerCount(null, 1, 2, 1, 1000)).toBeNull();
        expect(computeDeltaPerCount(1, null, 2, 1, 1000)).toBeNull();
        expect(computeDeltaPerCount(1, 0, null, 1, 1000)).toBeNull();
        expect(computeDeltaPerCount(1, 0, 2, null, 1000)).toBeNull();
        expect(computeDeltaPerCount(1, 0, 10, 10, 1000)).toBeNull();
        expect(computeDeltaPerCount(1, 0, 9, 10, 1000)).toBeNull();
        expect(computeDeltaPerCount(0.5, 1.0, 20, 10, 1000)).toBeNull();
    });

    test('returns null instead of NaN or Infinity for non-finite or overflowing inputs', () => {
        expect(
            computeDeltaPerCount(Number.POSITIVE_INFINITY, 0, 2, 1)
        ).toBeNull();
        expect(computeDeltaPerCount(1, 0, Number.NaN, 0)).toBeNull();
        expect(computeDeltaPerCount(1, 0, 2, 1, Number.NaN)).toBeNull();
        expect(
            computeDeltaPerCount(Number.MAX_VALUE, -Number.MAX_VALUE, 2, 1)
        ).toBeNull();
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
                    concealedSamples: 120,
                    jitterBufferDelay: 0.2,
                    jitterBufferEmittedCount: 50,
                    jitterBufferMinimumDelay: 0.1,
                    mediaType: 'audio',
                    packetsLost: 1,
                    packetsReceived: 200,
                    type: 'inbound-rtp'
                }
            ],
            [
                'playout-1',
                {
                    kind: 'audio',
                    totalPlayoutDelay: 960,
                    totalSamplesCount: 48_000,
                    type: 'media-playout'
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
        expect(first.audioJbMinDelayMs).toBeNull();
        expect(first.audioPlayoutDelayMs).toBeNull();
        expect(first.audioPacketsReceived).toBe(200);
        expect(first.audioPacketsLost).toBe(1);
        expect(first.audioConcealedSamples).toBe(120);
        expect(Object.isFrozen(first.cursor.audio)).toBe(true);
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
                    concealedSamples: 144,
                    jitterBufferDelay: 0.5,
                    jitterBufferEmittedCount: 100,
                    jitterBufferMinimumDelay: 0.25,
                    kind: 'audio',
                    packetsLost: 2,
                    packetsReceived: 400,
                    type: 'inbound-rtp'
                }
            ],
            [
                'playout-1',
                {
                    kind: 'audio',
                    totalPlayoutDelay: 2160,
                    totalSamplesCount: 96_000,
                    type: 'media-playout'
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
        expect(second.audioJbMinDelayMs).toBe(3);
        expect(second.audioPlayoutDelayMs).toBe(25);
        expect(second.audioPacketsReceived).toBe(400);
        expect(second.audioPacketsLost).toBe(2);
        expect(second.audioConcealedSamples).toBe(144);
        expect(second.rttMs).toBe(1.8);

        // Cached zero-delta Chrome getStats() poll preserves all prior non-null rates and counters.
        const cached = extractWebRtcStats(secondMap, second.cursor, 2500);

        expect(cached.jbDelayMs).toBe(15);
        expect(cached.decodeMs).toBe(3);
        expect(cached.processingDelayMs).toBe(7);
        expect(cached.audioJbDelayMs).toBe(6);
        expect(cached.audioJbMinDelayMs).toBe(3);
        expect(cached.audioPlayoutDelayMs).toBe(25);
        expect(cached.cursor.jb.rate).toBe(15);
        expect(cached.cursor.audio?.playout.rate).toBe(25);

        // Next real advance after cached poll computes exact delta from the preserved baseline.
        const thirdMap = new Map<string, unknown>([
            [
                'v-in',
                {
                    framesDecoded: 180,
                    jitterBufferDelay: 2.1,
                    jitterBufferEmittedCount: 180,
                    kind: 'video',
                    timestamp: 3000,
                    totalDecodeTime: 0.42,
                    totalProcessingDelay: 0.96,
                    type: 'inbound-rtp'
                }
            ],
            [
                'a-in',
                {
                    jitterBufferDelay: 0.7,
                    jitterBufferEmittedCount: 150,
                    jitterBufferMinimumDelay: 0.35,
                    kind: 'audio',
                    type: 'inbound-rtp'
                }
            ],
            [
                'playout-1',
                {
                    kind: 'audio',
                    totalPlayoutDelay: 3120,
                    totalSamplesCount: 144_000,
                    type: 'media-playout'
                }
            ]
        ]);
        const third = extractWebRtcStats(thirdMap, cached.cursor, 3000);

        expect(third.jbDelayMs).toBe(10);
        expect(third.decodeMs).toBe(2);
        expect(third.processingDelayMs).toBe(4);
        expect(third.audioJbDelayMs).toBe(4);
        expect(third.audioJbMinDelayMs).toBe(2);
        expect(third.audioPlayoutDelayMs).toBe(20);

        // Non-monotonic counter rollback resets cursor and returns null cleanly.
        const resetMap = new Map<string, unknown>([
            [
                'v-in',
                {
                    framesDecoded: 10,
                    jitterBufferDelay: 0.1,
                    jitterBufferEmittedCount: 10,
                    kind: 'video',
                    timestamp: 4000,
                    totalDecodeTime: 0.02,
                    totalProcessingDelay: 0.04,
                    type: 'inbound-rtp'
                }
            ],
            [
                'a-in',
                {
                    jitterBufferDelay: 0.7,
                    jitterBufferEmittedCount: 150,
                    jitterBufferMinimumDelay: 0.2,
                    kind: 'audio',
                    type: 'inbound-rtp'
                }
            ],
            [
                'playout-1',
                {
                    kind: 'audio',
                    totalPlayoutDelay: 2000,
                    totalSamplesCount: 160_000,
                    type: 'media-playout'
                }
            ]
        ]);
        const rolledBack = extractWebRtcStats(resetMap, third.cursor, 4000);

        expect(rolledBack.jbDelayMs).toBeNull();
        expect(rolledBack.decodeMs).toBeNull();
        expect(rolledBack.processingDelayMs).toBeNull();
        expect(rolledBack.audioJbDelayMs).toBe(4);
        expect(rolledBack.audioJbMinDelayMs).toBeNull();
        expect(rolledBack.audioPlayoutDelayMs).toBeNull();

        // media-playout present without inbound-rtp audio still extracts playout delay cleanly.
        const playoutOnlyFirst = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'p1',
                    {
                        totalPlayoutDelay: 100,
                        totalSamplesCount: 10_000,
                        type: 'media-playout'
                    }
                ]
            ]),
            null,
            4000
        );
        const playoutOnlySecond = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'p1',
                    {
                        totalPlayoutDelay: 250,
                        totalSamplesCount: 20_000,
                        type: 'media-playout'
                    }
                ]
            ]),
            playoutOnlyFirst.cursor,
            5000
        );

        expect(playoutOnlyFirst.audioPlayoutDelayMs).toBeNull();
        expect(playoutOnlySecond.audioPlayoutDelayMs).toBe(15);
        expect(playoutOnlySecond.audioJbDelayMs).toBeNull();
        expect(playoutOnlySecond.audioPacketsReceived).toBeNull();

        // Video bitrateKbps computes from bytesReceived deltas, retains null when
        // count stays flat after the first sample, retains a positive rate on flat
        // polls, and resets to null on byte rollback.
        const bit1 = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'v',
                    {
                        bytesReceived: 1000,
                        kind: 'video',
                        type: 'inbound-rtp'
                    }
                ]
            ]),
            null,
            1000
        );

        expect(bit1.bitrateKbps).toBeNull();

        const bitFlatNull = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'v',
                    {
                        bytesReceived: 1000,
                        kind: 'video',
                        type: 'inbound-rtp'
                    }
                ]
            ]),
            bit1.cursor,
            1000
        );

        expect(bitFlatNull.bitrateKbps).toBeNull();

        const bit2 = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'v',
                    {
                        bytesReceived: 1_001_000,
                        kind: 'video',
                        type: 'inbound-rtp'
                    }
                ]
            ]),
            bitFlatNull.cursor,
            2000
        );

        expect(bit2.bitrateKbps).toBe(8000);

        const bitFlatCached = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'v',
                    {
                        bytesReceived: 1_001_000,
                        kind: 'video',
                        type: 'inbound-rtp'
                    }
                ]
            ]),
            bit2.cursor,
            2000
        );

        expect(bitFlatCached.bitrateKbps).toBe(8000);

        const bitRollback = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'v',
                    {
                        bytesReceived: 500,
                        kind: 'video',
                        type: 'inbound-rtp'
                    }
                ]
            ]),
            bitFlatCached.cursor,
            3000
        );

        expect(bitRollback.bitrateKbps).toBeNull();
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

    test('ignores inbound-rtp reports of unknown kind and non-remote or audio track reports', () => {
        const stats = new Map<string, unknown>([
            [
                'rtp-other',
                { framesDecoded: 1, kind: 'data', type: 'inbound-rtp' }
            ],
            [
                'track-local',
                {
                    framesDecoded: 2,
                    kind: 'video',
                    remoteSource: false,
                    type: 'track'
                }
            ],
            [
                'track-audio',
                {
                    framesDecoded: 3,
                    kind: 'audio',
                    remoteSource: true,
                    type: 'track'
                }
            ]
        ]);
        const result = extractWebRtcStats(stats, null, 1000);

        expect(result.framesDecoded).toBeNull();
        expect(result.audioJbDelayMs).toBeNull();
        expect(result.cursor.audio).toBeNull();
    });

    test('ignores candidate pairs that are neither nominated nor succeeded', () => {
        const stats = new Map<string, unknown>([
            [
                'pair-ok',
                {
                    currentRoundTripTime: 0.004,
                    nominated: false,
                    state: 'succeeded',
                    type: 'candidate-pair'
                }
            ],
            [
                'pair-probing',
                {
                    currentRoundTripTime: 0.5,
                    nominated: false,
                    state: 'in-progress',
                    type: 'candidate-pair'
                }
            ]
        ]);

        expect(extractWebRtcStats(stats, null, 1000).rttMs).toBe(4);
        expect(
            extractWebRtcStats(
                new Map<string, unknown>([
                    [
                        'pair-failed',
                        {
                            currentRoundTripTime: 0.5,
                            state: 'failed',
                            type: 'candidate-pair'
                        }
                    ]
                ]),
                null,
                1000
            ).rttMs
        ).toBeNull();
    });

    test('prefers transport.selectedCandidatePairId over succeeded pairs, rejects NaN/empty strings and extracts audio without media-playout', () => {
        const selectedWins = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'pair-other',
                    {
                        currentRoundTripTime: 0.05,
                        nominated: true,
                        state: 'succeeded',
                        type: 'candidate-pair'
                    }
                ],
                [
                    'pair-selected',
                    {
                        currentRoundTripTime: 0.007,
                        nominated: false,
                        state: 'in-progress',
                        type: 'candidate-pair'
                    }
                ],
                [
                    'transport-1',
                    {
                        selectedCandidatePairId: 'pair-selected',
                        type: 'transport'
                    }
                ],
                ['codec-empty', { mimeType: '', type: 'codec' }],
                [
                    'v-in',
                    {
                        codecId: 'codec-empty',
                        frameWidth: Number.NaN,
                        kind: 'video',
                        type: 'inbound-rtp'
                    }
                ]
            ]),
            null,
            1000
        );

        expect(selectedWins.rttMs).toBe(7);
        expect(selectedWins.codec).toBeNull();
        expect(selectedWins.frameWidth).toBeNull();

        // Nominated candidate-pair wins over succeeded regardless of iteration order.
        const nominatedFirst = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'p1',
                    {
                        currentRoundTripTime: 0.003,
                        nominated: true,
                        state: 'in-progress',
                        type: 'candidate-pair'
                    }
                ],
                [
                    'p2',
                    {
                        currentRoundTripTime: 0.009,
                        nominated: false,
                        state: 'succeeded',
                        type: 'candidate-pair'
                    }
                ]
            ]),
            null,
            1000
        );

        expect(nominatedFirst.rttMs).toBe(3);

        // Inbound-rtp audio without media-playout still extracts jitter-buffer deltas.
        const aud1 = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'a-in',
                    {
                        jitterBufferDelay: 0.1,
                        jitterBufferEmittedCount: 10,
                        kind: 'audio',
                        type: 'inbound-rtp'
                    }
                ]
            ]),
            null,
            1000
        );
        const aud2 = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'a-in',
                    {
                        jitterBufferDelay: 0.3,
                        jitterBufferEmittedCount: 20,
                        kind: 'audio',
                        type: 'inbound-rtp'
                    }
                ]
            ]),
            aud1.cursor,
            2000
        );

        expect(aud2.audioJbDelayMs).toBe(20);
        expect(aud2.audioPlayoutDelayMs).toBeNull();

        // Same count with rolled-back total resets cumulative rate to null.
        const audRollback = extractWebRtcStats(
            new Map<string, unknown>([
                [
                    'a-in',
                    {
                        jitterBufferDelay: 0.2,
                        jitterBufferEmittedCount: 20,
                        kind: 'audio',
                        type: 'inbound-rtp'
                    }
                ]
            ]),
            aud2.cursor,
            3000
        );

        expect(audRollback.audioJbDelayMs).toBeNull();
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

        expect(
            parseMetaChannelMessage(
                JSON.stringify({
                    drawMs: 100.5,
                    rtpTs: 0x8000_0001,
                    t: 'frame'
                })
            )
        ).toEqual({
            drawMs: 100.5,
            rtpTs: 0x8000_0001,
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

        // Unsigned 32-bit RTP timestamps with bit 31 set match cleanly.
        table.record(75.0, 0x8000_0001);
        expect(table.matchDrawMs(0x8000_0001)).toBe(75.0);
        expect(table.matchDrawMs(Number.POSITIVE_INFINITY)).toBeNull();

        // Search window is strictly bounded to the 64 most recent entries.
        const large = createMetaFrameTable(80);

        for (let idx = 1; idx <= 70; idx += 1) {
            large.record(idx * 10, idx);
        }

        expect(large.matchDrawMs(7)).toBe(70);
        expect(large.matchDrawMs(6)).toBeNull();
        expect(large.matchDrawMs(70)).toBe(700);
    });
});
