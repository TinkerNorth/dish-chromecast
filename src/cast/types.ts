import type { OutgoingMessage } from '../domain/protocol';

export interface CastCustomMessage {
    readonly data: unknown;
    readonly senderId: string;
}

export interface SenderLeft {
    readonly reason: string;
    readonly remainingSenders: number;
}

export interface CastSystemCallbacks {
    readonly onReady: (senders: number) => void;
    readonly onSenderConnected: () => void;
    readonly onSenderDisconnected: (event: SenderLeft) => void;
    readonly onShutdown: () => void;
}

export interface CastRuntimePort {
    readonly addCustomMessageListener: (
        namespace: string,
        listener: (message: CastCustomMessage) => void
    ) => () => void;
    readonly sendCustomMessage: (
        namespace: string,
        senderId: string,
        message: OutgoingMessage
    ) => void;
    readonly start: (namespace: string) => void;
    readonly stopApplication: () => void;
    readonly subscribeSystemEvents: (
        callbacks: CastSystemCallbacks
    ) => () => void;
}
