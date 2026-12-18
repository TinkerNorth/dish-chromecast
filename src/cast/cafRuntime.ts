import type { OutgoingMessage } from '../domain/protocol';
import type {
    CastCustomMessage,
    CastRuntimePort,
    CastSystemCallbacks
} from './types';

/**
 * Read why a sender disconnected. CAF hands every system listener the base
 * event type, so the reason is read from the event at run time.
 * @param event - The SENDER_DISCONNECTED event.
 * @returns The CAF disconnect reason, or 'unknown' when the event has none.
 */
export function readDisconnectReason(event: object): string {
    const reason: unknown = Reflect.get(event, 'reason');

    return typeof reason === 'string' ? reason : 'unknown';
}

/**
 * Create the live Google Cast CAF v3 runtime adapter.
 * @returns Frozen CastRuntimePort backed by cast.framework.CastReceiverContext.
 */
export function createCafRuntime(): CastRuntimePort {
    const context = cast.framework.CastReceiverContext.getInstance();

    return Object.freeze({
        addCustomMessageListener: (
            namespace: string,
            listener: (message: CastCustomMessage) => void
        ): (() => void) => {
            const handler = (event: framework.system.Message): void => {
                listener({ data: event.data, senderId: event.senderId });
            };

            context.addCustomMessageListener(namespace, handler);

            return (): void => {
                context.removeCustomMessageListener(namespace, handler);
            };
        },
        sendCustomMessage: (
            namespace: string,
            senderId: string,
            message: OutgoingMessage
        ): void => {
            try {
                context.sendCustomMessage(namespace, senderId, message);
            } catch {
                // CAF throws when the sender left before the reply; there is no one to tell.
            }
        },
        start: (namespace: string): void => {
            const options = new cast.framework.CastReceiverOptions();

            options.customNamespaces = {
                [namespace]: cast.framework.system.MessageType.JSON
            };
            options.disableIdleTimeout = true;
            context.start(options);
        },
        stopApplication: (): void => {
            context.stop();
        },
        subscribeSystemEvents: (
            callbacks: CastSystemCallbacks
        ): (() => void) => {
            const { EventType } = cast.framework.system;
            const onReady = (): void => {
                callbacks.onReady(context.getSenders().length);
            };
            const onSenderConnected = (): void => {
                callbacks.onSenderConnected();
            };
            const onSenderDisconnected = (
                event: framework.system.Event
            ): void => {
                callbacks.onSenderDisconnected({
                    reason: readDisconnectReason(event),
                    remainingSenders: context.getSenders().length
                });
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
