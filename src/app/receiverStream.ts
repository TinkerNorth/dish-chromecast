import type { StreamStartCommand } from '../domain/protocol';
import { describeError } from '../domain/report';
import type { StreamStartRequest } from '../stream/types';
import {
    isCurrentGeneration,
    isStopped,
    reply,
    replyError,
    restoreIdlePhase,
    showPhase,
    type ReceiverContext
} from './receiverContext';
import { startOverlay, stopOverlay } from './receiverOverlay';

/**
 * Tear down the current stream: invalidate in-flight callbacks, release
 * sender ownership, hide the HUD and stop the engine (a throwing engine never
 * blocks UI restoration). Optionally show the idle screen again.
 * @param ctx - Receiver context.
 * @param restoreUi - Whether to unhide the screen and restore the idle phase.
 */
export function stopStream(ctx: ReceiverContext, restoreUi: boolean): void {
    ctx.streamGeneration += 1;
    ctx.activeSessionId = null;
    ctx.boundSenderId = null;
    stopOverlay(ctx);

    try {
        ctx.streamEngine.stop();
    } catch {
        // Ensure UI restoration and lifecycle teardown still proceed.
    }

    if (restoreUi && !isStopped(ctx)) {
        ctx.renderer.setHidden(false);

        if (ctx.probing === null) {
            restoreIdlePhase(ctx);
        }
    }
}

/**
 * Refuse a stream command from a sender other than the bound owner.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param requestId - Correlation id of the command.
 * @returns True when the command was refused.
 */
export function refuseNonOwner(
    ctx: ReceiverContext,
    senderId: string,
    requestId: string | null
): boolean {
    const owner = ctx.boundSenderId;

    if (owner !== null && owner !== senderId) {
        replyError(
            ctx,
            senderId,
            requestId,
            'stream is owned by another sender'
        );

        return true;
    }

    return false;
}

/**
 * Hide the idle screen and start the HUD once the stream renders, unless the
 * generation is stale or the overlay is off.
 * @param ctx - Receiver context.
 * @param command - STREAM_START command.
 * @param generation - Stream generation of this start.
 */
function onStreamRendering(
    ctx: ReceiverContext,
    command: StreamStartCommand,
    generation: number
): void {
    if (!isCurrentGeneration(ctx, generation)) {
        return;
    }

    ctx.renderer.setHidden(true);

    if (command.overlay !== 'off') {
        startOverlay(ctx, generation, command.overlay);
    }
}

/**
 * Build the engine start request for a STREAM_START, wiring generation-guarded
 * ICE, keyframe and rendering callbacks back to the owning sender.
 * @param ctx - Receiver context.
 * @param senderId - Owning sender id.
 * @param command - STREAM_START command.
 * @param generation - Stream generation of this start.
 * @returns Engine start request.
 */
function buildStartRequest(
    ctx: ReceiverContext,
    senderId: string,
    command: StreamStartCommand,
    generation: number
): StreamStartRequest {
    return {
        audio: command.audio,
        audioRender: command.audioRender,
        dcAudio: command.dcAudio,
        hintMs: command.hintMs,
        mode: command.mode,
        onIceCandidate: (ice): void => {
            if (isCurrentGeneration(ctx, generation)) {
                reply(ctx, senderId, ice);
            }
        },
        onKeyframeRequest: (keyframe): void => {
            if (isCurrentGeneration(ctx, generation)) {
                reply(ctx, senderId, keyframe);
            }
        },
        onRendering: (): void => {
            onStreamRendering(ctx, command, generation);
        },
        present: command.present,
        render: command.render,
        sessionId: `s-${String(generation)}`,
        unorderedVideo: command.unorderedVideo,
        videoSyncDelayMs: command.videoSyncDelayMs
    };
}

/**
 * Handle STREAM_START: bind the sender, open a new generation-scoped session,
 * reply with the engine offer, or tear down and reply ERROR on failure.
 * Results of a superseded or stopped generation are dropped.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param command - STREAM_START command.
 * @returns A promise that settles once the start is answered.
 */
export async function handleStreamStart(
    ctx: ReceiverContext,
    senderId: string,
    command: StreamStartCommand
): Promise<void> {
    if (refuseNonOwner(ctx, senderId, command.requestId)) {
        return;
    }

    ctx.streamGeneration += 1;

    const generation = ctx.streamGeneration;
    const request = buildStartRequest(ctx, senderId, command, generation);

    ctx.boundSenderId = senderId;
    ctx.activeSessionId = request.sessionId;
    stopOverlay(ctx);
    ctx.renderer.setHidden(false);
    showPhase(ctx, 'streaming', 'Starting stream');

    try {
        const offer = await ctx.streamEngine.start(request);

        if (!isCurrentGeneration(ctx, generation)) {
            return;
        }

        reply(ctx, senderId, {
            requestId: command.requestId,
            sdp: offer.sdp,
            sessionId: offer.sessionId,
            type: 'STREAM_OFFER'
        });
    } catch (error) {
        if (!isCurrentGeneration(ctx, generation)) {
            return;
        }

        stopStream(ctx, true);
        replyError(ctx, senderId, command.requestId, describeError(error));
    }
}
