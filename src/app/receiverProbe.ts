import type { OutgoingMessage } from '../domain/protocol';
import { describeError, type CapabilityReport } from '../domain/report';
import { createProbeCancelController } from '../probe/cancel';
import type { ProbeCancelController } from '../probe/runProbe';
import { summarizeOutcome } from '../probe/summary';
import {
    isStopped,
    reply,
    replyError,
    restoreIdlePhase,
    showPhase,
    type ReceiverContext
} from './receiverContext';

export const MAX_PROBE_WAITERS = 16;

/**
 * Restore the phase after a probe run settles: streaming when a session is
 * active, otherwise idle. Does nothing once the receiver stopped.
 * @param ctx - Receiver context.
 */
function finishProbePhase(ctx: ReceiverContext): void {
    if (isStopped(ctx)) {
        return;
    }

    if (ctx.activeSessionId !== null) {
        showPhase(ctx, 'streaming', 'Streaming');
    } else {
        restoreIdlePhase(ctx);
    }
}

/**
 * Run the injected probe one microtask after it was requested, render
 * progress rows while live and cache the report only when every section
 * succeeded.
 * @param ctx - Receiver context.
 * @param controller - Cancellation controller for this run.
 * @returns The capability report.
 */
async function runProbeSession(
    ctx: ReceiverContext,
    controller: ProbeCancelController
): Promise<CapabilityReport> {
    await Promise.resolve();

    if (isStopped(ctx)) {
        throw new Error('receiver stopped');
    }

    try {
        showPhase(ctx, 'probing', 'Probing this device');
        ctx.renderer.clearRows();

        const report = await ctx.runProbe((name, outcome) => {
            if (!isStopped(ctx)) {
                ctx.renderer.addRow(name, summarizeOutcome(outcome));
            }
        }, controller.signal);

        if (
            !isStopped(ctx) &&
            Object.values(report.sections).every((outcome) => outcome.ok)
        ) {
            ctx.cachedReport = report;
        }

        return report;
    } finally {
        ctx.probing = null;
        ctx.probeCancel = null;
        finishProbePhase(ctx);
    }
}

/**
 * Start a new cancellable probe run and record its controller.
 * @param ctx - Receiver context.
 * @returns The probe run.
 */
async function startProbe(ctx: ReceiverContext): Promise<CapabilityReport> {
    const controller = createProbeCancelController();

    ctx.probeCancel = controller;

    return runProbeSession(ctx, controller);
}

/**
 * Answer a PROBE request: serve the cached healthy report, refuse beyond
 * MAX_PROBE_WAITERS pending waiters, otherwise share the in-flight run (or
 * start one) and reply unless the receiver stopped meanwhile.
 * @param ctx - Receiver context.
 * @param senderId - Requesting sender id.
 * @param requestId - Correlation id of the PROBE request.
 * @returns A promise that settles once the request is answered.
 */
export async function answerProbe(
    ctx: ReceiverContext,
    senderId: string,
    requestId: string | null
): Promise<void> {
    if (ctx.cachedReport !== null) {
        reply(ctx, senderId, {
            report: ctx.cachedReport,
            requestId,
            type: 'CAPABILITIES'
        });

        return;
    }

    if (ctx.probeWaiters >= MAX_PROBE_WAITERS) {
        replyError(ctx, senderId, requestId, 'too many pending probe requests');

        return;
    }

    ctx.probeWaiters += 1;

    const run = ctx.probing ?? startProbe(ctx);

    ctx.probing = run;

    let message: OutgoingMessage;

    try {
        const report = await run;

        message = { report, requestId, type: 'CAPABILITIES' };
    } catch (error) {
        message = { message: describeError(error), requestId, type: 'ERROR' };
    } finally {
        ctx.probeWaiters -= 1;
    }

    if (isStopped(ctx)) {
        return;
    }

    reply(ctx, senderId, message);
}
