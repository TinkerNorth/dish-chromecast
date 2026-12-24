import type {
    StreamAnswerCommand,
    StreamFailure,
    StreamFailureReason,
    StreamHealth,
    StreamIceCommand,
    StreamStartCommand,
    StreamSyncDelayCommand
} from './protocol';
import { cancelProbe, sendError } from './receiverProbeReducer';
import {
    armLeaveTimer,
    clearTimer,
    reduction,
    STREAM_STALL_FAIL_AFTER_MS,
    STREAM_START_REFUSE_MS,
    STREAM_START_TIMEOUT_MS,
    withState,
    type ReceiverEffect,
    type ReceiverState,
    type Reduction,
    type StreamSessionState
} from './receiverState';

const INACTIVE_SESSION = 'unknown or inactive stream session';
const NOT_OWNER = 'stream is owned by another sender';
const START_REFUSED = 'no picture in time, start again later';

const STOP_STREAM_EFFECTS: readonly ReceiverEffect[] = Object.freeze([
    { type: 'StopOverlay' },
    clearTimer('stall'),
    { type: 'StopStream' }
]);

/**
 * Build the refusal for a command from a sender other than the owner of the
 * current stream.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param requestId - Correlation id of the command.
 * @returns The refusal, or null when the sender may act.
 */
export function refuseNonOwner(
    state: ReceiverState,
    senderId: string,
    requestId: string | null
): Reduction | null {
    const { session } = state;

    if (session === null || session.ownerId === senderId) {
        return null;
    }

    return reduction(state, [
        sendError(senderId, requestId, NOT_OWNER, 'not-owner')
    ]);
}

/**
 * Build the refusal for a session-scoped command from a non-owner or for a
 * session other than the active one.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param requestId - Correlation id of the command.
 * @param sessionId - Session the command targets.
 * @returns The active session, or the refusal.
 */
function requireSession(
    state: ReceiverState,
    senderId: string,
    requestId: string | null,
    sessionId: string | null
): Reduction | StreamSessionState {
    const refusal = refuseNonOwner(state, senderId, requestId);

    if (refusal !== null) {
        return refusal;
    }

    const { session } = state;

    if (
        session === null ||
        (sessionId !== null && session.sessionId !== sessionId)
    ) {
        return reduction(state, [
            sendError(senderId, requestId, INACTIVE_SESSION, 'inactive-session')
        ]);
    }

    return session;
}

/**
 * End the current stream, if any: every stream generation is retired, the
 * engine is stopped and the stall timer and HUD are cleared. The start
 * deadline belongs to the owner, not to the stream, and runs on.
 * @param state - Current state.
 * @param streamFailure - Why the stream failed, or null for a clean end.
 * @returns Reduction.
 */
export function endStream(
    state: ReceiverState,
    streamFailure: StreamFailure | null
): Reduction {
    return reduction(
        withState(state, {
            generation: state.generation + 1,
            session: null,
            streamFailure
        }),
        STOP_STREAM_EFFECTS
    );
}

/**
 * End the current stream as failed: the TV says why, and the receiver closes
 * after the grace period, whoever is connected.
 * @param state - Current state.
 * @param session - The failing session.
 * @param reason - Machine-readable failure reason.
 * @param message - Engine failure text, when there is one.
 * @param after - Effects to run after the teardown.
 * @returns Reduction.
 */
export function failStream(
    state: ReceiverState,
    session: StreamSessionState,
    reason: StreamFailureReason,
    message: string | null = null,
    after: readonly ReceiverEffect[] = []
): Reduction {
    const ended = endStream(
        state,
        Object.freeze({ message, reason, sessionId: session.sessionId })
    );

    return reduction(ended.state, [
        ...ended.effects,
        armLeaveTimer(),
        ...after
    ]);
}

/**
 * Build the effect that bounds a start, or the refusal that follows it.
 * @param delayMs - Length of the bound.
 * @returns ArmTimer effect for the start timer.
 */
function armStartTimer(delayMs: number): ReceiverEffect {
    return {
        delayMs,
        event: { type: 'StreamStartTimedOut' },
        timer: 'start',
        type: 'ArmTimer'
    };
}

