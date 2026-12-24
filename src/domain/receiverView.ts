import {
    PROTOCOL_VERSION,
    type DisplaySize,
    type OutgoingMessage,
    type ReceiverPhase,
    type StreamFailure,
    type StreamFailureReason,
    type StreamStage,
    type StreamStatus
} from './protocol';
import type { ProbeRow, ReceiverState } from './receiverState';
import type { ScreenWords } from './words';

export interface ScreenView {
    readonly hidden: boolean;
    readonly report: boolean;
    readonly rows: readonly ProbeRow[];
    readonly status: string;
}

export interface StatusSnapshot {
    readonly phase: ReceiverPhase;
    readonly stream: StreamStatus | null;
    readonly streamFailure: StreamFailure | null;
}

/** What a STATUS says about the receiver itself, fixed from start to stop. */
export interface ReceiverIdentity {
    readonly display: DisplaySize | null;
    readonly version: string;
}

const PROBING = 'Probing this device';

/**
 * Say why the last stream ended, in the TV's words. The detailed reason goes
 * to the senders in STATUS.
 * @param reason - Machine-readable failure reason.
 * @param words - The TV's words.
 * @returns One status line.
 */
function failureLine(reason: StreamFailureReason, words: ScreenWords): string {
    switch (reason) {
        case 'connection-failed':
        case 'stall-timeout':
            return words.lost;
        case 'decoder-failed':
        case 'start-failed':
        case 'start-timeout':
        case 'unsupported':
            return words.unshown;
    }
}

/**
 * Say which stage a stream without a picture is in, in the TV's words.
 * @param stage - Stream stage.
 * @param words - The TV's words.
 * @returns One status line, empty while the picture shows.
 */
function stageLine(stage: StreamStage, words: ScreenWords): string {
    switch (stage) {
        case 'live':
            return '';
        case 'stalled':
            return words.lost;
        case 'starting':
            return words.starting;
    }
}

/**
 * Derive the one line on the TV, which is also the Cast application state:
 * the stream's stage, then a running probe, then why the last stream ended.
 * @param state - Receiver state.
 * @param words - The TV's words.
 * @returns One status line, empty when there is nothing to say.
 */
export function deriveStatusText(
    state: ReceiverState,
    words: ScreenWords
): string {
    if (state.session !== null) {
        return stageLine(state.session.stage, words);
    }

    if (state.probe === 'running') {
        return PROBING;
    }

    return state.streamFailure === null
        ? ''
        : failureLine(state.streamFailure.reason, words);
}

/**
 * Derive what the TV shows when it is not the picture, which hides it only
 * while a stream is live. It is the glyph and the status line, or the report
 * of a probe while no stream has anything to say.
 * @param state - Receiver state.
 * @param words - The TV's words.
 * @returns Frozen screen view.
 */
export function deriveScreenView(
    state: ReceiverState,
    words: ScreenWords
): ScreenView {
    const reported = state.probeRows.length > 0 && state.streamFailure === null;

    return Object.freeze({
        hidden: state.session?.stage === 'live',
        report:
            state.session === null && (state.probe === 'running' || reported),
        rows: state.probeRows,
        status: deriveStatusText(state, words)
    });
}

/**
 * Derive the status senders are told: a requested or running probe wins, then
 * an active stream session, then the idle phase.
 * @param state - Receiver state.
 * @returns Frozen status snapshot.
 */
export function deriveStatus(state: ReceiverState): StatusSnapshot {
    const { session } = state;
    let phase: ReceiverPhase =
        state.lifecycle === 'ready' ? 'ready' : 'starting';

    if (state.probe !== 'idle') {
        phase = 'probing';
    } else if (session !== null) {
        phase = 'streaming';
    }

    return Object.freeze({
        phase,
        stream:
            session === null
                ? null
                : Object.freeze({
                      mode: session.mode,
                      sessionId: session.sessionId,
                      stage: session.stage
                  }),
        streamFailure: state.streamFailure
    });
}

/**
 * Tell whether two status snapshots would read the same to a sender, so an
 * unchanged status is never broadcast twice.
 * @param a - One snapshot, or null before the first broadcast.
 * @param b - Another snapshot.
 * @returns True when nothing a sender sees differs.
 */
export function sameStatus(
    a: StatusSnapshot | null,
    b: StatusSnapshot
): boolean {
    return (
        a?.phase === b.phase &&
        a.streamFailure === b.streamFailure &&
        a.stream?.sessionId === b.stream?.sessionId &&
        a.stream?.stage === b.stream?.stage
    );
}

/**
 * Build a STATUS message from a snapshot.
 * @param status - Status snapshot.
 * @param identity - Screen size and receiver version.
 * @param requestId - Correlation id of the request, or null for a broadcast.
 * @returns STATUS message.
 */
export function buildStatusMessage(
    status: StatusSnapshot,
    identity: ReceiverIdentity,
    requestId: string | null
): OutgoingMessage {
    return {
        display: identity.display,
        phase: status.phase,
        protocol: PROTOCOL_VERSION,
        requestId,
        stream: status.stream,
        streamFailure: status.streamFailure,
        type: 'STATUS',
        version: identity.version
    };
}
