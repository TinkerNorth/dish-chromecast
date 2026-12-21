import type {
    StreamAnswerCommand,
    StreamIceCommand,
    StreamSyncDelayCommand
} from '../domain/protocol';
import { describeError } from '../domain/report';
import {
    isCurrentGeneration,
    isStopped,
    reply,
    replyError,
    type ReceiverContext
} from './receiverContext';
import { refuseNonOwner, stopStream } from './receiverStream';

const INACTIVE_SESSION = 'unknown or inactive stream session';

/**
 * Refuse a session-scoped command from a non-owner or for a session other
 * than the active one.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param requestId - Correlation id of the command.
 * @param sessionId - Session the command targets.
 * @returns True when the command was refused.
 */
function refuseSessionCommand(
    ctx: ReceiverContext,
    senderId: string,
    requestId: string | null,
    sessionId: string
): boolean {
    if (refuseNonOwner(ctx, senderId, requestId)) {
        return true;
    }

    if (ctx.activeSessionId !== sessionId) {
        replyError(ctx, senderId, requestId, INACTIVE_SESSION);

        return true;
    }

    return false;
}

/**
 * Handle STREAM_ANSWER: apply the sender's SDP answer to the active session
 * and acknowledge it, dropping results of a superseded generation.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_ANSWER command.
 * @returns A promise that settles once the answer is handled.
 */
export async function handleStreamAnswer(
    ctx: ReceiverContext,
    senderId: string,
    command: StreamAnswerCommand
): Promise<void> {
    if (
        refuseSessionCommand(
            ctx,
            senderId,
            command.requestId,
            command.sessionId
        )
    ) {
        return;
    }

    const generation = ctx.streamGeneration;

    try {
        await ctx.streamEngine.applyAnswer(command.sessionId, command.sdp);

        if (!isCurrentGeneration(ctx, generation)) {
            return;
        }

        reply(ctx, senderId, {
            requestId: command.requestId,
            sessionId: command.sessionId,
            type: 'STREAM_ACK'
        });
    } catch (error) {
        if (!isCurrentGeneration(ctx, generation)) {
            return;
        }

        replyError(ctx, senderId, command.requestId, describeError(error));
    }
}

/**
 * Handle STREAM_ICE: add the sender's ICE candidate to the active session and
 * acknowledge it when the sender asked for a reply.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_ICE command.
 * @returns A promise that settles once the candidate is handled.
 */
export async function handleStreamIce(
    ctx: ReceiverContext,
    senderId: string,
    command: StreamIceCommand
): Promise<void> {
    if (
        refuseSessionCommand(
            ctx,
            senderId,
            command.requestId,
            command.sessionId
        )
    ) {
        return;
    }

    const generation = ctx.streamGeneration;

    try {
        await ctx.streamEngine.addIceCandidate(command.sessionId, {
            candidate: command.candidate,
            sdpMid: command.sdpMid,
            sdpMLineIndex: command.sdpMLineIndex
        });

        if (
            !isCurrentGeneration(ctx, generation) ||
            command.requestId === null
        ) {
            return;
        }

        reply(ctx, senderId, {
            requestId: command.requestId,
            sessionId: command.sessionId,
            type: 'STREAM_ACK'
        });
    } catch (error) {
        if (!isCurrentGeneration(ctx, generation)) {
            return;
        }

        replyError(ctx, senderId, command.requestId, describeError(error));
    }
}

/**
 * Handle STREAM_STATS: reply with the engine's current metrics snapshot.
 * Stats are not owner-restricted.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param requestId - Correlation id of the request.
 * @returns A promise that settles once the request is answered.
 */
export async function handleStreamStats(
    ctx: ReceiverContext,
    senderId: string,
    requestId: string | null
): Promise<void> {
    try {
        const snapshot = await ctx.streamEngine.getMetrics();

        if (isStopped(ctx)) {
            return;
        }

        reply(ctx, senderId, {
            metrics: snapshot.metrics,
            mode: snapshot.mode,
            requestId,
            sessionId: snapshot.sessionId,
            state: snapshot.state,
            type: 'STREAM_METRICS'
        });
    } catch (error) {
        if (isStopped(ctx)) {
            return;
        }

        replyError(ctx, senderId, requestId, describeError(error));
    }
}

/**
 * Handle STREAM_SYNC_DELAY: retune the active session's video sync delay.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_SYNC_DELAY command.
 */
export function handleStreamSyncDelay(
    ctx: ReceiverContext,
    senderId: string,
    command: StreamSyncDelayCommand
): void {
    if (refuseNonOwner(ctx, senderId, command.requestId)) {
        return;
    }

    const sessionId = ctx.activeSessionId;

    if (sessionId === null) {
        replyError(ctx, senderId, command.requestId, INACTIVE_SESSION);

        return;
    }

    try {
        ctx.streamEngine.setSyncDelay(command.videoSyncDelayMs);
        reply(ctx, senderId, {
            requestId: command.requestId,
            sessionId,
            type: 'STREAM_ACK'
        });
    } catch (error) {
        replyError(ctx, senderId, command.requestId, describeError(error));
    }
}

/**
 * Handle STREAM_STOP: tear down the stream, restore the idle screen and reply
 * with the idle STATUS.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param requestId - Correlation id of the request.
 */
export function handleStreamStop(
    ctx: ReceiverContext,
    senderId: string,
    requestId: string | null
): void {
    if (refuseNonOwner(ctx, senderId, requestId)) {
        return;
    }

    stopStream(ctx, true);
    reply(ctx, senderId, {
        phase: ctx.ready ? 'ready' : 'starting',
        requestId,
        type: 'STATUS',
        version: ctx.version
    });
}
