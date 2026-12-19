import type { OutgoingMessage } from '../domain/protocol';
import type { DisconnectKind } from '../domain/senderPresence';
import type {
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
 * Create the live Google Cast CAF v3 runtime adapter. Empty sender ids are
 * rejected before calling CAF so replies never broadcast to every sender, send
 * failures caused by a sender leaving before a reply are swallowed because no
 * recipient remains, and removeCustomMessageListener failures (CAF throws if
 * the system is not ready or the namespace is inactive) are swallowed during
 * cleanup.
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
            const handler = (event: CafMessageLike): void => {
                if (
                    typeof event.senderId !== 'string' ||
                    event.senderId.length === 0
                ) {
                    return;
                }

                listener(
                    Object.freeze({
                        data: event.data,
                        senderId: event.senderId
                    })
                );
            };

            context.addCustomMessageListener(namespace, handler);

            return (): void => {
                try {
                    context.removeCustomMessageListener(namespace, handler);
                } catch {
                    return;
                }
            };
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
                return;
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
        subscribeSystemEvents: (
            callbacks: CastSystemCallbacks
        ): (() => void) => {
            const { DisconnectReason, EventType } = caf.framework.system;
            const onReady = (): void => {
                callbacks.onReady(context.getSenders().length);
            };
            const onSenderConnected = (): void => {
                callbacks.onSenderConnected();
            };
            const onSenderDisconnected = (event: object): void => {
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
            };
            const onShutdown = (): void => {
                callbacks.onShutdown();
            };

            context.addEventListener(EventType.READY, onReady);
            context.addEventListener(
                EventType.SENDER_CONNECTED,
                onSenderConnected
            );
            context.addEventListener(
                EventType.SENDER_DISCONNECTED,
                onSenderDisconnected
            );
            context.addEventListener(EventType.SHUTDOWN, onShutdown);

            return (): void => {
                context.removeEventListener(EventType.READY, onReady);
                context.removeEventListener(
                    EventType.SENDER_CONNECTED,
                    onSenderConnected
                );
                context.removeEventListener(
                    EventType.SENDER_DISCONNECTED,
                    onSenderDisconnected
                );
                context.removeEventListener(EventType.SHUTDOWN, onShutdown);
            };
        }
    });
}
