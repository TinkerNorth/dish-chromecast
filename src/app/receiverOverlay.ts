import {
    buildOverlayViewModel,
    computeOverlayPhase,
    OVERLAY_REFRESH_MS
} from '../domain/overlay';
import type { StreamOverlayMode } from '../domain/protocol';
import type { StreamMetricsSnapshot } from '../stream/types';
import { isCurrentGeneration, type ReceiverContext } from './receiverContext';

/**
 * Cancel any pending HUD refresh and hide the overlay.
 * @param ctx - Receiver context.
 */
export function stopOverlay(ctx: ReceiverContext): void {
    if (ctx.overlayTimer !== null) {
        ctx.timers.clear(ctx.overlayTimer);
        ctx.overlayTimer = null;
    }

    ctx.overlay.hide();
}

/**
 * Schedule the next HUD refresh for a stream generation.
 * @param ctx - Receiver context.
 * @param generation - Stream generation the HUD belongs to.
 * @param mode - Overlay mode requested by STREAM_START.
 * @param startedAtMs - Time the stream started rendering.
 */
function scheduleOverlayRefresh(
    ctx: ReceiverContext,
    generation: number,
    mode: StreamOverlayMode,
    startedAtMs: number
): void {
    ctx.overlayTimer = ctx.timers.schedule(() => {
        ctx.overlayTimer = null;
        void refreshOverlay(ctx, generation, mode, startedAtMs);
    }, OVERLAY_REFRESH_MS);
}

/**
 * Milliseconds the stream has been rendering, clamped at zero.
 * @param ctx - Receiver context.
 * @param startedAtMs - Time the stream started rendering.
 * @returns Non-negative elapsed time.
 */
function elapsedSince(ctx: ReceiverContext, startedAtMs: number): number {
    return Math.max(0, ctx.now() - startedAtMs);
}

/**
 * Render one HUD frame from fresh stream metrics and keep refreshing while
 * the overlay stays visible. A metrics failure skips the frame but keeps the
 * refresh loop alive while the overlay should still show.
 * @param ctx - Receiver context.
 * @param generation - Stream generation the HUD belongs to.
 * @param mode - Overlay mode requested by STREAM_START.
 * @param startedAtMs - Time the stream started rendering.
 * @returns A promise that settles once the frame is handled.
 */
async function refreshOverlay(
    ctx: ReceiverContext,
    generation: number,
    mode: StreamOverlayMode,
    startedAtMs: number
): Promise<void> {
    let snapshot: StreamMetricsSnapshot;

    try {
        snapshot = await ctx.streamEngine.getMetrics();
    } catch {
        if (
            isCurrentGeneration(ctx, generation) &&
            computeOverlayPhase(mode, elapsedSince(ctx, startedAtMs)) !==
                'hidden'
        ) {
            scheduleOverlayRefresh(ctx, generation, mode, startedAtMs);
        }

        return;
    }

    if (!isCurrentGeneration(ctx, generation)) {
        return;
    }

    const model = buildOverlayViewModel(
        mode,
        snapshot,
        elapsedSince(ctx, startedAtMs)
    );

    ctx.overlay.render(model);

    if (model.phase !== 'hidden') {
        scheduleOverlayRefresh(ctx, generation, mode, startedAtMs);
    }
}

/**
 * Restart the HUD refresh loop from now for a stream that began rendering.
 * @param ctx - Receiver context.
 * @param generation - Stream generation the HUD belongs to.
 * @param mode - Overlay mode requested by STREAM_START (not 'off').
 */
export function startOverlay(
    ctx: ReceiverContext,
    generation: number,
    mode: StreamOverlayMode
): void {
    stopOverlay(ctx);
    void refreshOverlay(ctx, generation, mode, ctx.now());
}
