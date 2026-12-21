import type { OutgoingMessage } from '../domain/protocol';
import type { DisconnectKind } from '../domain/senderPresence';
import type {
    CafContextLike,
    CafEventType,
    CafGlobal,
    CafMessageLike,
    CafSenderLike,
    CastCustomMessage,
    CastRuntimePort,
    CastSystemCallbacks
} from './types';

/**
 * Map a CAF SENDER_DISCONNECTED event to a domain disconnect kind. CAF hands
 * every system listener the base event type, so the reason is read at run time.
 * @param event - The SENDER_DISCONNECTED event.
 * @param requestedReason - CAF's DisconnectReason.REQUESTED_BY_SENDER value.
 * @returns 'requested' when the sender asked to disconnect, else 'other'.
 */
export function readDisconnectKind(
    event: object,
    requestedReason: string
): DisconnectKind {
    const reason: unknown = Reflect.get(event, 'reason');

    return reason === requestedReason ? 'requested' : 'other';
}

/**
 * Read the departing sender id from a CAF SENDER_DISCONNECTED event.
 * @param event - The SENDER_DISCONNECTED event.
 * @returns Non-empty sender id, or null when absent.
 */
function readDepartedSenderId(event: object): string | null {
    const departedId: unknown = Reflect.get(event, 'senderId');

    return typeof departedId === 'string' && departedId.length > 0
        ? departedId
        : null;
}

/**
 * Count senders still connected after a disconnect event, excluding the
 * departed sender's id in case CAF fires SENDER_DISCONNECTED before removing
 * that sender from getSenders().
 * @param senders - Connected senders reported by CAF.
 * @param departedId - Departing sender id, or null when absent.
 * @returns Remaining connected sender count.
 */
function countRemainingSenders(
    senders: readonly CafSenderLike[],
    departedId: string | null
): number {
    if (departedId === null) {
        return senders.length;
    }

    return senders.filter((sender) => sender.id !== departedId).length;
}

/**
 * Wrap a namespace listener so messages without a sender id are dropped and
 * the rest reach the listener as frozen CastCustomMessage values.
 * @param listener - Receiver message listener.
 * @returns CAF custom message handler.
 */
function createMessageHandler(
    listener: (message: CastCustomMessage) => void
): (event: CafMessageLike) => void {
    return (event: CafMessageLike): void => {
        if (typeof event.senderId !== 'string' || event.senderId.length === 0) {
            return;
        }

        listener(Object.freeze({ data: event.data, senderId: event.senderId }));
    };
}

/**
 * Subscribe receiver callbacks to the CAF READY, SENDER_CONNECTED,
 * SENDER_DISCONNECTED and SHUTDOWN system events.
 * @param caf - Injected Google Cast CAF global namespace.
 * @param context - CAF receiver context.
 * @param callbacks - Receiver system callbacks.
 * @returns Unsubscribe function removing all four listeners.
 */
function subscribeCafSystemEvents(
    caf: CafGlobal,
    context: CafContextLike,
    callbacks: CastSystemCallbacks
): () => void {
    const { DisconnectReason, EventType } = caf.framework.system;
    const listeners: readonly (readonly [
        CafEventType,
        (event: object) => void
    ])[] = [
        [
            EventType.READY,
            (): void => {
                callbacks.onReady(context.getSenders().length);
            }
        ],
        [
            EventType.SENDER_CONNECTED,
            (): void => {
                callbacks.onSenderConnected();
            }
        ],
        [
            EventType.SENDER_DISCONNECTED,
            (event: object): void => {
                const departedId = readDepartedSenderId(event);

                callbacks.onSenderDisconnected(
                    Object.freeze({
                        reason: readDisconnectKind(
                            event,
                            DisconnectReason.REQUESTED_BY_SENDER
                        ),
                        remainingSenders: countRemainingSenders(
                            context.getSenders(),
                            departedId
                        ),
                        senderId: departedId
                    })
                );
            }
        ],
        [
            EventType.SHUTDOWN,
            (): void => {
                callbacks.onShutdown();
            }
        ]
    ];

    for (const [type, listener] of listeners) {
        context.addEventListener(type, listener);
    }

    return (): void => {
        for (const [type, listener] of listeners) {
            context.removeEventListener(type, listener);
        }
    };
}

/**
 * Create the live Google Cast CAF v3 runtime adapter. Empty sender ids are
 * rejected before calling CAF so replies never broadcast to every sender (a
 * broadcast is its own explicit call), send failures caused by a sender
 * leaving before a reply are swallowed because no recipient remains, and
 * removeCustomMessageListener failures (CAF throws if the system is not ready
 * or the namespace is inactive) are swallowed during cleanup.
 * @param caf - Injected Google Cast CAF global namespace.
 * @returns Frozen CastRuntimePort backed by CastReceiverContext.
 */
export function createCafRuntime(caf: CafGlobal): CastRuntimePort {
    const context = caf.framework.CastReceiverContext.getInstance();

    return Object.freeze({
        addCustomMessageListener: (
            namespace: string,
            listener: (message: CastCustomMessage) => void
        ): (() => void) => {
            const handler = createMessageHandler(listener);

            context.addCustomMessageListener(namespace, handler);

            return (): void => {
                try {
                    context.removeCustomMessageListener(namespace, handler);
                } catch {
                    // CAF throws when the system is not ready or the
                    // namespace is already inactive; nothing is left to remove.
                }
            };
        },
        broadcastCustomMessage: (
            namespace: string,
            message: OutgoingMessage
        ): void => {
            try {
                context.sendCustomMessage(namespace, undefined, message);
            } catch {
                // CAF throws with no sender connected or while shutting
                // down; a status nobody can receive is not an error.
            }
        },
        sendCustomMessage: (
            namespace: string,
            senderId: string,
            message: OutgoingMessage
        ): void => {
            if (senderId.length === 0) {
                return;
            }

            try {
                context.sendCustomMessage(namespace, senderId, message);
            } catch {
                // CAF throws when the sender left before the reply; no
                // recipient remains to receive or report the failure.
            }
        },
        setApplicationState: (text: string): void => {
            try {
                context.setApplicationState(text);
            } catch {
                // CAF throws while shutting down; the sender card then keeps
                // the text it already shows.
            }
        },
        start: (namespace: string): void => {
            const options = new caf.framework.CastReceiverOptions();

            options.customNamespaces = {
                [namespace]: caf.framework.system.MessageType.JSON
            };
            options.disableIdleTimeout = true;
            options.skipPlayersLoad = true;
            context.start(options);
        },
        stopApplication: (): void => {
            context.stop();
        },
        subscribeSystemEvents: (callbacks: CastSystemCallbacks): (() => void) =>
            subscribeCafSystemEvents(caf, context, callbacks)
    });
}
