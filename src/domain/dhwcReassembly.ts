import { EMPTY_BYTES } from './bytes';
import { expectDefined } from './report';
import { DHWC_FLAG, type DhwcChunkMessage, type DhwcFrame } from './dhwc';
import { isOvertaken, serialDistance } from './serialNumber';

export type DhwcDropReason = 'incomplete-frame' | 'reassembly-timeout';

export interface DhwcDroppedFrame {
    readonly frameId: number;
    readonly reason: DhwcDropReason;
}

export interface DhwcFrameReassembler {
    readonly drainDrops: () => readonly DhwcDroppedFrame[];
    readonly droppedIncomplete: () => number;
    /** Tell whether a keyframe is arriving that a lost frame, if any, did not overtake. */
    readonly isKeyframeArriving: (
        lostId: number | null,
        nowMs: number
    ) => boolean;
    readonly pruneExpired: (nowMs: number) => number;
    readonly push: (
        message: DhwcChunkMessage,
        nowMs?: number,
        isReliable?: boolean
    ) => DhwcFrame | null;
    readonly reset: () => void;
    /** Take the next frame that only waited for an older one. */
    readonly takeNext: (skipPayload?: boolean) => DhwcFrame | null;
}

export interface KeyframeRequestGate {
    readonly count: () => number;
    readonly reset: () => void;
    readonly tryAcquire: (nowMs: number) => boolean;
}

interface PendingFrameEntry {
    chunkCount: number;
    readonly chunks: (Uint8Array | undefined)[];
    codec: number;
    flags: number;
    frameId: number;
    hostDrawMs: number;
    /** Whether its channel loses nothing: then it is late, but never lost. */
    isReliable: boolean;
    /** Its key in the pending map. */
    key: number;
    /** When its last chunk came. */
    lastSeenMs: number;
    receivedChunks: number;
    totalBytes: number;
}

interface FrameMeta {
    readonly codec: number;
    readonly flags: number;
    readonly frameId: number;
    readonly hostDrawMs: number;
}

interface MutableDhwcFrame {
    codec: number;
    flags: number;
    frameId: number;
    hostDrawMs: number;
    payload: Uint8Array;
}

/**
 * Mutable state shared by one reassembler's operations.
 */
interface ReassemblerState {
    readonly acquireScratch: (size: number) => Uint8Array;
    readonly ageLimitMs: number;
    readonly drops: DhwcDroppedFrame[];
    readonly entryPool: PendingFrameEntry[];
    incompleteDropped: number;
    /** The newest keyframe or delta handed on. */
    lastFrameId: number | null;
    readonly limit: number;
    readonly outFrame: MutableDhwcFrame;
    readonly pending: Map<number, PendingFrameEntry>;
}

const EMPTY_DROPS: readonly DhwcDroppedFrame[] = Object.freeze([]);

/** A keyframe of which no chunk came for longer than this stands still. */
const ARRIVING_WITHIN_MS = 250;

/** Cap geometric scratch doubling above 256 KiB to avoid pinning multi-MB RAM. */
const SCRATCH_GROW_CAP = 262_144;

/** Double-buffered scratch slots cycling across released multi-chunk frames. */
const SCRATCH_SLOTS = 2;

/**
 * Tell whether a frame comes after the last one handed on, so that deltas
 * still to come may depend on it.
 * @param state - Reassembler state.
 * @param frameId - Frame id.
 * @returns True when it does, or when none was handed on yet.
 */
function isAwaited(state: ReassemblerState, frameId: number): boolean {
    return (
        state.lastFrameId === null ||
        serialDistance(state.lastFrameId, frameId) > 0
    );
}

/**
 * Find the oldest pending frame that passes a test.
 * @param state - Reassembler state.
 * @param accepts - The test.
 * @returns The entry, if there is any.
 */
function findOldest(
    state: ReassemblerState,
    accepts: (entry: PendingFrameEntry) => boolean
): PendingFrameEntry | undefined {
    let oldest: PendingFrameEntry | undefined;

    for (const entry of state.pending.values()) {
        if (
            accepts(entry) &&
            (oldest === undefined ||
                serialDistance(entry.frameId, oldest.frameId) > 0)
        ) {
            oldest = entry;
        }
    }

    return oldest;
}

/**
 * Remove a finished pending entry, clear payload references and return it to
 * the bounded pool so steady-state multi-chunk frames avoid entry/array churn.
 * @param state - Reassembler state.
 * @param entry - Entry to remove from state.pending.
 */
