import type {
    StreamAnswerCommand,
    StreamFailure,
    StreamFailureReason,
    StreamHealth,
    StreamIceCommand,
    StreamNoticeCommand,
    StreamOverlayCommand,
    StreamOverlayMode,
    StreamStartCommand,
    StreamSyncDelayCommand
} from './protocol';
import { cancelProbe, sendError } from './receiverProbeReducer';
import {
    armLeaveTimer,
    armTimer,
    clearTimer,
    NO_LAUNCH_APP,
    reduction,
    STREAM_NOTICE_MS,
    STREAM_STALL_FAIL_AFTER_MS,
    STREAM_START_TIMEOUT_MS,
    withState,
    type ReceiverEffect,
    type ReceiverState,
    type Reduction,
    type StreamSessionState
} from './receiverState';

const INACTIVE_SESSION = 'inactive session';
const NOT_OWNER = 'not owner';

const STOP_STREAM_EFFECTS: readonly ReceiverEffect[] = [
    { type: 'StopOverlay' },
    clearTimer('notice'),
    clearTimer('stall'),
    clearTimer('start'),
    { type: 'StopStream' }
];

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
 * engine is stopped and its timers and HUD are cleared.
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
            ...NO_LAUNCH_APP,
            generation: state.generation + 1,
            notice: null,
            pcName: streamFailure === null ? null : state.pcName,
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
 * Handle STREAM_START: refuse a second sender; otherwise open a new
 * generation-scoped session owned by the sender, cancel a probe and forget a
 * pending close. A start that takes the place of one still waiting for its
 * picture does not move the bound, so the TV never waits longer than that.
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

    const generation = state.generation + 1;
    const sessionId = `s-${String(generation)}`;

    const probe = cancelProbe(state);
    const effects: ReceiverEffect[] = [
        ...probe.effects,
        { type: 'StopOverlay' },
        clearTimer('notice'),
        clearTimer('stall'),
        clearTimer('leave'),
        { command, generation, senderId, sessionId, type: 'StartStream' }
    ];

    if (state.session?.stage !== 'starting') {
        effects.push(
            armTimer('start', STREAM_START_TIMEOUT_MS, {
                type: 'StreamStartTimedOut'
            })
        );
    }

    const launchApp =
        command.app ??
        (state.launchAppSenderId === senderId ? state.launchApp : null);

    return reduction(
        withState(probe.state, {
            generation,
            launchApp,
            launchAppSenderId: launchApp === null ? null : senderId,
            notice: null,
            pcName: launchApp?.badge ?? null,
            session: Object.freeze({
                captureStrategy: command.captureStrategy,
                generation,
                hdr10: command.hdr10,
                mode: command.mode,
                overlay: command.overlay,
                ownerId: senderId,
                sessionId,
                stage: 'starting',
                viewerCount: command.viewerCount ?? 1
            }),
            streamFailure: null
        }),
        effects
    );
}

/**
 * Run a session-scoped transition after verifying ownership and session id.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param requestId - Correlation id of the command.
 * @param sessionId - Session the command targets, or null for any active one.
 * @param run - Transition invoked with the active session.
 * @returns Refusal or transition reduction.
 */
function withSession(
    state: ReceiverState,
    senderId: string,
    requestId: string | null,
    sessionId: string | null,
    run: (session: StreamSessionState) => Reduction
): Reduction {
    const session = requireSession(state, senderId, requestId, sessionId);

    return 'effects' in session ? session : run(session);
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
    return withSession(
        state,
        senderId,
        command.requestId,
        command.sessionId,
        (session) =>
            reduction(state, [
                {
                    ...command,
                    generation: session.generation,
                    senderId,
                    type: 'ApplyAnswer'
                }
            ])
    );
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
    return withSession(
        state,
        senderId,
        command.requestId,
        command.sessionId,
        (session) =>
            reduction(state, [
                {
                    ...command,
                    generation: session.generation,
                    senderId,
                    type: 'AddIceCandidate'
                }
            ])
    );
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
    return withSession(state, senderId, command.requestId, null, (session) =>
        reduction(state, [
            {
                ...command,
                senderId,
                sessionId: session.sessionId,
                type: 'SetSyncDelay'
            }
        ])
    );
}

/**
 * Build a StartOverlay effect for a session with an active overlay mode.
 * @param session - Active stream session.
 * @param mode - Active HUD mode.
 * @returns StartOverlay effect.
 */
