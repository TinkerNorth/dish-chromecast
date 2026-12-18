export const SENDER_GRACE_MS = 30_000;

export type PresenceAction = 'close-after-grace' | 'close-now' | 'stay';

/**
 * Decide what the receiver does once it is ready.
 * @param senders - Senders connected when the receiver became ready.
 * @returns Stay while a sender is connected; otherwise close unless one connects within the grace period.
 */
export function decideAtReady(senders: number): PresenceAction {
    return senders > 0 ? 'stay' : 'close-after-grace';
}

/**
 * Decide what the receiver does when a sender disconnects. A sender that
 * closed on purpose ends the session at once; one that vanished gets the
 * grace period to come back.
 * @param remainingSenders - Senders still connected.
 * @param reason - CAF disconnect reason.
 * @returns The action to take.
 */
export function decideWhenSenderLeaves(
    remainingSenders: number,
    reason: string
): PresenceAction {
    if (remainingSenders > 0) {
        return 'stay';
    }

    return reason === 'requested_by_sender' ? 'close-now' : 'close-after-grace';
}
