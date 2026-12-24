import {
    PROTOCOL_VERSION,
    type DisplaySize,
    type OutgoingMessage,
    type ReceiverPhase,
    type StreamFailure,
    type StreamFailureReason,
    type StreamStatus
} from './protocol';
import type { ProbeRow, ReceiverState } from './receiverState';

export interface ScreenView {
    readonly hidden: boolean;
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

export const STALLED_STATUS = 'Connection lost, waiting for the stream';

const FAILURE_STATUS: Readonly<Record<StreamFailureReason, string>> =
    Object.freeze({
        'connection-failed': 'Stream ended: the connection was lost',
        'decoder-failed': 'Stream ended: this device could not decode it',
        'stall-timeout': 'Stream ended: the connection was lost',
        'start-failed': 'Stream could not start',
        'start-timeout': 'Stream could not start: no video arrived',
        unsupported: 'Stream could not start'
    });

/**
 * Describe a stream failure for the screen, naming the engine's reason when
 * it gave one.
 * @param failure - The last stream failure.
 * @returns One status line.
 */
function failureStatus(failure: StreamFailure): string {
    const base = FAILURE_STATUS[failure.reason];

    return failure.message === null ? base : `${base}: ${failure.message}`;
}

/**
 * Derive the status line: a running probe wins, then the stream stage, then
 * the last stream failure, then the idle state.
 * @param state - Receiver state.
 * @returns One status line.
 */
export function deriveStatusText(state: ReceiverState): string {
    if (state.probe === 'running') {
        return 'Probing this device';
    }

    if (state.session !== null) {
        if (state.session.stage === 'stalled') {
            return STALLED_STATUS;
        }

        return state.session.stage === 'live' ? 'Streaming' : 'Starting stream';
    }

    if (state.streamFailure !== null) {
        return failureStatus(state.streamFailure);
    }

    return state.lifecycle === 'ready' ? 'Ready' : 'Starting';
}

/**
 * Derive what the idle screen shows. It is hidden only while a stream is
 * live: a starting or stalled stream keeps its status line on screen.
 * @param state - Receiver state.
 * @returns Frozen screen view.
 */
export function deriveScreenView(state: ReceiverState): ScreenView {
    return Object.freeze({
        hidden: state.session?.stage === 'live',
        rows: state.probeRows,
        status: deriveStatusText(state)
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
