import type { IncomingCommand } from './protocol';
import {
    reduceProbeCommand,
    reduceProbeFailed,
    reduceProbeSucceeded,
    sendError
} from './receiverProbeReducer';
import {
    armLeaveTimer,
    clearTimer,
    isWorkEvent,
    reduction,
    withState,
    type ReceiverEffect,
    type ReceiverEvent,
    type ReceiverState,
    type ReceiverWorkEvent,
    type Reduction
} from './receiverState';
import {
    endStream,
    failStream,
    reduceStreamAnswer,
    reduceStreamHealth,
    reduceStreamIce,
    reduceStreamRendering,
    reduceStreamStart,
    reduceStreamStartFailed,
    reduceStreamStop,
    reduceStreamSyncDelay,
    reduceStreamTimedOut,
    refuseNonOwner
} from './receiverStreamReducer';
import {
    decideAtReady,
    decideWhenSenderLeaves,
    type PresenceAction
} from './senderPresence';

/**
 * Stop the receiver: drop the cached report, clear the grace close, tear down
 * any stream, cancel a probe in flight and release the Cast listeners.
 * @param state - Current state.
 * @param closeApplication - Whether to also ask Cast to close the application.
 * @returns Reduction into the stopped state.
 */
function shutDown(state: ReceiverState, closeApplication: boolean): Reduction {
    const stopped = endStream(
        withState(state, {
            cachedReport: null,
            lifecycle: 'stopped',
            probe: 'idle',
            probeWaiters: Object.freeze([])
        }),
        null
    );
    const effects: ReceiverEffect[] = [clearTimer('leave'), ...stopped.effects];

    if (state.probe !== 'idle') {
        effects.push({ type: 'CancelProbe' });
    }

    effects.push({ type: 'ReleaseListeners' });

    if (closeApplication) {
        effects.push({ type: 'StopApplication' });
    }

    return reduction(stopped.state, effects);
}

/**
 * Apply a sender presence decision on top of a reduction: close at once,
 * close after the grace period, or stay and forget any pending close.
 * @param current - Reduction so far.
 * @param action - Presence decision.
 * @returns Reduction with the presence decision applied.
 */
function withPresence(current: Reduction, action: PresenceAction): Reduction {
    if (action === 'close-now') {
        const stopped = shutDown(current.state, true);

        return reduction(stopped.state, [
            ...current.effects,
            ...stopped.effects
        ]);
    }

    return reduction(current.state, [
        ...current.effects,
        action === 'stay' ? clearTimer('leave') : armLeaveTimer()
    ]);
}

/**
 * Handle STOP: close at once, or, when the owner says it failed, end its
 * stream with that reason and close once the TV has shown it for the grace
 * period.
 * @param state - Current state.
 * @param reason - Why the sender stops, or null.
 * @returns Reduction.
 */
function reduceStop(state: ReceiverState, reason: 'failed' | null): Reduction {
    return reason === null || state.session === null
        ? shutDown(state, true)
        : failStream(
              withState(state, { closing: true }),
              state.session,
              'sender-failed',
              null,
              [armLeaveTimer()]
          );
}

/**
 * Handle a sender leaving: the stream ends when its owner left or no sender
 * remains, then the presence decision is applied. An owner that disconnected
 * on purpose ends it cleanly; one that vanished leaves the reason on the TV.
 * A receiver that is closing already closes when it said it would.
 * @param state - Current state.
 * @param event - Sender departure details.
 * @returns Reduction.
 */
function reduceSenderDisconnected(
    state: ReceiverState,
    event: Extract<ReceiverEvent, { readonly type: 'SenderDisconnected' }>
): Reduction {
    const { closing, session } = state;

    if (closing) {
        return reduction(state);
    }

    const action = decideWhenSenderLeaves(event.remainingSenders, event.reason);

    if (
        session === null ||
        (event.senderId !== session.ownerId && event.remainingSenders > 0)
    ) {
        return withPresence(reduction(state), action);
    }

    return withPresence(
        event.reason === 'requested'
            ? endStream(state, null)
            : failStream(state, session, 'connection-failed'),
        action
    );
}

/**
 * Route one parsed Dish Cast command.
 * @param state - Current state.
 * @param senderId - Requesting sender id.
 * @param command - Parsed command.
 * @returns Reduction.
 */
