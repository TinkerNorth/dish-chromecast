export const STREAM_STALL_AFTER_MS = 5_000;

export type LivenessVerdict = 'resumed' | 'stalled' | 'unchanged';

export interface LivenessMonitor {
    readonly observe: (
        frames: number,
        pongs: number,
        nowMs: number
    ) => LivenessVerdict;
}

/**
 * Create a transport liveness monitor for one stream session. It is fed two
 * cumulative counters the session already keeps (decoded video frames and
 * answered clock pings) from the session's existing ping tick, so the frame
 * path does no extra work.
 *
 * A sender showing a static screen sends no video at all, so frames alone
 * never prove a stall: the link is stalled only when neither counter moved for
 * stallAfterMs, and only after the sender has answered at least one ping.
 * A counter that is not a number reads as activity, which never stalls.
 *
 * A sender may promise a steady stream of frames instead. Then frames are the
 * only evidence: a pong does not excuse a missing one, and none is needed
 * before a stall counts.
 * @param framesPromised - Whether the sender promised frames even for a still picture.
 * @param stallAfterMs - Silence that counts as a stall.
 * @returns Frozen LivenessMonitor.
 */
export function createLivenessMonitor(
    framesPromised = false,
    stallAfterMs = STREAM_STALL_AFTER_MS
): LivenessMonitor {
    let changedAtMs = 0;
    let lastFrames = -1;
    let lastPongs = -1;
    let stalled = false;

    return Object.freeze({
        observe: (
            frames: number,
            pongs: number,
            nowMs: number
        ): LivenessVerdict => {
            if (
                frames !== lastFrames ||
                (!framesPromised && pongs !== lastPongs)
            ) {
                const wasStalled = stalled;

                changedAtMs = nowMs;
                lastFrames = frames;
                lastPongs = pongs;
                stalled = false;

                return wasStalled ? 'resumed' : 'unchanged';
            }

            const silentMs = nowMs - changedAtMs;
            const provesSilence = framesPromised || pongs > 0;

            if (!stalled && provesSilence && silentMs >= stallAfterMs) {
                stalled = true;

                return 'stalled';
            }

            return 'unchanged';
        }
    });
}
