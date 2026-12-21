import type { CastCustomMessage } from '../cast/types';
import {
    DISH_NAMESPACE,
    parseCommand,
    type IncomingCommand
} from '../domain/protocol';
import {
    createReceiverContext,
    reply,
    replyError,
    reportedPhase,
    showPhase,
    type ReceiverContext,
    type ReceiverDependencies
} from './receiverContext';
import {
    createSystemCallbacks,
    shutdown,
    stopApplication
} from './receiverLifecycle';
import { answerProbe } from './receiverProbe';
import { handleStreamStart } from './receiverStream';
import {
    handleStreamAnswer,
    handleStreamIce,
    handleStreamStats,
    handleStreamStop,
    handleStreamSyncDelay
} from './receiverStreamCommands';

export type { ProbeRunner } from '../probe/runProbe';
export type { ReceiverDependencies, TimerPort } from './receiverContext';
export { MAX_PROBE_WAITERS } from './receiverProbe';

export interface Receiver {
    readonly shutdown: () => void;
    readonly start: () => void;
}

/**
 * Route one parsed Dish Cast command to its handler.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param command - Parsed command.
 */
function dispatchCommand(
    ctx: ReceiverContext,
    senderId: string,
    command: IncomingCommand
): void {
    switch (command.type) {
        case 'PING':
            reply(ctx, senderId, {
                phase: reportedPhase(ctx),
                requestId: command.requestId,
                type: 'STATUS',
                version: ctx.version
            });
            break;
        case 'PROBE':
            void answerProbe(ctx, senderId, command.requestId);
            break;
        case 'STOP':
            stopApplication(ctx);
            break;
        case 'STREAM_START':
            void handleStreamStart(ctx, senderId, command);
            break;
        case 'STREAM_ANSWER':
            void handleStreamAnswer(ctx, senderId, command);
            break;
        case 'STREAM_ICE':
            void handleStreamIce(ctx, senderId, command);
            break;
        case 'STREAM_STATS':
            void handleStreamStats(ctx, senderId, command.requestId);
            break;
        case 'STREAM_STOP':
            handleStreamStop(ctx, senderId, command.requestId);
            break;
        case 'STREAM_SYNC_DELAY':
            handleStreamSyncDelay(ctx, senderId, command);
            break;
    }
}

/**
 * Handle one custom message: ignore it after shutdown, reply ERROR when it
 * does not parse, otherwise dispatch it.
 * @param ctx - Receiver context.
 * @param message - Custom message from a sender.
 */
function handleMessage(ctx: ReceiverContext, message: CastCustomMessage): void {
    if (ctx.stopped) {
        return;
    }

    const parsed = parseCommand(message.data);

    if (!parsed.ok) {
        replyError(ctx, message.senderId, parsed.requestId, parsed.error);

        return;
    }

    dispatchCommand(ctx, message.senderId, parsed.command);
}

/**
 * Start the receiver once: show the version, subscribe to CAF system events
 * and the Dish Cast namespace, then start CAF. Any failure rolls back the
 * subscriptions before rethrowing.
 * @param ctx - Receiver context.
 */
function startReceiver(ctx: ReceiverContext): void {
    if (ctx.started || ctx.stopped) {
        return;
    }

    ctx.started = true;
    ctx.renderer.setVersion(`Dish Cast receiver ${ctx.version}`);
    showPhase(ctx, 'starting', 'Starting');

    try {
        ctx.cleanups.push(
            ctx.castRuntime.subscribeSystemEvents(createSystemCallbacks(ctx))
        );
        ctx.cleanups.push(
            ctx.castRuntime.addCustomMessageListener(
                DISH_NAMESPACE,
                (message) => {
                    handleMessage(ctx, message);
                }
            )
        );
        ctx.castRuntime.start(DISH_NAMESPACE);
    } catch (error) {
        shutdown(ctx);
        throw error;
    }
}

/**
 * Create the Cast receiver: it answers the Dish Cast namespace, shares one
 * cancellable probe run across overlapping requests, caches healthy completed
 * reports for the session, bounds pending probe waiters, coordinates
 * single-owner WebRTC/WebCodecs streaming sessions and closes once its senders
 * are gone.
 * @param deps - Cast runtime, screen, probe runner, stream engine, timers and version.
 * @returns Frozen Receiver.
 */
export function createReceiver(deps: ReceiverDependencies): Receiver {
    const ctx = createReceiverContext(deps);

    return Object.freeze({
        shutdown: (): void => {
            shutdown(ctx);
        },
        start: (): void => {
            startReceiver(ctx);
        }
    });
}
