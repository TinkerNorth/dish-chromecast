import type { CastRuntimePort } from '../cast/types';
import {
    DISH_NAMESPACE,
    type OutgoingMessage,
    type ReceiverPhase
} from '../domain/protocol';
import { deepFreeze, type CapabilityReport } from '../domain/report';
import type { ProbeCancelController, ProbeRunner } from '../probe/runProbe';
import type { StreamEnginePort } from '../stream/types';
import type { OverlayRenderer } from '../ui/overlay';
import type { ScreenRenderer } from '../ui/screen';

export interface TimerPort {
    readonly clear: (id: number) => void;
    readonly schedule: (callback: () => void, ms: number) => number;
}

export interface ReceiverDependencies {
    readonly castRuntime: CastRuntimePort;
    readonly now: () => number;
    readonly overlay: OverlayRenderer;
    readonly renderer: ScreenRenderer;
    readonly runProbe: ProbeRunner;
    readonly streamEngine: StreamEnginePort;
    readonly timers: TimerPort;
    readonly version: string;
}

/**
 * The receiver's only mutable state. Every handler module reads and updates
 * this one record, so ownership of each field is explicit instead of hidden
 * in closure variables.
 */
export interface ReceiverState {
    activeSessionId: string | null;
    boundSenderId: string | null;
    cachedReport: CapabilityReport | null;
    readonly cleanups: (() => void)[];
    leaveTimer: number | null;
    overlayTimer: number | null;
    phase: ReceiverPhase;
    probeCancel: ProbeCancelController | null;
    probeWaiters: number;
    probing: Promise<CapabilityReport> | null;
    ready: boolean;
    started: boolean;
    stopped: boolean;
    streamGeneration: number;
}

/**
 * The receiver's injected dependencies together with its state; the single
 * argument every receiver handler takes.
 */
export type ReceiverContext = ReceiverDependencies & ReceiverState;

/**
 * Create the initial receiver context: starting, not ready, idle and live.
 * @param deps - Injected receiver dependencies.
 * @returns A fresh mutable ReceiverContext.
 */
export function createReceiverContext(
    deps: ReceiverDependencies
): ReceiverContext {
    return {
        ...deps,
        activeSessionId: null,
        boundSenderId: null,
        cachedReport: null,
        cleanups: [],
        leaveTimer: null,
        overlayTimer: null,
        phase: 'starting',
        probeCancel: null,
        probeWaiters: 0,
        probing: null,
        ready: false,
        started: false,
        stopped: false,
        streamGeneration: 0
    };
}

/**
 * Report whether the receiver has shut down. A call (rather than a direct
 * property read) keeps the check fresh across awaits for the type checker.
 * @param ctx - Receiver context.
 * @returns True once shutdown has run.
 */
export function isStopped(ctx: ReceiverContext): boolean {
    return ctx.stopped;
}

/**
 * Report whether an async stream callback still belongs to the live receiver
 * and the current stream generation.
 * @param ctx - Receiver context.
 * @param generation - Stream generation captured when the work started.
 * @returns True when the receiver is live and the generation is current.
 */
export function isCurrentGeneration(
    ctx: ReceiverContext,
    generation: number
): boolean {
    return !ctx.stopped && ctx.streamGeneration === generation;
}

/**
 * Record the receiver phase and show its status text.
 * @param ctx - Receiver context.
 * @param next - New receiver phase.
 * @param statusText - Status line to render.
 */
export function showPhase(
    ctx: ReceiverContext,
    next: ReceiverPhase,
    statusText: string
): void {
    ctx.phase = next;
    ctx.renderer.setStatus(statusText);
}

/**
 * Return to the idle phase: ready once CAF reported READY, else starting.
 * @param ctx - Receiver context.
 */
export function restoreIdlePhase(ctx: ReceiverContext): void {
    if (ctx.ready) {
        showPhase(ctx, 'ready', 'Ready');
    } else {
        showPhase(ctx, 'starting', 'Starting');
    }
}

/**
 * Compute the phase reported to senders: an in-flight probe wins, then an
 * active stream session, then the recorded phase.
 * @param state - Receiver state.
 * @returns Phase for STATUS replies.
 */
export function reportedPhase(state: ReceiverState): ReceiverPhase {
    if (state.probing !== null) {
        return 'probing';
    }

    if (state.activeSessionId !== null) {
        return 'streaming';
    }

    return state.phase;
}

/**
 * Send a deeply frozen message to one sender on the Dish Cast namespace. A
 * throwing runtime must never abort the handler mid-transition, and a failed
 * reply has no other recipient to report to, so the failure is returned as
 * false instead of propagating.
 * @param ctx - Receiver context.
 * @param senderId - Recipient sender id.
 * @param message - Outgoing message.
 * @returns True when the runtime accepted the message, else false.
 */
export function reply(
    ctx: ReceiverContext,
    senderId: string,
    message: OutgoingMessage
): boolean {
    try {
        ctx.castRuntime.sendCustomMessage(
            DISH_NAMESPACE,
            senderId,
            deepFreeze(message)
        );

        return true;
    } catch {
        return false;
    }
}

/**
 * Reply with an ERROR message.
 * @param ctx - Receiver context.
 * @param senderId - Recipient sender id.
 * @param requestId - Correlation id of the refused or failed request.
 * @param message - Error text for the sender.
 */
export function replyError(
    ctx: ReceiverContext,
    senderId: string,
    requestId: string | null,
    message: string
): void {
    reply(ctx, senderId, { message, requestId, type: 'ERROR' });
}
