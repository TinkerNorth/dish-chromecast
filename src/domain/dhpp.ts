import { expectDefined } from './report';
import { asByteView } from './bytes';
import { computePercentiles, roundOrNull } from './rollingStats';

export const DHPP_MAGIC_0 = 0x44;

export const DHPP_MAGIC_1 = 0x48;

export const DHPP_MAGIC_2 = 0x50;

export const DHPP_MAGIC_3 = 0x50;

export const DHPP_KIND_PING = 1;

export const DHPP_KIND_PONG = 2;

export const DHPP_PACKET_BYTES = 32;

export type DhppClockKind = typeof DHPP_KIND_PING | typeof DHPP_KIND_PONG;

export interface DhppClockPacket {
    readonly clientT0Ms: number;
    readonly hostNowMs: number;
    readonly kind: DhppClockKind;
    readonly seq: number;
}

export interface ClockSample {
    readonly clientT0Ms: number;
    readonly clientT1Ms: number;
    readonly hostNowMs: number;
    readonly offsetMs: number;
    readonly rttMs: number;
}

export interface ClockSyncSummary {
    readonly offsetMs: number | null;
    readonly rttMinMs: number | null;
    readonly rttP50Ms: number | null;
    readonly rttP95Ms: number | null;
    readonly samples: number;
}

export interface ClockSyncTracker {
    readonly bestSample: () => ClockSample | null;
    readonly hostToClientMs: (hostMs: number) => number | null;
    readonly recordSample: (
        clientT0Ms: number,
        hostNowMs: number,
        clientT1Ms: number
    ) => ClockSample | null;
    readonly reset: () => void;
    readonly summary: () => ClockSyncSummary;
    readonly totalSamples: () => number;
}

/**
 * Encode one 32-byte DHPP clock PING or PONG packet.
 * @param packet - Clock packet fields.
 * @returns 32-byte encoded Uint8Array.
 */
export function encodeClockPacket(
    packet: DhppClockPacket
): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(DHPP_PACKET_BYTES);
    const view = new DataView(out.buffer, out.byteOffset, DHPP_PACKET_BYTES);

    view.setUint8(0, DHPP_MAGIC_0);
    view.setUint8(1, DHPP_MAGIC_1);
    view.setUint8(2, DHPP_MAGIC_2);
    view.setUint8(3, DHPP_MAGIC_3);
    view.setUint8(4, packet.kind & 0xff);
    view.setUint32(8, packet.seq >>> 0, true);
    view.setFloat64(16, packet.clientT0Ms, true);
    view.setFloat64(24, packet.hostNowMs, true);

    return out;
}

/**
 * Decode one 32-byte DHPP clock PING or PONG packet.
 * @param input - Raw ArrayBuffer or Uint8Array.
 * @returns Frozen clock packet, or null when malformed or truncated.
 */
export function decodeClockPacket(
    input: ArrayBuffer | Uint8Array
): DhppClockPacket | null {
    const bytes = asByteView(input);

    if (bytes.byteLength < DHPP_PACKET_BYTES) {
        return null;
    }

    const view = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        DHPP_PACKET_BYTES
    );

    if (
        view.getUint8(0) !== DHPP_MAGIC_0 ||
        view.getUint8(1) !== DHPP_MAGIC_1 ||
        view.getUint8(2) !== DHPP_MAGIC_2 ||
        view.getUint8(3) !== DHPP_MAGIC_3
    ) {
        return null;
    }

    const kindByte = view.getUint8(4);

    if (kindByte !== DHPP_KIND_PING && kindByte !== DHPP_KIND_PONG) {
        return null;
    }

    const seq = view.getUint32(8, true);
    const clientT0Ms = view.getFloat64(16, true);
    const hostNowMs = view.getFloat64(24, true);

    if (!Number.isFinite(clientT0Ms) || !Number.isFinite(hostNowMs)) {
        return null;
    }

    return Object.freeze({
        clientT0Ms,
        hostNowMs,
        kind: kindByte,
        seq
    });
}

/**
 * Create a best-of-N minimum-RTT clock offset tracker converting host
 * monotonic milliseconds into receiver monotonic milliseconds:
 * clientMs = hostMs + offsetMs. Caches the minimum-RTT sample in a ring buffer
 * so hostToClientMs is O(1) on every video and audio frame. totalSamples
 * counts every accepted sample for the life of the tracker (reset keeps it):
 * it is written once per answered clock ping, at most a few times a second,
 * and read by the stream liveness check to tell that the sender still answers.
 * @param windowSize - Maximum recent RTT samples retained (default 16).
 * @returns Frozen ClockSyncTracker.
 */
export function createClockSync(windowSize = 16): ClockSyncTracker {
    const limit = Math.max(1, Math.floor(windowSize));
    const samples: ClockSample[] = [];
    let cachedBest: ClockSample | null = null;
    let cursor = 0;
    let total = 0;

    const recomputeBest = (): void => {
        const startIndex = samples.length < limit ? 0 : cursor;
        let best = expectDefined(samples[startIndex], 'clock sample');

        for (let offset = 1; offset < samples.length; offset += 1) {
            const candidate = expectDefined(
                samples[(startIndex + offset) % samples.length],
                'clock sample'
            );

            if (candidate.rttMs < best.rttMs) {
                best = candidate;
            }
        }

        cachedBest = best;
    };

    return Object.freeze({
        bestSample: (): ClockSample | null => cachedBest,
        hostToClientMs: (hostMs: number): number | null => {
            if (cachedBest === null || !Number.isFinite(hostMs)) {
                return null;
            }

            return hostMs + cachedBest.offsetMs;
        },
        recordSample: (
            clientT0Ms: number,
            hostNowMs: number,
            clientT1Ms: number
        ): ClockSample | null => {
            const rttMs = clientT1Ms - clientT0Ms;

            if (
                !Number.isFinite(clientT0Ms) ||
                !Number.isFinite(hostNowMs) ||
                !Number.isFinite(clientT1Ms) ||
                rttMs < 0
            ) {
                return null;
            }

            const clientMidMs = (clientT0Ms + clientT1Ms) * 0.5;
            const offsetMs = clientMidMs - hostNowMs;
            const sample: ClockSample = Object.freeze({
                clientT0Ms,
                clientT1Ms,
                hostNowMs,
                offsetMs,
                rttMs
            });

            if (samples.length < limit) {
                samples.push(sample);
            } else {
                samples[cursor] = sample;
            }

            cursor = (cursor + 1) % limit;
            total += 1;
            recomputeBest();

            return sample;
        },
        reset: (): void => {
            samples.length = 0;
            cachedBest = null;
            cursor = 0;
        },
        summary: (): ClockSyncSummary => {
            const best = cachedBest;
            const rttStats = computePercentiles(
                samples.map((entry) => entry.rttMs)
            );

            return Object.freeze({
                offsetMs: best === null ? null : roundOrNull(best.offsetMs, 3),
                rttMinMs: best === null ? null : roundOrNull(best.rttMs, 3),
                rttP50Ms: rttStats.p50,
                rttP95Ms: rttStats.p95,
                samples: samples.length
            });
        },
        totalSamples: (): number => total
    });
}
