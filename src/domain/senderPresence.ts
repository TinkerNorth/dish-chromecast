export const SENDER_GRACE_MS = 30_000;

export type DisconnectKind = 'other' | 'requested';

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
 * @param reason - Whether the sender explicitly asked to disconnect or disconnected for any other reason.
 * @returns The action to take.
 */
export function decideWhenSenderLeaves(
    remainingSenders: number,
    reason: DisconnectKind
): PresenceAction {
    if (remainingSenders > 0) {
        return 'stay';
    }

    return reason === 'requested' ? 'close-now' : 'close-after-grace';
}