function startOverlayEffect(
    session: StreamSessionState,
    mode: Exclude<StreamOverlayMode, 'off'>
): ReceiverEffect {
    return {
        captureStrategy: session.captureStrategy,
        generation: session.generation,
        hdr10: session.hdr10,
        mode,
        type: 'StartOverlay'
    };
}

/**
 * Build a Send effect carrying STREAM_ACK for an accepted session command.
 * @param senderId - Requesting sender id.
 * @param requestId - Correlation id of the command.
 * @param sessionId - Active session id.
 * @returns Send effect.
 */
function sendStreamAck(
    senderId: string,
    requestId: string | null,
    sessionId: string
): ReceiverEffect {
    return {
        message: { requestId, sessionId, type: 'STREAM_ACK' },
        senderId,
        type: 'Send'
    };
}

/**
 * Handle STREAM_OVERLAY for the active session: update the session's overlay
 * mode live without interrupting the stream, starting or stopping the HUD when
 * the stream has already rendered, and answer with STREAM_ACK.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_OVERLAY command.
 * @returns Reduction.
 */
export function reduceStreamOverlay(
    state: ReceiverState,
    senderId: string,
    command: StreamOverlayCommand
): Reduction {
    const { overlay, requestId } = command;

    return withSession(state, senderId, requestId, null, (session) => {
        const ack = sendStreamAck(senderId, requestId, session.sessionId);

        if (session.overlay === overlay) {
            return reduction(state, [ack]);
        }

        const nextState = withState(state, {
            session: Object.freeze({ ...session, overlay })
        });

        if (session.stage === 'starting') {
            return reduction(nextState, [ack]);
        }

        const hudEffect: ReceiverEffect =
            overlay === 'off'
                ? { type: 'StopOverlay' }
                : startOverlayEffect(session, overlay);

        return reduction(nextState, [hudEffect, ack]);
    });
}

/**
 * Handle STREAM_NOTICE for the active session: show a transient cold-path
 * notification pill while live, arm its 3.5 s expiry timer and answer with
 * STREAM_ACK. Ignored without arming any timer while not live.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_NOTICE command.
 * @returns Reduction.
 */
export function reduceStreamNotice(
    state: ReceiverState,
    senderId: string,
    command: StreamNoticeCommand
): Reduction {
    const { kind, label, requestId, viewerCount } = command;

    return withSession(state, senderId, requestId, null, (session) => {
        const ack = sendStreamAck(senderId, requestId, session.sessionId);
        const nextSession =
            viewerCount !== undefined && viewerCount !== session.viewerCount
                ? Object.freeze({ ...session, viewerCount })
                : session;
        const baseState =
            nextSession === session
                ? state
                : withState(state, { session: nextSession });

        if (session.stage !== 'live') {
            return reduction(baseState, [ack]);
        }

        return reduction(
            withState(baseState, {
                notice: Object.freeze({ kind, label })
            }),
            [
                armTimer('notice', STREAM_NOTICE_MS, {
                    type: 'StreamNoticeExpired'
                }),
                ack
            ]
        );
    });
}

/**
 * Clear an active transient stream notice once its display timer elapses.
 * @param state - Current state.
 * @returns Reduction.
 */
export function reduceStreamNoticeExpired(state: ReceiverState): Reduction {
    return state.notice === null
        ? reduction(state)
        : reduction(withState(state, { notice: null }));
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
        effects.push(startOverlayEffect(session, session.overlay));
    }

    return reduction(withStage(state, session, 'live'), effects);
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
        return reduction(
            withState(state, {
                notice: null,
                session: Object.freeze({ ...session, stage: 'stalled' })
            }),
            [
                clearTimer('notice'),
                armTimer('stall', STREAM_STALL_FAIL_AFTER_MS, {
                    generation,
                    type: 'StreamStallTimedOut'
                })
            ]
        );
    }

    if (health === 'live' && session.stage === 'stalled') {
        return reduction(withStage(state, session, 'live'), [
            clearTimer('stall')
        ]);
    }

    return reduction(state);
}

/**
 * Handle an elapsed start bound: a stream that still shows no picture ends.
 * @param state - Current state.
 * @returns Reduction.
 */
export function reduceStreamStartTimedOut(state: ReceiverState): Reduction {
    const { session } = state;

    return session?.stage === 'starting'
        ? failStream(state, session, 'start-timeout')
        : reduction(state);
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