/**
 * Handle STREAM_START: refuse a second sender, and one whose start deadline
 * has just passed; otherwise open a new generation-scoped session owned by the
 * sender, cancel a probe and forget a pending close. The deadline runs from
 * the owner's first start without a picture, so that one that keeps starting
 * cannot hold the TV.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_START command.
 * @returns Reduction.
 */
export function reduceStreamStart(
    state: ReceiverState,
    senderId: string,
    command: StreamStartCommand
): Reduction {
    const refusal = refuseNonOwner(state, senderId, command.requestId);

    if (refusal !== null) {
        return refusal;
    }

    const isBound = state.startDeadline?.senderId === senderId;

    if (isBound && state.startDeadline.elapsed) {
        return reduction(state, [
            sendError(
                senderId,
                command.requestId,
                START_REFUSED,
                'start-refused'
            )
        ]);
    }

    const generation = state.generation + 1;
    const sessionId = `s-${String(generation)}`;

    const probe = cancelProbe(state);
    const effects: ReceiverEffect[] = [
        ...probe.effects,
        { type: 'StopOverlay' },
        clearTimer('stall'),
        clearTimer('leave'),
        { command, generation, senderId, sessionId, type: 'StartStream' }
    ];

    if (!isBound) {
        effects.push(armStartTimer(STREAM_START_TIMEOUT_MS));
    }

    return reduction(
        withState(probe.state, {
            generation,
            session: Object.freeze({
                generation,
                mode: command.mode,
                overlay: command.overlay,
                ownerId: senderId,
                sessionId,
                stage: 'starting'
            }),
            startDeadline: isBound
                ? state.startDeadline
                : Object.freeze({ elapsed: false, senderId }),
            streamFailure: null
        }),
        effects
    );
}

/**
 * Handle STREAM_ANSWER for the active session.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_ANSWER command.
 * @returns Reduction.
 */
export function reduceStreamAnswer(
    state: ReceiverState,
    senderId: string,
    command: StreamAnswerCommand
): Reduction {
    const { requestId, sdp, sessionId } = command;
    const session = requireSession(state, senderId, requestId, sessionId);

    if ('effects' in session) {
        return session;
    }

    return reduction(state, [
        {
            generation: session.generation,
            requestId,
            sdp,
            senderId,
            sessionId,
            type: 'ApplyAnswer'
        }
    ]);
}

/**
 * Handle STREAM_ICE for the active session.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_ICE command.
 * @returns Reduction.
 */
export function reduceStreamIce(
    state: ReceiverState,
    senderId: string,
    command: StreamIceCommand
): Reduction {
    const { candidate, requestId, sdpMid, sdpMLineIndex, sessionId } = command;
    const session = requireSession(state, senderId, requestId, sessionId);

    if ('effects' in session) {
        return session;
    }

    return reduction(state, [
        {
            candidate,
            generation: session.generation,
            requestId,
            sdpMid,
            sdpMLineIndex,
            senderId,
            sessionId,
            type: 'AddIceCandidate'
        }
    ]);
}

/**
 * Handle STREAM_SYNC_DELAY for the active session.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_SYNC_DELAY command.
 * @returns Reduction.
 */
export function reduceStreamSyncDelay(
    state: ReceiverState,
    senderId: string,
    command: StreamSyncDelayCommand
): Reduction {
    const { requestId, videoSyncDelayMs } = command;
    const session = requireSession(state, senderId, requestId, null);

    if ('effects' in session) {
        return session;
    }

    return reduction(state, [
        {
            requestId,
            senderId,
            sessionId: session.sessionId,
            type: 'SetSyncDelay',
            videoSyncDelayMs
        }
    ]);
}

/**
 * Return the session a generation-stamped stream event belongs to.
 * @param state - Current state.
 * @param generation - Generation the event was stamped with.
 * @returns The current session, or null when the event is stale.
 */
function currentSession(
    state: ReceiverState,
    generation: number
): StreamSessionState | null {
    return state.session?.generation === generation ? state.session : null;
}

/**
 * Replace the stage of the current session.
 * @param state - Current state.
 * @param session - Current session.
 * @param stage - Next stage.
 * @returns Frozen next state.
 */
function withStage(
    state: ReceiverState,
    session: StreamSessionState,
    stage: StreamSessionState['stage']
): ReceiverState {
    return withState(state, { session: Object.freeze({ ...session, stage }) });
}