function releaseEntry(state: ReassemblerState, entry: PendingFrameEntry): void {
    state.pending.delete(entry.key);
    entry.chunks.fill(undefined, 0, entry.chunkCount);
    entry.lastSeenMs = 0;
    entry.receivedChunks = 0;
    entry.totalBytes = 0;

    if (state.entryPool.length < state.limit) {
        state.entryPool.push(entry);
    }
}

/**
 * Drop one pending frame and count it. The drop is reported unless no delta
 * still to come can depend on the frame.
 * @param state - Reassembler state.
 * @param entry - Pending frame being dropped.
 * @param reason - Drop reason.
 */
function dropPending(
    state: ReassemblerState,
    entry: PendingFrameEntry,
    reason: DhwcDropReason
): void {
    const { frameId } = entry;

    releaseEntry(state, entry);
    state.incompleteDropped += 1;

    if (isAwaited(state, frameId)) {
        state.drops.push({ frameId, reason });
    }
}

/**
 * Drop pending frames whose last chunk came longer ago than the age limit,
 * reporting each as a reassembly timeout: one that is still arriving is not
 * lost. Frames of a reliable channel never expire, nor do complete ones that
 * wait for an older one.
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

    for (const entry of state.pending.values()) {
        if (
            entry.receivedChunks < entry.chunkCount &&
            !entry.isReliable &&
            nowMs - entry.lastSeenMs >= state.ageLimitMs
        ) {
            dropPending(state, entry, 'reassembly-timeout');
            expired += 1;
        }
    }

    return expired;
}

/**
 * Drop pending frames older than a complete keyframe, which makes them
 * undecodable anyway.
 * @param state - Reassembler state.
 * @param keyFrameId - Frame id of the complete keyframe.
 */
function purgeOlderPending(state: ReassemblerState, keyFrameId: number): void {
    for (const entry of state.pending.values()) {
        if (serialDistance(entry.frameId, keyFrameId) > 0) {
            releaseEntry(state, entry);
            state.incompleteDropped += 1;
        }
    }
}

/**
 * Evict the oldest pending frame when there are more than the limit, reporting
 * it as an incomplete frame. A slow keyframe goes last: it alone lets the
 * picture go on.
 * @param state - Reassembler state.
 */
function evictOldest(state: ReassemblerState): void {
    if (state.pending.size <= state.limit) {
        return;
    }

    const [first] = state.pending.values();

    dropPending(
        state,
        expectDefined(
            findOldest(state, (entry) => (entry.flags & DHWC_FLAG.KEY) === 0) ??
                first,
            'oldest frame entry'
        ),
        'incomplete-frame'
    );
}

/**
 * Find the pending entry for a chunk's frame, creating it (and evicting the
 * oldest frames when over the limit) when this is the frame's first chunk.
 * @param state - Reassembler state.
 * @param key - Pending map key of the frame.
 * @param message - Decoded chunk message.
 * @param isReliable - Whether its channel loses nothing.
 * @returns The pending entry.
 */
function findOrCreateEntry(
    state: ReassemblerState,
    key: number,
    message: DhwcChunkMessage,
    isReliable: boolean
): PendingFrameEntry | null {
    const existing = state.pending.get(key);

    if (existing !== undefined) {
        return existing;
    }

    const entry = state.entryPool.pop() ?? {
        chunkCount: 0,
        chunks: [],
        codec: 0,
        flags: 0,
        frameId: 0,
        hostDrawMs: 0,
        isReliable: false,
        key: 0,
        lastSeenMs: 0,
        receivedChunks: 0,
        totalBytes: 0
    };

    entry.chunkCount = message.chunkCount;
    entry.codec = message.codec;
    entry.flags = message.flags;
    entry.frameId = message.frameId;
    entry.hostDrawMs = message.hostDrawMs;
    entry.isReliable = isReliable;
    entry.key = key;
    state.pending.set(key, entry);
    evictOldest(state);

    return state.pending.has(key) ? entry : null;
}

/**
 * Store a chunk's payload view unless that chunk index already arrived.
 * @param entry - Pending frame entry.
 * @param message - Decoded chunk message.
 */
function storeChunk(entry: PendingFrameEntry, message: DhwcChunkMessage): void {
    if (entry.chunks[message.chunkIdx] !== undefined) {
        return;
    }

    const { payload } = message;

    entry.chunks[message.chunkIdx] = payload;
    entry.receivedChunks += 1;
    entry.totalBytes += payload.byteLength;
}

/**
 * Create a double-buffered scratch allocator that doubles up to 256 KiB and
 * sizes exact above that cap.
 * @returns Allocator returning a reusable Uint8Array slice of exact length.
 */
