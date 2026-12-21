import { expectDefined } from './report';
import { copyBytes } from './bytes';
import { DHWC_FLAG, type DhwcChunkMessage, type DhwcFrame } from './dhwc';

export type DhwcDropReason = 'incomplete-frame' | 'reassembly-timeout';

export interface DhwcDroppedFrame {
    readonly frameId: number;
    readonly reason: DhwcDropReason;
}

export interface DhwcFrameReassembler {
    readonly drainDrops: () => readonly DhwcDroppedFrame[];
    readonly droppedIncomplete: () => number;
    readonly pruneExpired: (nowMs: number) => number;
    readonly push: (
        message: DhwcChunkMessage,
        nowMs?: number
    ) => DhwcFrame | null;
    readonly reset: () => void;
}

export interface KeyframeRequestGate {
    readonly count: () => number;
    readonly reset: () => void;
    readonly tryAcquire: (nowMs: number) => boolean;
}

interface PendingFrameEntry {
    readonly chunkCount: number;
    readonly chunks: (Uint8Array | undefined)[];
    readonly codec: number;
    readonly firstSeenMs: number;
    readonly flags: number;
    readonly frameId: number;
    readonly hostDrawMs: number;
    receivedChunks: number;
    totalBytes: number;
}

const EMPTY_DROPS: readonly DhwcDroppedFrame[] = Object.freeze([]);

/**
 * Create a bounded timed reassembler for single-chunk and multi-chunk DHWC frames.
 * Uses numeric frame keys and fixed chunk arrays to avoid per-chunk string and
 * Map allocations on the 60 fps hot path.
 * @param maxPending - Maximum incomplete frames retained simultaneously.
 * @param maxAgeMs - Maximum milliseconds an incomplete frame stays pending before timeout.
 * @returns Frozen DhwcFrameReassembler.
 */
export function createFrameReassembler(
    maxPending = 32,
    maxAgeMs = 80
): DhwcFrameReassembler {
    const limit = Math.max(1, Math.floor(maxPending));
    const ageLimitMs = Math.max(0, maxAgeMs);
    const drops: DhwcDroppedFrame[] = [];
    const pending = new Map<number, PendingFrameEntry>();
    let incompleteDropped = 0;

    const pruneExpired = (nowMs: number): number => {
        if (
            pending.size === 0 ||
            ageLimitMs <= 0 ||
            !Number.isFinite(nowMs) ||
            nowMs <= 0
        ) {
            return 0;
        }

        let expired = 0;

        for (const [entryKey, entry] of pending) {
            if (
                entry.firstSeenMs > 0 &&
                nowMs - entry.firstSeenMs >= ageLimitMs
            ) {
                pending.delete(entryKey);
                incompleteDropped += 1;
                drops.push(
                    Object.freeze({
                        frameId: entry.frameId,
                        reason: 'reassembly-timeout'
                    })
                );
                expired += 1;
            }
        }

        return expired;
    };
    const purgeOlderPending = (keyFrameId: number): void => {
        if (pending.size === 0) {
            return;
        }

        for (const [entryKey, entry] of pending) {
            if (entry.frameId < keyFrameId) {
                pending.delete(entryKey);
                incompleteDropped += 1;
            }
        }
    };
    const evictOldest = (): void => {
        while (pending.size > limit) {
            const oldestKey = expectDefined(
                pending.keys().next().value,
                'oldest frame key'
            );
            const oldest = expectDefined(
                pending.get(oldestKey),
                'oldest frame entry'
            );

            pending.delete(oldestKey);
            incompleteDropped += 1;
            drops.push(
                Object.freeze({
                    frameId: oldest.frameId,
                    reason: 'incomplete-frame'
                })
            );
        }
    };

    return Object.freeze({
        drainDrops: (): readonly DhwcDroppedFrame[] =>
            drops.length === 0 ? EMPTY_DROPS : Object.freeze(drops.splice(0)),
        droppedIncomplete: (): number => incompleteDropped,
        pruneExpired,
        push: (message: DhwcChunkMessage, nowMs = 0): DhwcFrame | null => {
            if (message.chunkCount === 1) {
                if ((message.flags & DHWC_FLAG.KEY) !== 0) {
                    purgeOlderPending(message.frameId);
                }

                pruneExpired(nowMs);

                return Object.freeze({
                    codec: message.codec,
                    flags: message.flags,
                    frameId: message.frameId,
                    hostDrawMs: message.hostDrawMs,
                    payload: copyBytes(message.payload)
                });
            }

            pruneExpired(nowMs);

            const key = message.frameId * 256 + (message.flags & 0xff);
            let entry = pending.get(key);

            if (entry === undefined) {
                entry = {
                    chunkCount: message.chunkCount,
                    chunks: new Array<Uint8Array | undefined>(
                        message.chunkCount
                    ),
                    codec: message.codec,
                    firstSeenMs: nowMs,
                    flags: message.flags,
                    frameId: message.frameId,
                    hostDrawMs: message.hostDrawMs,
                    receivedChunks: 0,
                    totalBytes: 0
                };
                pending.set(key, entry);
                evictOldest();
            }

            if (entry.chunkCount !== message.chunkCount) {
                return null;
            }

            if (entry.chunks[message.chunkIdx] === undefined) {
                const copy = copyBytes(message.payload);

                entry.chunks[message.chunkIdx] = copy;
                entry.receivedChunks += 1;
                entry.totalBytes += copy.byteLength;
            }

            if (entry.receivedChunks < entry.chunkCount) {
                return null;
            }

            pending.delete(key);

            if ((entry.flags & DHWC_FLAG.KEY) !== 0) {
                purgeOlderPending(entry.frameId);
            }

            const merged = new Uint8Array(entry.totalBytes);
            let offset = 0;

            for (let idx = 0; idx < entry.chunkCount; idx += 1) {
                const chunk = expectDefined(entry.chunks[idx], `chunk ${idx}`);

                merged.set(chunk, offset);
                offset += chunk.byteLength;
            }

            return Object.freeze({
                codec: entry.codec,
                flags: entry.flags,
                frameId: entry.frameId,
                hostDrawMs: entry.hostDrawMs,
                payload: merged
            });
        },
        reset: (): void => {
            pending.clear();
            drops.length = 0;
            incompleteDropped = 0;
        }
    });
}

/**
 * Create a rate limiter gating receiver-to-sender STREAM_KEYFRAME requests to
 * at most one emission per minIntervalMs window.
 * @param minIntervalMs - Minimum milliseconds between permitted emissions (default 250).
 * @returns Frozen KeyframeRequestGate.
 */
export function createKeyframeRequestGate(
    minIntervalMs = 250
): KeyframeRequestGate {
    const intervalMs = Math.max(0, minIntervalMs);
    let lastSentAtMs: number | null = null;
    let sentCount = 0;

    return Object.freeze({
        count: (): number => sentCount,
        reset: (): void => {
            lastSentAtMs = null;
            sentCount = 0;
        },
        tryAcquire: (nowMs: number): boolean => {
            if (!Number.isFinite(nowMs)) {
                return false;
            }

            if (lastSentAtMs !== null && nowMs - lastSentAtMs < intervalMs) {
                return false;
            }

            lastSentAtMs = nowMs;
            sentCount += 1;

            return true;
        }
    });
}