/**
 * Handle a failed engine start: tear the session down and answer the
 * STREAM_START with an ERROR that says whether another mode could work.
 * @param state - Current state.
 * @param event - Failure details.
 * @param event.generation - Generation of the failed start.
 * @param event.message - Engine failure text.
 * @param event.requestId - Correlation id of the STREAM_START.
 * @param event.unsupported - Whether this device cannot run the requested mode.
 * @returns Reduction.
 */
export function reduceStreamStartFailed(
    state: ReceiverState,
    event: {
        readonly generation: number;
        readonly message: string;
        readonly requestId: string | null;
        readonly unsupported: boolean;
    }
): Reduction {
    const session = currentSession(state, event.generation);

    if (session === null) {
        return reduction(state);
    }

    const reason = event.unsupported ? 'unsupported' : 'start-failed';

    return failStream(state, session, reason, event.message, [
        sendError(session.ownerId, event.requestId, event.message, reason)
    ]);
}

/**
 * Handle the first rendered frame: the stream is live, its start is no longer
 * bounded and the HUD starts when the sender asked for one.
 * @param state - Current state.
 * @param generation - Generation of the rendering session.
 * @returns Reduction.
 */
export function reduceStreamRendering(
    state: ReceiverState,
    generation: number
): Reduction {
    const session = currentSession(state, generation);

    if (session?.stage !== 'starting') {
        return reduction(state);
    }

    const effects: ReceiverEffect[] = [clearTimer('start')];

    if (session.overlay !== 'off') {
        effects.push({
            generation,
            mode: session.overlay,
            type: 'StartOverlay'
        });
    }

    return reduction(
        withState(withStage(state, session, 'live'), { startDeadline: null }),
        effects
    );
}

/**
 * Handle a session health change. A stall is bounded by a timer and ends when
 * the link shows life again; a failed connection or decoder, or a
 * codec this device cannot play, ends the stream.
 * A stream that has not rendered yet is bounded by its start timer instead.
 * @param state - Current state.
 * @param generation - Generation of the reporting session.
 * @param health - New session health.
 * @returns Reduction.
 */
export function reduceStreamHealth(
    state: ReceiverState,
    generation: number,
    health: StreamHealth
): Reduction {
    const session = currentSession(state, generation);

    if (session === null) {
        return reduction(state);
    }

    if (health !== 'live' && health !== 'stalled') {
        return failStream(state, session, health);
    }

    if (health === 'stalled' && session.stage === 'live') {
        return reduction(withStage(state, session, 'stalled'), [
            {
                delayMs: STREAM_STALL_FAIL_AFTER_MS,
                event: { generation, type: 'StreamStallTimedOut' },
                timer: 'stall',
                type: 'ArmTimer'
            }
        ]);
    }

    if (health === 'live' && session.stage === 'stalled') {
        return reduction(withStage(state, session, 'live'), [
            clearTimer('stall')
        ]);
    }

    return reduction(state);
}

/**
 * Handle an elapsed start timer. The first time the owner's deadline has
 * passed: its stream, if it has one, ends, and it is refused for a while. The
 * second time that refusal is over.
 * @param state - Current state.
 * @returns Reduction.
 */
export function reduceStreamStartTimedOut(state: ReceiverState): Reduction {
    const { session, startDeadline } = state;

    if (startDeadline === null) {
        return reduction(state);
    }

    if (startDeadline.elapsed) {
        return reduction(withState(state, { startDeadline: null }));
    }

    const elapsed = withState(state, {
        startDeadline: Object.freeze({ ...startDeadline, elapsed: true })
    });
    const refuse = armStartTimer(STREAM_START_REFUSE_MS);

    return session === null
        ? reduction(elapsed, [refuse])
        : failStream(elapsed, session, 'start-timeout', null, [refuse]);
}

/**
 * Handle an elapsed stall bound: a stream still stalled ends.
 * @param state - Current state.
 * @param generation - Generation the timer was armed for.
 * @returns Reduction.
 */
export function reduceStreamStallTimedOut(
    state: ReceiverState,
    generation: number
): Reduction {
    const session = currentSession(state, generation);

    return session?.stage === 'stalled'
        ? failStream(state, session, 'stall-timeout')
        : reduction(state);
}
