import { roundOrNull } from './rollingStats';
import { expectDefined } from './report';

export interface StatsReportLike {
    readonly forEach: (callback: (value: unknown) => void) => void;
    readonly get: (key: string) => unknown;
    readonly has: (key: string) => boolean;
}

export interface WebRtcAudioCursor {
    readonly jbDelay: number | null;
    readonly jbEmitted: number | null;
    readonly jbMinDelay: number | null;
    readonly lastAudioJbDelayMs: number | null;
    readonly lastAudioJbMinDelayMs: number | null;
    readonly lastAudioPlayoutDelayMs: number | null;
    readonly playoutDelay: number | null;
    readonly playoutSamples: number | null;
}

export interface WebRtcStatsCursor {
    readonly audio: WebRtcAudioCursor | null;
    readonly framesDecoded: number | null;
    readonly jbDelay: number | null;
    readonly jbEmitted: number | null;
    readonly lastDecodeMs: number | null;
    readonly lastJbDelayMs: number | null;
    readonly lastProcessingDelayMs: number | null;
    readonly timestamp: number;
    readonly totalDecode: number | null;
    readonly totalProc: number | null;
}

export interface ExtractedWebRtcStats {
    readonly audioConcealedSamples: number | null;
    readonly audioJbDelayMs: number | null;
    readonly audioJbMinDelayMs: number | null;
    readonly audioPacketsLost: number | null;
    readonly audioPacketsReceived: number | null;
    readonly audioPlayoutDelayMs: number | null;
    readonly codec: string | null;
    readonly cursor: WebRtcStatsCursor;
    readonly decodeMs: number | null;
    readonly fps: number | null;
    readonly frameHeight: number | null;
    readonly framesDecoded: number | null;
    readonly framesDropped: number | null;
    readonly framesReceived: number | null;
    readonly frameWidth: number | null;
    readonly jbDelayMs: number | null;
    readonly processingDelayMs: number | null;
    readonly rttMs: number | null;
}

export type MetaChannelMessage =
    | {
          readonly drawMs: number;
          readonly rtpTs: number | null;
          readonly t: 'frame';
      }
    | {
          readonly senderNowMs: number;
          readonly t: 'pong';
          readonly t0: number;
      };

export interface MetaFrameTable {
    readonly matchDrawMs: (rtpTimestamp: number | null) => number | null;
    readonly record: (drawMs: number, rtpTs: number | null) => void;
    readonly reset: () => void;
}

/**
 * Narrow an unknown value to a plain non-array record.
 * @param value - Candidate value.
 * @returns True when value is a plain object.
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read an own property from a plain record without walking its prototype chain.
 * @param record - Plain record.
 * @param key - Own key name.
 * @returns Own property value, or undefined when absent.
 */
function readOwn(
    record: Readonly<Record<string, unknown>>,
    key: string
): unknown {
    return Object.prototype.hasOwnProperty.call(record, key)
        ? record[key]
        : undefined;
}

/**
 * Read a finite numeric property from an object, or null.
 * @param source - Candidate record or null.
 * @param key - Property name.
 * @returns Finite number or null.
 */