function createScratchRing(): (size: number) => Uint8Array {
    const slots = new Array<Uint8Array | undefined>(SCRATCH_SLOTS);
    let cursor = 0;

    return (size: number): Uint8Array => {
        const slot = cursor;

        cursor = (slot + 1) % SCRATCH_SLOTS;

        let buffer = slots[slot];

        if (buffer === undefined || buffer.byteLength < size) {
            const grown = Math.min(
                (buffer === undefined ? 0 : buffer.byteLength) * 2,
                SCRATCH_GROW_CAP
            );

            buffer = new Uint8Array(Math.max(size, grown));
            slots[slot] = buffer;
        }

        return buffer.subarray(0, size);
    };
}

/**
 * Populate and return the reusable DhwcFrame output record.
 * @param state - Reassembler state.
 * @param source - Frame metadata fields.
 * @param payload - Reassembled or zero-copy payload view.
 * @returns Populated DhwcFrame view.
 */
function fillOutFrame(
    state: ReassemblerState,
    source: FrameMeta,
    payload: Uint8Array
): DhwcFrame {
    const { outFrame } = state;

    outFrame.codec = source.codec;
    outFrame.flags = source.flags;
    outFrame.frameId = source.frameId;
    outFrame.hostDrawMs = source.hostDrawMs;
    outFrame.payload = payload;

    return outFrame;
}

/**
 * Materialize a complete pending entry into the reusable DhwcFrame, returning
 * an empty payload when skipped, the single chunk zero-copy, or multi-chunk
 * payloads concatenated into a reusable scratch buffer.
 * @param state - Reassembler state owning the scratch ring.
 * @param entry - Pending frame entry with every chunk received.
 * @param skipPayload - When true, skip multi-chunk byte copying (e.g. broken chain).
 * @returns Reassembled frame.
 */
function mergeChunks(
    state: ReassemblerState,
    entry: PendingFrameEntry,
    skipPayload: boolean
): DhwcFrame {
    let payload: Uint8Array;

    if (skipPayload) {
        payload = EMPTY_BYTES;
    } else if (entry.chunkCount === 1) {
        payload = expectDefined(entry.chunks[0], 'chunk');
    } else {
        payload = state.acquireScratch(entry.totalBytes);

        let offset = 0;

        for (let idx = 0; idx < entry.chunkCount; idx += 1) {
            const chunk = expectDefined(entry.chunks[idx], 'chunk');

            payload.set(chunk, offset);
            offset += chunk.byteLength;
        }
    }

    return fillOutFrame(state, entry, payload);
}

/**
 * Decide whether a complete frame goes on. A description does at once, and so
 * does a keyframe, which outdates everything older. A delta waits while an
 * older frame is still arriving: it would be decoded against a missing one.
 * @param state - Reassembler state.
 * @param flags - Frame flags.
 * @param frameId - Frame id.
 * @returns True when it goes on, false when it waits.
 */
function releases(
    state: ReassemblerState,
    flags: number,
    frameId: number
): boolean {
    if ((flags & DHWC_FLAG.DESC) !== 0) {
        return true;
    }

    if ((flags & DHWC_FLAG.KEY) !== 0) {
        purgeOlderPending(state, frameId);
    } else if (state.pending.size > 0) {
        const oldest = findOldest(state, (entry) =>
            isAwaited(state, entry.frameId)
        );

        if (
            oldest !== undefined &&
            serialDistance(oldest.frameId, frameId) > 0
        ) {
            return false;
        }
    }

    // One that was overtaken makes nothing older due again.
    if (
        state.lastFrameId === null ||
        !isOvertaken(frameId, state.lastFrameId)
    ) {
        state.lastFrameId = frameId;
    }

    return true;
}

/**
 * Add one chunk, returning its frame once complete and due. Chunks whose count
 * disagrees with the frame's first chunk are ignored. Multi-chunk merges wait
 * until the frame is actually released so parked frames never alias scratch
 * buffers or waste copies when purged.
 * @param state - Reassembler state.
 * @param message - Decoded chunk message.
 * @param nowMs - Arrival time in milliseconds.
 * @param isReliable - Whether its channel loses nothing.
 * @returns Reassembled frame, or null when it is incomplete or has to wait.
 */
