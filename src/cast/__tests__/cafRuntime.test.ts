import { afterEach, describe, expect, test, vi } from 'vitest';
import type { OutgoingMessage } from '../../domain/protocol';
import { createCafRuntime, readDisconnectReason } from '../cafRuntime';

type Listener = (event: unknown) => void;

/**
 * Stand-in for cast.framework.CastReceiverOptions.
 */
class FakeReceiverOptions {
    public customNamespaces?: Record<string, string>;
    public disableIdleTimeout?: boolean;
}

interface FakeCaf {
    readonly customListeners: Map<string, Set<Listener>>;
    readonly emit: (type: string, event?: object) => void;
    readonly sendCustomMessage: ReturnType<
        typeof vi.fn<
            (namespace: string, senderId: string, message: unknown) => void
        >
    >;
    readonly senders: { id: string }[];
    readonly started: FakeReceiverOptions[];
    readonly stop: ReturnType<typeof vi.fn<() => void>>;
    readonly systemListeners: Map<string, Set<Listener>>;
}

/**
 * Install an in-memory cast.framework global.
 * @returns The fake's handles.
 */
function installFakeCaf(): FakeCaf {
    const customListeners = new Map<string, Set<Listener>>();
    const systemListeners = new Map<string, Set<Listener>>();
    const senders: { id: string }[] = [];
    const started: FakeReceiverOptions[] = [];
    const sendCustomMessage =
        vi.fn<
            (namespace: string, senderId: string, message: unknown) => void
        >();
    const stop = vi.fn<() => void>();
    const listenersFor = (
        map: Map<string, Set<Listener>>,
        key: string
    ): Set<Listener> => {
        const existing = map.get(key);

        if (existing !== undefined) {
            return existing;
        }

        const created = new Set<Listener>();

        map.set(key, created);

        return created;
    };
    const context = {
        addCustomMessageListener: (
            namespace: string,
            listener: Listener
        ): void => {
            listenersFor(customListeners, namespace).add(listener);
        },
        addEventListener: (type: string, listener: Listener): void => {
            listenersFor(systemListeners, type).add(listener);
        },
        getSenders: (): { id: string }[] => senders,
        removeCustomMessageListener: (
            namespace: string,
            listener: Listener
        ): void => {
            listenersFor(customListeners, namespace).delete(listener);
        },
        removeEventListener: (type: string, listener: Listener): void => {
            listenersFor(systemListeners, type).delete(listener);
        },
        sendCustomMessage,
        start: (options: FakeReceiverOptions): void => {
            started.push(options);
        },
        stop
    };

    vi.stubGlobal('cast', {
        framework: {
            CastReceiverContext: { getInstance: () => context },
            CastReceiverOptions: FakeReceiverOptions,
            system: {
                EventType: {
                    READY: 'ready',
                    SENDER_CONNECTED: 'senderconnected',
                    SENDER_DISCONNECTED: 'senderdisconnected',
                    SHUTDOWN: 'shutdown'
                },
                MessageType: { JSON: 'JSON' }
            }
        }
    });

    return {
        customListeners,
        emit: (type, event = {}): void => {
            for (const listener of [...listenersFor(systemListeners, type)]) {
                listener(event);
            }
        },
        sendCustomMessage,
        senders,
        started,
        stop,
        systemListeners
    };
}

const STATUS: OutgoingMessage = {
    phase: 'ready',
    requestId: null,
    type: 'STATUS',
    version: '0.1.0'
};

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('readDisconnectReason', () => {
    test('reads the reason CAF put on the event', () => {
        expect(readDisconnectReason({ reason: 'requested_by_sender' })).toBe(
            'requested_by_sender'
        );
    });

    test('says unknown when there is none', () => {
        expect(readDisconnectReason({})).toBe('unknown');
    });
});

describe('createCafRuntime', () => {
    test('starts with the namespace as JSON and the idle timeout off', () => {
        const caf = installFakeCaf();

        createCafRuntime().start('urn:x-cast:test');

        expect(caf.started).toHaveLength(1);
        expect(caf.started[0]?.customNamespaces).toEqual({
            'urn:x-cast:test': 'JSON'
        });
        expect(caf.started[0]?.disableIdleTimeout).toBe(true);
    });

    test('delivers custom messages until the listener is removed', () => {
        const caf = installFakeCaf();
        const received: unknown[] = [];
        const remove = createCafRuntime().addCustomMessageListener(
            'urn:x-cast:test',
            (message) => {
                received.push(message);
            }
        );
        const listeners = caf.customListeners.get('urn:x-cast:test');

        for (const listener of listeners ?? []) {
            listener({ data: { type: 'PING' }, senderId: 's1' });
        }

        remove();

        expect(received).toEqual([{ data: { type: 'PING' }, senderId: 's1' }]);
        expect(listeners?.size).toBe(0);
    });

    test('sends replies to one sender and ignores a sender that left', () => {
        const caf = installFakeCaf();
        const runtime = createCafRuntime();

        runtime.sendCustomMessage('urn:x-cast:test', 's1', STATUS);
        caf.sendCustomMessage.mockImplementationOnce(() => {
            throw new Error('sender not connected');
        });

        expect(() => {
            runtime.sendCustomMessage('urn:x-cast:test', 's2', STATUS);
        }).not.toThrow();
        expect(caf.sendCustomMessage.mock.calls).toEqual([
            ['urn:x-cast:test', 's1', STATUS],
            ['urn:x-cast:test', 's2', STATUS]
        ]);
    });

    test('stops the application', () => {
        const caf = installFakeCaf();

        createCafRuntime().stopApplication();

        expect(caf.stop).toHaveBeenCalledTimes(1);
    });

    test('forwards system events with sender counts until unsubscribed', () => {
        const caf = installFakeCaf();
        const seen: unknown[] = [];
        const unsubscribe = createCafRuntime().subscribeSystemEvents({
            onReady: (senders) => {
                seen.push(['ready', senders]);
            },
            onSenderConnected: () => {
                seen.push(['connected']);
            },
            onSenderDisconnected: (event) => {
                seen.push(['disconnected', event]);
            },
            onShutdown: () => {
                seen.push(['shutdown']);
            }
        });

        caf.senders.push({ id: 's1' });
        caf.emit('ready');
        caf.emit('senderconnected');
        caf.senders.length = 0;
        caf.emit('senderdisconnected', { reason: 'requested_by_sender' });
        caf.emit('shutdown');
        unsubscribe();
        caf.emit('ready');

        expect(seen).toEqual([
            ['ready', 1],
            ['connected'],
            [
                'disconnected',
                { reason: 'requested_by_sender', remainingSenders: 0 }
            ],
            ['shutdown']
        ]);
        expect(
            [...caf.systemListeners.values()].every((set) => set.size === 0)
        ).toBe(true);
    });
});
