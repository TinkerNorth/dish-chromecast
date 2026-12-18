import type {
    CastCustomMessage,
    CastRuntimePort,
    CastSystemCallbacks,
    SenderLeft
} from '../cast/types';
import type { OutgoingMessage } from '../domain/protocol';
import type { TimerPort } from '../app/receiver';
import type { ScreenRenderer } from '../ui/screen';

export interface SentMessage {
    readonly message: OutgoingMessage;
    readonly namespace: string;
    readonly senderId: string;
}

export interface FakeCastRuntime {
    readonly deliver: (message: CastCustomMessage) => void;
    readonly emitReady: (senders: number) => void;
    readonly emitSenderConnected: () => void;
    readonly emitSenderDisconnected: (event: SenderLeft) => void;
    readonly emitShutdown: () => void;
    readonly listenerCount: () => number;
    readonly port: CastRuntimePort;
    readonly sent: SentMessage[];
    readonly startedWith: string[];
    readonly stopCalls: () => number;
}

export interface FakeRenderer {
    readonly renderer: ScreenRenderer;
    readonly rows: [string, string][];
    readonly statuses: string[];
    readonly versions: string[];
}

export interface FakeTimers {
    readonly fireAll: () => void;
    readonly pending: () => number;
    readonly port: TimerPort;
}

/**
 * Create an in-memory Cast runtime that records what the receiver does.
 * @returns The fake and its port.
 */
export function createFakeCastRuntime(): FakeCastRuntime {
    const sent: SentMessage[] = [];
    const startedWith: string[] = [];
    const messageListeners = new Set<(message: CastCustomMessage) => void>();
    const systemListeners = new Set<CastSystemCallbacks>();
    let stops = 0;

    const forEachSystem = (
        call: (callbacks: CastSystemCallbacks) => void
    ): void => {
        for (const callbacks of [...systemListeners]) {
            call(callbacks);
        }
    };

    return {
        deliver: (message): void => {
            for (const listener of [...messageListeners]) {
                listener(message);
            }
        },
        emitReady: (senders): void => {
            forEachSystem((callbacks) => {
                callbacks.onReady(senders);
            });
        },
        emitSenderConnected: (): void => {
            forEachSystem((callbacks) => {
                callbacks.onSenderConnected();
            });
        },
        emitSenderDisconnected: (event): void => {
            forEachSystem((callbacks) => {
                callbacks.onSenderDisconnected(event);
            });
        },
        emitShutdown: (): void => {
            forEachSystem((callbacks) => {
                callbacks.onShutdown();
            });
        },
        listenerCount: (): number =>
            messageListeners.size + systemListeners.size,
        port: {
            addCustomMessageListener: (_namespace, listener) => {
                messageListeners.add(listener);

                return (): void => {
                    messageListeners.delete(listener);
                };
            },
            sendCustomMessage: (namespace, senderId, message): void => {
                sent.push({ message, namespace, senderId });
            },
            start: (namespace): void => {
                startedWith.push(namespace);
            },
            stopApplication: (): void => {
                stops += 1;
            },
            subscribeSystemEvents: (callbacks) => {
                systemListeners.add(callbacks);

                return (): void => {
                    systemListeners.delete(callbacks);
                };
            }
        },
        sent,
        startedWith,
        stopCalls: (): number => stops
    };
}

/**
 * Create a renderer that records what it was asked to show.
 * @returns The fake and its renderer.
 */
export function createFakeRenderer(): FakeRenderer {
    const rows: [string, string][] = [];
    const statuses: string[] = [];
    const versions: string[] = [];

    return {
        renderer: {
            addRow: (label, text): void => {
                rows.push([label, text]);
            },
            clearRows: (): void => {
                rows.length = 0;
            },
            setStatus: (text): void => {
                statuses.push(text);
            },
            setVersion: (text): void => {
                versions.push(text);
            }
        },
        rows,
        statuses,
        versions
    };
}

/**
 * Create timers that only fire when the test says so.
 * @returns The fake and its port.
 */
export function createFakeTimers(): FakeTimers {
    const timers = new Map<number, () => void>();
    let nextId = 1;

    return {
        fireAll: (): void => {
            const due = [...timers.values()];

            timers.clear();

            for (const task of due) {
                task();
            }
        },
        pending: (): number => timers.size,
        port: {
            clear: (id): void => {
                timers.delete(id);
            },
            schedule: (task): number => {
                const id = nextId;

                nextId += 1;
                timers.set(id, task);

                return id;
            }
        }
    };
}