function readNumber(
    source: Readonly<Record<string, unknown>> | null,
    key: string
): number | null {
    if (source === null) {
        return null;
    }

    const value = source[key];

    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Read a string property from an object, or null.
 * @param source - Candidate record or null.
 * @param key - Property name.
 * @returns String value or null.
 */
function readString(
    source: Readonly<Record<string, unknown>> | null,
    key: string
): string | null {
    if (source === null) {
        return null;
    }

    const value = source[key];

    return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Pick the first finite numeric property from primary or legacy fallback report.
 * @param primary - Modern inbound-rtp stats record.
 * @param fallback - Legacy Chrome 90 remote track stats record.
 * @param key - Stats property name.
 * @returns Finite number or null.
 */
function pickNum(
    primary: Readonly<Record<string, unknown>> | null,
    fallback: Readonly<Record<string, unknown>> | null,
    key: string
): number | null {
    return readNumber(primary, key) ?? readNumber(fallback, key);
}

/**
 * Compute scaled delta per unit count between two cumulative stats snapshots.
 * @param currTotal - Current cumulative numerator.
 * @param prevTotal - Previous cumulative numerator.
 * @param currCount - Current cumulative denominator.
 * @param prevCount - Previous cumulative denominator.
 * @param scale - Multiplier (for example 1000 to convert seconds to ms).
 * @returns Per-item scaled delta, or null when unavailable or non-monotonic.
 */
export function computeDeltaPerCount(
    currTotal: number | null,
    prevTotal: number | null,
    currCount: number | null,
    prevCount: number | null,
    scale = 1
): number | null {
    if (
        currTotal === null ||
        prevTotal === null ||
        currCount === null ||
        prevCount === null
    ) {
        return null;
    }

    const countDelta = currCount - prevCount;
    const totalDelta = currTotal - prevTotal;

    if (countDelta <= 0 || totalDelta < 0) {
        return null;
    }

    return (totalDelta / countDelta) * scale;
}

interface CumulativeRateStep {
    readonly count: number | null;
    readonly rate: number | null;
    readonly total: number | null;
}

/**
 * Advance one cumulative (total, count) stats counter pair while preserving
 * the previous counter and last computed rate across cached zero-delta polls.
 * Resets cleanly to null when either counter is missing or moves backwards.
 * @param currTotal - Current cumulative numerator.
 * @param prevTotal - Previous cumulative numerator from cursor.
 * @param currCount - Current cumulative denominator.
 * @param prevCount - Previous cumulative denominator from cursor.
 * @param prevRate - Previously computed non-null rate, or null.
 * @returns Updated counter pair and rounded rate.
 */
function stepCumulativeRate(
    currTotal: number | null,
    prevTotal: number | null,
    currCount: number | null,
    prevCount: number | null,
    prevRate: number | null
): CumulativeRateStep {
    if (
        currTotal === null ||
        currCount === null ||
        prevTotal === null ||
        prevCount === null
    ) {
        return { count: currCount, rate: null, total: currTotal };
    }

    if (currCount === prevCount && currTotal >= prevTotal) {
        return { count: prevCount, rate: prevRate, total: prevTotal };
    }

    return {
        count: currCount,
        rate: roundOrNull(
            computeDeltaPerCount(
                currTotal,
                prevTotal,
                currCount,
                prevCount,
                1000
            ),
            3
        ),
        total: currTotal
    };
}

/**
 * Extract inbound video, audio and ICE RTT metrics from an RTCStatsReport,
 * supporting both modern inbound-rtp and Chrome 90 legacy track reports.
 * @param stats - RTCStatsReport returned by RTCPeerConnection.getStats().
 * @param prev - Previous stats cursor for computing per-frame deltas.
 * @param nowMs - Fallback monotonic timestamp when inboundVideo has none.
 * @returns Frozen ExtractedWebRtcStats and next cursor.
 */
export function extractWebRtcStats(
    stats: StatsReportLike,
    prev: WebRtcStatsCursor | null,
    nowMs: number
): ExtractedWebRtcStats {
    const found: {
        activePair: Readonly<Record<string, unknown>> | null;
        inboundAudio: Readonly<Record<string, unknown>> | null;
        inboundVideo: Readonly<Record<string, unknown>> | null;
        legacyTrack: Readonly<Record<string, unknown>> | null;
        mediaPlayout: Readonly<Record<string, unknown>> | null;
        selectedPairId: string | null;
    } = {
        activePair: null,
        inboundAudio: null,
        inboundVideo: null,
        legacyTrack: null,
        mediaPlayout: null,
        selectedPairId: null
    };

    stats.forEach((raw) => {
        if (!isRecord(raw)) {
            return;
        }

        const kind = raw['kind'] ?? raw['mediaType'];
        const type = raw['type'];

        if (type === 'inbound-rtp' && kind === 'video') {
            found.inboundVideo = raw;
        } else if (
            type === 'track' &&
            raw['kind'] === 'video' &&
            raw['remoteSource'] === true
        ) {
            found.legacyTrack = raw;
        } else if (type === 'inbound-rtp' && kind === 'audio') {
            found.inboundAudio = raw;
        } else if (type === 'media-playout') {
            found.mediaPlayout = raw;
        } else if (type === 'transport') {
            const pairId = readString(raw, 'selectedCandidatePairId');

            if (pairId !== null) {
                found.selectedPairId = pairId;
            }
        } else if (
            type === 'candidate-pair' &&
            (raw['nominated'] === true || raw['state'] === 'succeeded')
        ) {
            if (found.activePair === null || raw['nominated'] === true) {
                found.activePair = raw;
            }
        }
    });

    if (found.selectedPairId !== null && stats.has(found.selectedPairId)) {
        const selected = stats.get(found.selectedPairId);

        if (isRecord(selected)) {
            found.activePair = selected;
        }
    }

    const {
        activePair,
        inboundAudio,
        inboundVideo,
        legacyTrack,
        mediaPlayout
    } = found;

    const timestamp = readNumber(inboundVideo, 'timestamp') ?? nowMs;
    const jbDelay = pickNum(inboundVideo, legacyTrack, 'jitterBufferDelay');
    const jbEmitted = pickNum(
        inboundVideo,
        legacyTrack,
        'jitterBufferEmittedCount'
    );
    const totalDecode = pickNum(inboundVideo, legacyTrack, 'totalDecodeTime');
    const totalProc = pickNum(
        inboundVideo,
        legacyTrack,
        'totalProcessingDelay'
    );
    const framesReceived = pickNum(inboundVideo, legacyTrack, 'framesReceived');
    const framesDecoded = pickNum(inboundVideo, legacyTrack, 'framesDecoded');
    const framesDropped = pickNum(inboundVideo, legacyTrack, 'framesDropped');
    let fps = pickNum(inboundVideo, legacyTrack, 'framesPerSecond');

    if (
        fps === null &&
        prev !== null &&
        timestamp > prev.timestamp &&
        framesDecoded !== null &&
        prev.framesDecoded !== null &&
        framesDecoded >= prev.framesDecoded
    ) {
        fps =
            (framesDecoded - prev.framesDecoded) /
            ((timestamp - prev.timestamp) / 1000);
    }

    const jbStep = stepCumulativeRate(
        jbDelay,
        prev?.jbDelay ?? null,
        jbEmitted,
        prev?.jbEmitted ?? null,
        prev?.lastJbDelayMs ?? null
    );
    const decodeStep = stepCumulativeRate(
        totalDecode,
        prev?.totalDecode ?? null,
        framesDecoded,
        prev?.framesDecoded ?? null,
        prev?.lastDecodeMs ?? null
    );
    const procStep = stepCumulativeRate(
        totalProc,
        prev?.totalProc ?? null,
        framesDecoded,
        prev?.framesDecoded ?? null,
        prev?.lastProcessingDelayMs ?? null
    );
    const codecId = readString(inboundVideo, 'codecId');
    let codec: string | null = null;

    if (codecId !== null && stats.has(codecId)) {
        const codecReport = stats.get(codecId);

        if (isRecord(codecReport)) {
            codec = readString(codecReport, 'mimeType');
        }
    }

    let audioCursor: WebRtcAudioCursor | null = null;
    let audioJbDelayMs: number | null = null;
    let audioJbMinDelayMs: number | null = null;
    let audioPlayoutDelayMs: number | null = null;

    if (inboundAudio !== null || mediaPlayout !== null) {
        const audioJb = readNumber(inboundAudio, 'jitterBufferDelay');
        const audioJbMin = readNumber(inboundAudio, 'jitterBufferMinimumDelay');
        const audioEmitted = readNumber(
            inboundAudio,
            'jitterBufferEmittedCount'
        );
        const playoutDelay = readNumber(mediaPlayout, 'totalPlayoutDelay');
        const playoutSamples = readNumber(mediaPlayout, 'totalSamplesCount');
        const prevAudio = prev?.audio ?? null;
        const audioJbStep = stepCumulativeRate(
            audioJb,
            prevAudio?.jbDelay ?? null,
            audioEmitted,
            prevAudio?.jbEmitted ?? null,
            prevAudio?.lastAudioJbDelayMs ?? null
        );
        const audioJbMinStep = stepCumulativeRate(
            audioJbMin,
            prevAudio?.jbMinDelay ?? null,
            audioEmitted,
            prevAudio?.jbEmitted ?? null,
            prevAudio?.lastAudioJbMinDelayMs ?? null
        );
        const playoutStep = stepCumulativeRate(
            playoutDelay,
            prevAudio?.playoutDelay ?? null,
            playoutSamples,
            prevAudio?.playoutSamples ?? null,
            prevAudio?.lastAudioPlayoutDelayMs ?? null
        );

        audioJbDelayMs = audioJbStep.rate;
        audioJbMinDelayMs = audioJbMinStep.rate;
        audioPlayoutDelayMs = playoutStep.rate;
        audioCursor = Object.freeze({
            jbDelay: audioJbStep.total,
            jbEmitted: audioJbStep.count,
            jbMinDelay: audioJbMinStep.total,
            lastAudioJbDelayMs: audioJbDelayMs,
            lastAudioJbMinDelayMs: audioJbMinDelayMs,
            lastAudioPlayoutDelayMs: audioPlayoutDelayMs,
            playoutDelay: playoutStep.total,
            playoutSamples: playoutStep.count
        });
    }

    const rttSec = readNumber(activePair, 'currentRoundTripTime');

    return Object.freeze({
        audioConcealedSamples: readNumber(inboundAudio, 'concealedSamples'),
        audioJbDelayMs,
        audioJbMinDelayMs,
        audioPacketsLost: readNumber(inboundAudio, 'packetsLost'),
        audioPacketsReceived: readNumber(inboundAudio, 'packetsReceived'),
        audioPlayoutDelayMs,
        codec,
        cursor: Object.freeze({
            audio: audioCursor,
            framesDecoded: decodeStep.count,
            jbDelay: jbStep.total,
            jbEmitted: jbStep.count,
            lastDecodeMs: decodeStep.rate,
            lastJbDelayMs: jbStep.rate,
            lastProcessingDelayMs: procStep.rate,
            timestamp,
            totalDecode: decodeStep.total,
            totalProc: procStep.total
        }),
        decodeMs: decodeStep.rate,
        fps: roundOrNull(fps, 2),
        frameHeight: pickNum(inboundVideo, legacyTrack, 'frameHeight'),
        framesDecoded,
        framesDropped,
        framesReceived,
        frameWidth: pickNum(inboundVideo, legacyTrack, 'frameWidth'),
        jbDelayMs: jbStep.rate,
        processingDelayMs: procStep.rate,
        rttMs: rttSec === null ? null : roundOrNull(rttSec * 1000, 3)
    });
}

/**
 * Parse a JSON message received over the WebRTC media 'meta' DataChannel.
 * @param raw - Event payload received from RTCDataChannel.
 * @returns Frozen MetaChannelMessage, or null when malformed or irrelevant.
 */
export function parseMetaChannelMessage(
    raw: unknown
): MetaChannelMessage | null {
    if (typeof raw !== 'string') {
        return null;
    }

    let parsed: unknown;

    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }

    if (!isRecord(parsed)) {
        return null;
    }

    const kind = readOwn(parsed, 't');

    if (kind === 'pong') {
        const senderNowMs = readOwn(parsed, 'senderNowMs');
        const t0 = readOwn(parsed, 't0');

        if (
            typeof t0 !== 'number' ||
            !Number.isFinite(t0) ||
            typeof senderNowMs !== 'number' ||
            !Number.isFinite(senderNowMs)
        ) {
            return null;
        }

        return Object.freeze({
            senderNowMs,
            t: 'pong',
            t0
        });
    }

    if (kind === 'frame') {
        const drawMs = readOwn(parsed, 'drawMs');

        if (typeof drawMs !== 'number' || !Number.isFinite(drawMs)) {
            return null;
        }

        const rtpTsRaw = readOwn(parsed, 'rtpTs');
        const rtpTs =
            typeof rtpTsRaw === 'number' && Number.isFinite(rtpTsRaw)
                ? rtpTsRaw >>> 0
                : null;

        return Object.freeze({
            drawMs,
            rtpTs,
            t: 'frame'
        });
    }

    return null;
}

interface MetaFrameEntry {
    readonly drawMs: number;
    readonly rtpTs: number | null;
}

/**
 * Create an O(1) bounded circular ring of recent sender frame draw timestamps
 * for matching requestVideoFrameCallback frames by 90 kHz RTP timestamp or
 * latest fallback without per-frame array shifting.
 * @param capacity - Maximum entries retained (default 256).
 * @returns Frozen MetaFrameTable.
 */
export function createMetaFrameTable(capacity = 256): MetaFrameTable {
    const limit = Math.max(1, Math.floor(capacity));
    const entries = new Array<MetaFrameEntry | undefined>(limit);
    let count = 0;
    let write = 0;

    return Object.freeze({
        matchDrawMs: (rtpTimestamp: number | null): number | null => {
            if (count === 0) {
                return null;
            }

            const latestIndex = (write - 1 + limit) % limit;

            if (rtpTimestamp !== null && Number.isFinite(rtpTimestamp)) {
                const target = rtpTimestamp >>> 0;
                const steps = Math.min(count, 64);

                for (let step = 0; step < steps; step += 1) {
                    const index = (latestIndex - step + limit) % limit;
                    const entry = expectDefined(entries[index], 'meta entry');

                    if (entry.rtpTs === target) {
                        return entry.drawMs;
                    }
                }
            }

            const latest = expectDefined(
                entries[latestIndex],
                'latest meta entry'
            );

            return latest.rtpTs === null ? latest.drawMs : null;
        },
        record: (drawMs: number, rtpTs: number | null): void => {
            if (!Number.isFinite(drawMs)) {
                return;
            }

            const normalizedRtp =
                rtpTs !== null && Number.isFinite(rtpTs) ? rtpTs >>> 0 : null;

            entries[write] = { drawMs, rtpTs: normalizedRtp };
            write = (write + 1) % limit;

            if (count < limit) {
                count += 1;
            }
        },
        reset: (): void => {
            entries.fill(undefined);
            count = 0;
            write = 0;
        }
    });
}
