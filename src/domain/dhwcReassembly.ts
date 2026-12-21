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

/**
 * Mutable state shared by one reassembler's operations.
 */
interface ReassemblerState {
    readonly ageLimitMs: number;
    readonly drops: DhwcDroppedFrame[];
    incompleteDropped: number;
    readonly limit: number;
    readonly pending: Map<number, PendingFrameEntry>;
}

const EMPTY_DROPS: readonly DhwcDroppedFrame[] = Object.freeze([]);

/**
 * Drop one pending frame, counting it and optionally queueing a drop notice.
 * @param state - Reassembler state.
 * @param key - Pending map key of the frame.
 * @param entry - Pending frame being dropped.
 * @param reason - Drop reason to report, or null to drop silently.
 */
function dropPending(
    state: ReassemblerState,
    key: number,
    entry: PendingFrameEntry,
    reason: DhwcDropReason | null
): void {
    state.pending.delete(key);
    state.incompleteDropped += 1;

    if (reason !== null) {
        state.drops.push(Object.freeze({ frameId: entry.frameId, reason }));
    }
}

/**
 * Drop pending frames older than the age limit, reporting each as a
 * reassembly timeout. Frames pushed without a timestamp never expire.
 * @param state - Reassembler state.
 * @param nowMs - Current monotonic time in milliseconds.
 * @returns Number of frames that expired.
 */
function pruneExpiredFrames(state: ReassemblerState, nowMs: number): number {
    if (
        state.pending.size === 0 ||
        state.ageLimitMs <= 0 ||
        !Number.isFinite(nowMs) ||
        nowMs <= 0
    ) {
        return 0;
    }

    let expired = 0;

    for (const [key, entry] of state.pending) {
        if (
            entry.firstSeenMs > 0 &&
            nowMs - entry.firstSeenMs >= state.ageLimitMs
        ) {
            dropPending(state, key, entry, 'reassembly-timeout');
            expired += 1;
        }
    }

    return expired;
}

/**
 * Silently drop pending frames older than a completed keyframe, which makes
 * them undecodable anyway.
 * @param state - Reassembler state.
 * @param keyFrameId - Frame id of the completed keyframe.
 */
function purgeOlderPending(state: ReassemblerState, keyFrameId: number): void {
    for (const [key, entry] of state.pending) {
        if (entry.frameId < keyFrameId) {
            dropPending(state, key, entry, null);
        }
    }
}

/**
 * Evict the oldest pending frames until at most the pending limit remain,
 * reporting each as an incomplete frame.
 * @param state - Reassembler state.
 */
function evictOldest(state: ReassemblerState): void {
    while (state.pending.size > state.limit) {
        const oldestKey = expectDefined(
            state.pending.keys().next().value,
            'oldest frame key'
        );
        const oldest = expectDefined(
            state.pending.get(oldestKey),
            'oldest frame entry'
        );

        dropPending(state, oldestKey, oldest, 'incomplete-frame');
    }
}

/**
 * Find the pending entry for a chunk's frame, creating it (and evicting the
 * oldest frames when over the limit) when this is the frame's first chunk.
 * @param state - Reassembler state.
 * @param key - Pending map key of the frame.
 * @param message - Decoded chunk message.
 * @param nowMs - Arrival time in milliseconds.
 * @returns The pending entry.
 */
function findOrCreateEntry(
    state: ReassemblerState,
    key: number,
    message: DhwcChunkMessage,
    nowMs: number
): PendingFrameEntry {
    const existing = state.pending.get(key);

    if (existing !== undefined) {
        return existing;
    }

    const entry: PendingFrameEntry = {
        chunkCount: message.chunkCount,
        chunks: new Array<Uint8Array | undefined>(message.chunkCount),
        codec: message.codec,
        firstSeenMs: nowMs,
        flags: message.flags,
        frameId: message.frameId,
        hostDrawMs: message.hostDrawMs,
        receivedChunks: 0,
        totalBytes: 0
    };

    state.pending.set(key, entry);
    evictOldest(state);

    return entry;
}

/**
 * Store a copy of a chunk's payload unless that chunk index already arrived.
 * @param entry - Pending frame entry.
 * @param message - Decoded chunk message.
 */
function storeChunk(entry: PendingFrameEntry, message: DhwcChunkMessage): void {
    if (entry.chunks[message.chunkIdx] !== undefined) {
        return;
    }

    const copy = copyBytes(message.payload);

    entry.chunks[message.chunkIdx] = copy;
    entry.receivedChunks += 1;
    entry.totalBytes += copy.byteLength;
}

/**
 * Concatenate a complete pending frame's chunks into one frozen frame.
 * @param entry - Pending frame entry with every chunk received.
 * @returns Frozen reassembled frame.
 */
function mergeChunks(entry: PendingFrameEntry): DhwcFrame {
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
}

/**
 * Pass a single-chunk frame straight through as an independent copy.
 * @param state - Reassembler state.
 * @param message - Decoded single-chunk message.
 * @param nowMs - Arrival time in milliseconds.
 * @returns Frozen frame.
 */
function pushSingleChunk(
    state: ReassemblerState,
    message: DhwcChunkMessage,
    nowMs: number
): DhwcFrame {
    if ((message.flags & DHWC_FLAG.KEY) !== 0) {
        purgeOlderPending(state, message.frameId);
    }

    pruneExpiredFrames(state, nowMs);

    return Object.freeze({
        codec: message.codec,
        flags: message.flags,
        frameId: message.frameId,
        hostDrawMs: message.hostDrawMs,
        payload: copyBytes(message.payload)
    });
}

/**
 * Add one chunk of a multi-chunk frame, returning the frame once complete.
 * Chunks whose count disagrees with the frame's first chunk are ignored.
 * @param state - Reassembler state.
 * @param message - Decoded chunk message.
 * @param nowMs - Arrival time in milliseconds.
 * @returns Frozen frame when this chunk completed it, otherwise null.
 */
function pushMultiChunk(
    state: ReassemblerState,
    message: DhwcChunkMessage,
    nowMs: number
): DhwcFrame | null {
    pruneExpiredFrames(state, nowMs);

    const key = message.frameId * 256 + (message.flags & 0xff);
    const entry = findOrCreateEntry(state, key, message, nowMs);

    if (entry.chunkCount !== message.chunkCount) {
        return null;
    }

    storeChunk(entry, message);

    if (entry.receivedChunks < entry.chunkCount) {
        return null;
    }

    state.pending.delete(key);

    if ((entry.flags & DHWC_FLAG.KEY) !== 0) {
        purgeOlderPending(state, entry.frameId);
    }

    return mergeChunks(entry);
}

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
    const state: ReassemblerState = {
        ageLimitMs: Math.max(0, maxAgeMs),
        drops: [],
        incompleteDropped: 0,
        limit: Math.max(1, Math.floor(maxPending)),
        pending: new Map<number, PendingFrameEntry>()
    };

    return Object.freeze({
        drainDrops: (): readonly DhwcDroppedFrame[] =>
            state.drops.length === 0
                ? EMPTY_DROPS
                : Object.freeze(state.drops.splice(0)),
        droppedIncomplete: (): number => state.incompleteDropped,
        pruneExpired: (nowMs: number): number =>
            pruneExpiredFrames(state, nowMs),
        push: (message: DhwcChunkMessage, nowMs = 0): DhwcFrame | null =>
            message.chunkCount === 1
                ? pushSingleChunk(state, message, nowMs)
                : pushMultiChunk(state, message, nowMs),
        reset: (): void => {
            state.pending.clear();
            state.drops.length = 0;
            state.incompleteDropped = 0;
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