function reduceCommand(
    state: ReceiverState,
    senderId: string,
    command: IncomingCommand
): Reduction {
    switch (command.type) {
        case 'PING':
            return reduction(state, [
                { requestId: command.requestId, senderId, type: 'ReplyStatus' }
            ]);
        case 'PROBE':
            return (
                refuseNonOwner(state, senderId, command.requestId) ??
                reduceProbeCommand(state, senderId, command.requestId)
            );
        case 'STOP':
            return (
                refuseNonOwner(state, senderId, command.requestId) ??
                reduceStop(state, command.reason)
            );
        case 'STREAM_ANSWER':
            return reduceStreamAnswer(state, senderId, command);
        case 'STREAM_ICE':
            return reduceStreamIce(state, senderId, command);
        case 'STREAM_START':
            return reduceStreamStart(state, senderId, command);
        case 'STREAM_STATS':
            return (
                refuseNonOwner(state, senderId, command.requestId) ??
                reduction(state, [
                    {
                        requestId: command.requestId,
                        senderId,
                        type: 'ReplyMetrics'
                    }
                ])
            );
        case 'STREAM_STOP':
            return reduceStreamStop(state, senderId, command.requestId);
        case 'STREAM_SYNC_DELAY':
            return reduceStreamSyncDelay(state, senderId, command);
    }
}

/**
 * Reduce one event for a receiver that has not stopped. Events about the
 * receiver itself, its senders and their commands are handled here; probe and
 * stream events are passed on.
 * @param state - Current state (not stopped).
 * @param event - What happened.
 * @returns Reduction.
 */
function reduceLiveEvent(
    state: ReceiverState,
    event: ReceiverEvent
): Reduction {
    if (isWorkEvent(event)) {
        return reduceWorkEvent(state, event);
    }

    switch (event.type) {
        case 'CastReady':
            return withPresence(
                reduction(withState(state, { lifecycle: 'ready' })),
                decideAtReady(event.senders)
            );
        case 'CommandReceived':
            return reduceCommand(state, event.senderId, event.command);
        case 'CommandRejected':
            return reduction(state, [
                sendError(
                    event.senderId,
                    event.requestId,
                    event.error,
                    'invalid-command'
                )
            ]);
        case 'LeaveGraceElapsed':
            return shutDown(state, true);
        case 'SenderConnected':
            return reduction(
                state.closing ? withState(state, { closing: false }) : state,
                [clearTimer('leave')]
            );
        case 'SenderDisconnected':
            return reduceSenderDisconnected(state, event);
        case 'ShutdownRequested':
            return shutDown(state, false);
        case 'Started':
            return reduction(
                state.lifecycle === 'created'
                    ? withState(state, { lifecycle: 'starting' })
                    : state
            );
    }
}

/**
 * Reduce an event raised by a probe run or a stream session.
 * @param state - Current state (not stopped).
 * @param event - Probe or stream event.
 * @returns Reduction.
 */
function reduceWorkEvent(
    state: ReceiverState,
    event: ReceiverWorkEvent
): Reduction {
    switch (event.type) {
        case 'ProbeFailed':
            return reduceProbeFailed(state, event.message);
        case 'ProbeSucceeded':
            return reduceProbeSucceeded(state, event.report);
        case 'StreamHealthChanged':
            return reduceStreamHealth(state, event.generation, event.health);
        case 'StreamRendering':
            return reduceStreamRendering(state, event.generation);
        case 'StreamStallTimedOut':
            return reduceStreamTimedOut(
                state,
                event.generation,
                'stalled',
                'stall-timeout'
            );
        case 'StreamStartFailed':
            return reduceStreamStartFailed(state, event);
        case 'StreamStartTimedOut':
            return reduceStreamTimedOut(
                state,
                state.generation,
                'starting',
                'start-timeout'
            );
    }
}

/**
 * The receiver life cycle as a pure, total state machine: every event is
 * defined in every state, nothing here performs IO or reads a clock, and what
 * should happen comes back as an ordered list of effects for the coordinator
 * (src/app/receiver.ts) to run. A stopped receiver ignores every event.
 * @param state - Current immutable state.
 * @param event - What happened.
 * @returns The next state and the effects to run, in order.
 */
export function reduceReceiver(
    state: ReceiverState,
    event: ReceiverEvent
): Reduction {
    if (state.lifecycle === 'stopped') {
        return reduction(state);
    }

    return reduceLiveEvent(state, event);
}