function pushChunk(
    state: ReassemblerState,
    message: DhwcChunkMessage,
    nowMs: number,
    isReliable: boolean
): DhwcFrame | null {
    // A keyframe outdates what is older: that is no loss to report.
    if ((message.flags & DHWC_FLAG.KEY) === 0) {
        pruneExpiredFrames(state, nowMs);
    }

    const key = message.frameId * 256 + message.flags;

    if (
        message.chunkCount === 1 &&
        releases(state, message.flags, message.frameId)
    ) {
        state.pending.delete(key);

        return fillOutFrame(state, message, message.payload);
    }

    const entry = findOrCreateEntry(state, key, message, isReliable);

    if (entry?.chunkCount !== message.chunkCount) {
        return null;
    }

    entry.lastSeenMs = nowMs;
    storeChunk(entry, message);

    if (
        entry.receivedChunks < entry.chunkCount ||
        !releases(state, entry.flags, entry.frameId)
    ) {
        return null;
    }

    const frame = mergeChunks(state, entry, false);

    releaseEntry(state, entry);

    return frame;
}

/**
 * Take the next frame that only waited for an older one.
 * @param state - Reassembler state.
 * @param skipPayload - When true, skip multi-chunk byte copies for frames about to be dropped.
 * @returns The frame, or null when none is due.
 */
function takeNextFrame(
    state: ReassemblerState,
    skipPayload: boolean
): DhwcFrame | null {
    if (state.pending.size === 0) {
        return null;
    }

    const next = findOldest(state, (entry) => isAwaited(state, entry.frameId));

    if (next === undefined || next.receivedChunks < next.chunkCount) {
        return null;
    }

    const frame = mergeChunks(state, next, skipPayload);

    state.lastFrameId = next.frameId;
    releaseEntry(state, next);

    return frame;
}

/**
 * Tell whether a keyframe is arriving, which it is while its chunks keep
 * coming, and will let the picture go on.
 * @param state - Reassembler state.
 * @param lostId - The latest frame that was lost, or null when none was.
 * @param nowMs - Current monotonic time in milliseconds.
 * @returns True when one is.
 */
function hasArrivingKeyframe(
    state: ReassemblerState,
    lostId: number | null,
    nowMs: number
): boolean {
    for (const { flags, frameId, lastSeenMs } of state.pending.values()) {
        if (
            (flags & DHWC_FLAG.KEY) !== 0 &&
            nowMs - lastSeenMs <= ARRIVING_WITHIN_MS &&
            (lostId === null || !isOvertaken(frameId, lostId))
        ) {
            return true;
        }
    }

    return false;
}

/**
 * Create a bounded timed reassembler for single-chunk and multi-chunk DHWC
 * frames, which hands deltas on in the order of their ids.
 * Uses numeric frame keys and fixed chunk arrays to avoid per-chunk string and
 * Map allocations on the 60 fps hot path.
 * @param maxPending - Maximum incomplete frames retained simultaneously.
 * @param maxAgeMs - Milliseconds after its last chunk at which an incomplete frame is given up.
 * @returns Frozen DhwcFrameReassembler.
 */
export function createFrameReassembler(
    maxPending = 32,
    maxAgeMs = 30
): DhwcFrameReassembler {
    const state: ReassemblerState = {
        acquireScratch: createScratchRing(),
        ageLimitMs: Math.max(0, maxAgeMs),
        drops: [],
        entryPool: [],
        incompleteDropped: 0,
        lastFrameId: null,
        limit: Math.max(1, Math.floor(maxPending)),
        outFrame: {
            codec: 0,
            flags: 0,
            frameId: 0,
            hostDrawMs: 0,
            payload: EMPTY_BYTES
        },
        pending: new Map<number, PendingFrameEntry>()
    };

    return Object.freeze({
        drainDrops: (): readonly DhwcDroppedFrame[] =>
            state.drops.length === 0 ? EMPTY_DROPS : state.drops.splice(0),
        droppedIncomplete: (): number => state.incompleteDropped,
        isKeyframeArriving: (lostId: number | null, nowMs: number): boolean =>
            hasArrivingKeyframe(state, lostId, nowMs),
        pruneExpired: (nowMs: number): number =>
            pruneExpiredFrames(state, nowMs),
        push: (
            message: DhwcChunkMessage,
            nowMs = 0,
            isReliable = false
        ): DhwcFrame | null => pushChunk(state, message, nowMs, isReliable),
        reset: (): void => {
            state.pending.clear();
            state.drops.length = 0;
            state.incompleteDropped = 0;
            state.lastFrameId = null;
            state.outFrame.payload = EMPTY_BYTES;
        },
        takeNext: (skipPayload = false): DhwcFrame | null =>
            takeNextFrame(state, skipPayload)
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
