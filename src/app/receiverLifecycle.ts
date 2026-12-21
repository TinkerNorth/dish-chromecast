import type { CastSystemCallbacks, SenderLeft } from '../cast/types';
import {
    decideAtReady,
    decideWhenSenderLeaves,
    SENDER_GRACE_MS,
    type PresenceAction
} from '../domain/senderPresence';
import { showPhase, type ReceiverContext } from './receiverContext';
import { stopStream } from './receiverStream';

/**
 * Cancel a pending sender-grace close.
 * @param ctx - Receiver context.
 */
export function cancelLeave(ctx: ReceiverContext): void {
    if (ctx.leaveTimer !== null) {
        ctx.timers.clear(ctx.leaveTimer);
        ctx.leaveTimer = null;
    }
}

/**
 * Run registered cleanups newest first, isolating failures so one throwing
 * cleanup never leaves later listeners attached.
 * @param cleanups - Registered cleanups; emptied in place.
 */
function runCleanups(cleanups: (() => void)[]): void {
    const pending = cleanups.splice(0).reverse();

    for (const cleanup of pending) {
        try {
            cleanup();
        } catch {
            continue;
        }
    }
}

/**
 * Stop the receiver once: drop the cached report, cancel the grace timer,
 * tear down any stream, cancel the in-flight probe and remove listeners.
 * @param ctx - Receiver context.
 */
export function shutdown(ctx: ReceiverContext): void {
    if (ctx.stopped) {
        return;
    }

    ctx.stopped = true;
    ctx.cachedReport = null;
    cancelLeave(ctx);
    stopStream(ctx, false);
    ctx.probeCancel?.cancel();
    ctx.probeCancel = null;
    ctx.probing = null;
    runCleanups(ctx.cleanups);
}

/**
 * Shut down and ask CAF to close the application, at most once.
 * @param ctx - Receiver context.
 */
export function stopApplication(ctx: ReceiverContext): void {
    if (ctx.stopped) {
        return;
    }

    shutdown(ctx);
    ctx.castRuntime.stopApplication();
}

/**
 * Apply a sender presence decision, replacing any pending grace close.
 * @param ctx - Receiver context.
 * @param action - Presence decision.
 */
function applyPresence(ctx: ReceiverContext, action: PresenceAction): void {
    cancelLeave(ctx);

    if (action === 'close-now') {
        stopApplication(ctx);
    } else if (action === 'close-after-grace') {
        ctx.leaveTimer = ctx.timers.schedule(() => {
            stopApplication(ctx);
        }, SENDER_GRACE_MS);
    }
}

/**
 * Handle CAF READY: mark ready, show Ready when idle and apply presence.
 * @param ctx - Receiver context.
 * @param senders - Senders connected at READY.
 */
function handleReady(ctx: ReceiverContext, senders: number): void {
    if (ctx.stopped) {
        return;
    }

    ctx.ready = true;

    if (ctx.probing === null && ctx.activeSessionId === null) {
        showPhase(ctx, 'ready', 'Ready');
    }

    applyPresence(ctx, decideAtReady(senders));
}

/**
 * Handle a sender leaving: stop the stream when its owner left or no sender
 * remains, then apply the presence decision.
 * @param ctx - Receiver context.
 * @param event - Sender departure details.
 */
function handleSenderDisconnected(
    ctx: ReceiverContext,
    event: SenderLeft
): void {
    if (ctx.stopped) {
        return;
    }

    if (
        ctx.boundSenderId !== null &&
        (event.senderId === ctx.boundSenderId || event.remainingSenders === 0)
    ) {
        stopStream(ctx, true);
    }

    applyPresence(
        ctx,
        decideWhenSenderLeaves(event.remainingSenders, event.reason)
    );
}

/**
 * Build the CAF system event callbacks for a receiver.
 * @param ctx - Receiver context.
 * @returns System callbacks that ignore events after shutdown.
 */
export function createSystemCallbacks(
    ctx: ReceiverContext
): CastSystemCallbacks {
    return {
        onReady: (senders: number): void => {
            handleReady(ctx, senders);
        },
        onSenderConnected: (): void => {
            if (!ctx.stopped) {
                cancelLeave(ctx);
            }
        },
        onSenderDisconnected: (event: SenderLeft): void => {
            handleSenderDisconnected(ctx, event);
        },
        onShutdown: (): void => {
            shutdown(ctx);
        }
    };
}
