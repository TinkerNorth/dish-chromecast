import { describe, expect, test, vi } from 'vitest';
import type { OutgoingMessage } from '../../domain/protocol';
import {
    createCafRuntime,
    readCaf4kSupport,
    readCafDisplayHints,
    readCafHdr10Support,
    readCafHdrFormats,
    readCafMaxRefreshRateHz,
    readDisconnectKind
} from '../cafRuntime';
import type {
    CafEventType,
    CafGlobal,
    CafMessageLike,
    CafReceiverOptionsLike,
    CafSenderLike
} from '../types';

/**
 * Stand-in for cast.framework.CastReceiverOptions.
 */
class FakeReceiverOptions implements CafReceiverOptionsLike {
    public customNamespaces?: Record<string, string> | undefined;
    public disableIdleTimeout?: boolean | undefined;
    public skipPlayersLoad?: boolean | undefined;
}

interface FakeCaf {
    readonly caf: CafGlobal;
    readonly customListeners: Map<string, Set<(event: CafMessageLike) => void>>;
    readonly emitCustom: (namespace: string, event: CafMessageLike) => void;
    readonly emitSystem: (type: CafEventType, event?: object) => void;
    readonly removeCustomMessageListener: ReturnType<
        typeof vi.fn<
            (
                namespace: string,
                listener: (event: CafMessageLike) => void
            ) => void
        >
    >;
    readonly sendCustomMessage: ReturnType<
        typeof vi.fn<
            (
                namespace: string,
                senderId: string | undefined,
                message: unknown
            ) => void
        >
    >;
    readonly senders: CafSenderLike[];
    readonly setApplicationState: ReturnType<
        typeof vi.fn<(statusText: string) => void>
    >;
    readonly started: (CafReceiverOptionsLike | undefined)[];
    readonly stop: ReturnType<typeof vi.fn<() => void>>;
    readonly systemListeners: Map<CafEventType, Set<(event: object) => void>>;
}

/**
 * Build an injectable in-memory CAF v3 global without touching globalThis.
 * @returns The CafGlobal and test inspection handles.
 */
function createFakeCaf(): FakeCaf {
    const customListeners = new Map<
        string,
        Set<(event: CafMessageLike) => void>
    >();
    const systemListeners = new Map<
        CafEventType,
        Set<(event: object) => void>
    >();
    const senders: CafSenderLike[] = [];
    const started: (CafReceiverOptionsLike | undefined)[] = [];
    const sendCustomMessage =
        vi.fn<
            (
                namespace: string,
                senderId: string | undefined,
                message: unknown
            ) => void
        >();
    const setApplicationState = vi.fn<(statusText: string) => void>();
    const stop = vi.fn<() => void>();

    const customSet = (
        namespace: string
    ): Set<(event: CafMessageLike) => void> => {
        const existing = customListeners.get(namespace);

        if (existing !== undefined) {
            return existing;
        }

        const created = new Set<(event: CafMessageLike) => void>();

        customListeners.set(namespace, created);

        return created;
    };
    const systemSet = (type: CafEventType): Set<(event: object) => void> => {
        const existing = systemListeners.get(type);

        if (existing !== undefined) {
            return existing;
        }

        const created = new Set<(event: object) => void>();

        systemListeners.set(type, created);

        return created;
    };
    const removeCustomMessageListener = vi.fn<
        (namespace: string, listener: (event: CafMessageLike) => void) => void
    >((namespace, listener) => {
        customSet(namespace).delete(listener);
    });
    const context = {
        addCustomMessageListener: (
            namespace: string,
            listener: (event: CafMessageLike) => void
        ): void => {
            customSet(namespace).add(listener);
        },
        addEventListener: (
            type: CafEventType,
            listener: (event: object) => void
        ): void => {
            systemSet(type).add(listener);
        },
        getSenders: (): readonly CafSenderLike[] => senders,
        removeCustomMessageListener,
        removeEventListener: (
            type: CafEventType,
            listener: (event: object) => void
        ): void => {
            systemSet(type).delete(listener);
        },
        sendCustomMessage,
        setApplicationState,
        start: (options?: CafReceiverOptionsLike): void => {
            started.push(options);
        },
        stop
    };
    const caf: CafGlobal = {
        framework: {
            CastReceiverContext: { getInstance: () => context },
            CastReceiverOptions: FakeReceiverOptions,
            system: {
                DisconnectReason: {
                    REQUESTED_BY_SENDER: 'requested_by_sender'
                },
                EventType: {
                    READY: 'ready',
                    SENDER_CONNECTED: 'senderconnected',
                    SENDER_DISCONNECTED: 'senderdisconnected',
                    SHUTDOWN: 'shutdown'
                },
                MessageType: { JSON: 'json' }
            }
        }
    };

    return {
        caf,
        customListeners,
        emitCustom: (namespace, event): void => {
            for (const listener of [...customSet(namespace)]) {
                listener(event);
            }
        },
        emitSystem: (type, event = {}): void => {
            for (const listener of [...systemSet(type)]) {
                listener(event);
            }
        },
        removeCustomMessageListener,
        sendCustomMessage,
        senders,
        setApplicationState,
        started,
        stop,
        systemListeners
    };
}

const STATUS: OutgoingMessage = {
    display: { height: 1080, width: 1920 },
    phase: 'ready',
    protocol: 1,
    requestId: null,
    stream: null,
    streamFailure: null,
    type: 'STATUS',
    version: '0.1.0'
};

describe('readDisconnectKind', () => {
    test('maps REQUESTED_BY_SENDER to requested', () => {
        expect(
            readDisconnectKind(
                { reason: 'requested_by_sender' },
                'requested_by_sender'
            )
        ).toBe('requested');
    });

    test.each([{ reason: 'error' }, { reason: '' }, { reason: 42 }, {}])(
        'maps non-matching or missing reason %o to other',
        (event) => {
            expect(readDisconnectKind(event, 'requested_by_sender')).toBe(
                'other'
            );
        }
    );
});

describe('createCafRuntime', () => {
    test('returns a frozen runtime and starts CAF with expected options', () => {
        const fake = createFakeCaf();
        const runtime = createCafRuntime(fake.caf);

        expect(Object.isFrozen(runtime)).toBe(true);

        runtime.start('urn:x-cast:test');

        expect(fake.started).toHaveLength(1);
        expect(fake.started[0]).toBeInstanceOf(FakeReceiverOptions);
        expect(fake.started[0]?.customNamespaces).toEqual({
            'urn:x-cast:test': 'json'
        });
        expect(fake.started[0]?.disableIdleTimeout).toBe(true);
        expect(fake.started[0]?.skipPlayersLoad).toBe(true);
    });

    test('delivers frozen custom messages, ignores empty or missing senderId and stops after removal', () => {
        const fake = createFakeCaf();
        const received: unknown[] = [];
        const remove = createCafRuntime(fake.caf).addCustomMessageListener(
            'urn:x-cast:test',
            (message) => {
                received.push(message);
            }
        );

        fake.emitCustom('urn:x-cast:test', {
            data: { type: 'PING' },
            senderId: undefined
        });
        fake.emitCustom('urn:x-cast:test', {
            data: { type: 'PING' },
            senderId: 123
        });
        fake.emitCustom('urn:x-cast:test', {
            data: { type: 'PING' },
            senderId: ''
        });
        fake.emitCustom('urn:x-cast:test', {
            data: { type: 'PING' },
            senderId: 's1'
        });
        remove();
        fake.emitCustom('urn:x-cast:test', {
            data: { type: 'STOP' },
            senderId: 's1'
        });

        expect(received).toEqual([{ data: { type: 'PING' }, senderId: 's1' }]);
        expect(Object.isFrozen(received[0])).toBe(true);
        expect(fake.customListeners.get('urn:x-cast:test')?.size).toBe(0);
    });

    test('swallows errors thrown by removeCustomMessageListener during cleanup', () => {
        const fake = createFakeCaf();
        const remove = createCafRuntime(fake.caf).addCustomMessageListener(
            'urn:x-cast:test',
            () => undefined
        );

        fake.removeCustomMessageListener.mockImplementationOnce(() => {
            throw new Error('receiver system not ready');
        });

        expect(() => {
            remove();
        }).not.toThrow();
        expect(fake.removeCustomMessageListener).toHaveBeenCalledTimes(1);
    });

    test('sends replies to one sender, skips empty senderId and swallows send errors', () => {
        const fake = createFakeCaf();
        const runtime = createCafRuntime(fake.caf);

        runtime.sendCustomMessage('urn:x-cast:test', '', STATUS);
        runtime.sendCustomMessage('urn:x-cast:test', 's1', STATUS);
        fake.sendCustomMessage.mockImplementationOnce(() => {
            throw new Error('sender not connected');
        });

        expect(() => {
            runtime.sendCustomMessage('urn:x-cast:test', 's2', STATUS);
        }).not.toThrow();
        expect(fake.sendCustomMessage.mock.calls).toEqual([
            ['urn:x-cast:test', 's1', STATUS],
            ['urn:x-cast:test', 's2', STATUS]
        ]);
    });

    test('broadcasts to every sender with an undefined sender id and swallows broadcast errors', () => {
        const fake = createFakeCaf();
        const runtime = createCafRuntime(fake.caf);

        runtime.broadcastCustomMessage('urn:x-cast:test', STATUS);
        fake.sendCustomMessage.mockImplementationOnce(() => {
            throw new Error('system not ready');
        });

        expect(() => {
            runtime.broadcastCustomMessage('urn:x-cast:test', STATUS);
        }).not.toThrow();
        expect(fake.sendCustomMessage.mock.calls).toEqual([
            ['urn:x-cast:test', undefined, STATUS],
            ['urn:x-cast:test', undefined, STATUS]
        ]);
    });

    test('sets the application state text and swallows errors from a CAF that is shutting down', () => {
        const fake = createFakeCaf();
        const runtime = createCafRuntime(fake.caf);

        runtime.setApplicationState('Streaming');
        fake.setApplicationState.mockImplementationOnce(() => {
            throw new Error('system not ready');
        });

        expect(() => {
            runtime.setApplicationState('Ready');
        }).not.toThrow();
        expect(fake.setApplicationState.mock.calls).toEqual([
            ['Streaming'],
            ['Ready']
        ]);
    });

    test('stops the application', () => {
        const fake = createFakeCaf();

        createCafRuntime(fake.caf).stopApplication();

        expect(fake.stop).toHaveBeenCalledTimes(1);
    });

    test('forwards system events, excludes departing senderId and unsubscribes cleanly', () => {
        const fake = createFakeCaf();
        const seen: unknown[] = [];
        const disconnectedPayloads: unknown[] = [];
        const unsubscribe = createCafRuntime(fake.caf).subscribeSystemEvents({
            onReady: (senders) => {
                seen.push(['ready', senders]);
            },
            onSenderConnected: () => {
                seen.push(['connected']);
            },
            onSenderDisconnected: (event) => {
                disconnectedPayloads.push(event);
                seen.push(['disconnected', event]);
            },
            onShutdown: () => {
                seen.push(['shutdown']);
            }
        });

        fake.senders.push({ id: 's1' }, { id: 's2' });
        fake.emitSystem('ready');
        fake.emitSystem('senderconnected');
        fake.emitSystem('senderdisconnected', {
            reason: 'requested_by_sender',
            senderId: 's1'
        });
        fake.senders.splice(0, 1);
        fake.emitSystem('senderdisconnected', {
            reason: 'error',
            senderId: ''
        });
        fake.senders.length = 0;
        fake.emitSystem('senderdisconnected', {});
        fake.emitSystem('shutdown');
        unsubscribe();
        fake.emitSystem('ready');
        fake.emitSystem('senderconnected');
        fake.emitSystem('senderdisconnected', {
            reason: 'requested_by_sender',
            senderId: 's2'
        });
        fake.emitSystem('shutdown');

        expect(seen).toEqual([
            ['ready', 2],
            ['connected'],
            [
                'disconnected',
                { reason: 'requested', remainingSenders: 1, senderId: 's1' }
            ],
            [
                'disconnected',
                { reason: 'other', remainingSenders: 1, senderId: null }
            ],
            [
                'disconnected',
                { reason: 'other', remainingSenders: 0, senderId: null }
            ],
            ['shutdown']
        ]);
        expect(
            disconnectedPayloads.every((payload) => Object.isFrozen(payload))
        ).toBe(true);
        expect(
            [...fake.systemListeners.values()].every((set) => set.size === 0)
        ).toBe(true);
    });

    test('counts remaining senders accurately when departing sender is already absent from getSenders', () => {
        const fake = createFakeCaf();
        const disconnected: unknown[] = [];

        createCafRuntime(fake.caf).subscribeSystemEvents({
            onReady: () => undefined,
            onSenderConnected: () => undefined,
            onSenderDisconnected: (event) => {
                disconnected.push(event);
            },
            onShutdown: () => undefined
        });

        fake.senders.push({ id: 's2' });
        fake.emitSystem('senderdisconnected', {
            reason: 'requested_by_sender',
            senderId: 's1'
        });

        expect(disconnected).toEqual([
            { reason: 'requested', remainingSenders: 1, senderId: 's1' }
        ]);
    });
});

describe('readCaf4kSupport', () => {
    test('returns false when CAF exposes neither capability flags nor native canDisplayType', () => {
        const fake = createFakeCaf();

        expect(readCaf4kSupport(fake.caf)).toBe(false);
    });

    test('reads IS_4K_SUPPORTED via DeviceCapabilities or default is_4k_supported key from getDeviceCapabilities()', () => {
        const withEnumTrue = createFakeCaf();
        const cafWithEnumTrue: CafGlobal = {
            framework: {
                ...withEnumTrue.caf.framework,
                CastReceiverContext: {
                    getInstance: () => ({
                        ...withEnumTrue.caf.framework.CastReceiverContext.getInstance(),
                        getDeviceCapabilities: () => ({
                            custom_4k_key: true
                        })
                    })
                },
                system: {
                    ...withEnumTrue.caf.framework.system,
                    DeviceCapabilities: { IS_4K_SUPPORTED: 'custom_4k_key' }
                }
            }
        };

        expect(readCaf4kSupport(cafWithEnumTrue)).toBe(true);

        const withDefaultKeyTrue = createFakeCaf();
        const cafWithDefaultKeyTrue: CafGlobal = {
            framework: {
                ...withDefaultKeyTrue.caf.framework,
                CastReceiverContext: {
                    getInstance: () => ({
                        ...withDefaultKeyTrue.caf.framework.CastReceiverContext.getInstance(),
                        getDeviceCapabilities: () => ({
                            is_4k_supported: true
                        })
                    })
                }
            }
        };

        expect(readCaf4kSupport(cafWithDefaultKeyTrue)).toBe(true);

        const withExplicitFalse = createFakeCaf();
        const cafWithExplicitFalse: CafGlobal = {
            ...withExplicitFalse.caf,
            framework: {
                ...withExplicitFalse.caf.framework,
                CastReceiverContext: {
                    getInstance: () => ({
                        ...withExplicitFalse.caf.framework.CastReceiverContext.getInstance(),
                        canDisplayType: () => true,
                        getDeviceCapabilities: () => ({
                            is_4k_supported: false
                        })
                    })
                }
            }
        };

        Reflect.set(cafWithExplicitFalse, '__platform__', {
            canDisplayType: (): boolean => true
        });
        expect(readCaf4kSupport(cafWithExplicitFalse)).toBe(false);

        const withNonStringEnumKey = createFakeCaf();
        const cafWithNonStringEnumKey: CafGlobal = {
            framework: {
                ...withNonStringEnumKey.caf.framework,
                CastReceiverContext: {
                    getInstance: () => ({
                        ...withNonStringEnumKey.caf.framework.CastReceiverContext.getInstance(),
                        getDeviceCapabilities: () => ({
                            is_4k_supported: true
                        })
                    })
                },
                system: {
                    ...withNonStringEnumKey.caf.framework.system,
                    DeviceCapabilities: { IS_4K_SUPPORTED: 42 }
                }
            }
        };

        expect(readCaf4kSupport(cafWithNonStringEnumKey)).toBe(true);

        const withNullCaps = createFakeCaf();
        const cafWithNullCaps: CafGlobal = {
            framework: {
                ...withNullCaps.caf.framework,
                CastReceiverContext: {
                    getInstance: () => ({
                        ...withNullCaps.caf.framework.CastReceiverContext.getInstance(),
                        getDeviceCapabilities: () => null
                    })
                }
            }
        };

        expect(readCaf4kSupport(cafWithNullCaps)).toBe(false);

        const withNonBooleanCap = createFakeCaf();
        const cafWithNonBooleanCap: CafGlobal = {
            framework: {
                ...withNonBooleanCap.caf.framework,
                CastReceiverContext: {
                    getInstance: () => ({
                        ...withNonBooleanCap.caf.framework.CastReceiverContext.getInstance(),
                        getDeviceCapabilities: () => ({
                            is_4k_supported: 'yes'
                        })
                    })
                }
            }
        };

        expect(readCaf4kSupport(cafWithNonBooleanCap)).toBe(false);
    });

    test('falls back to context.canDisplayType at 3840x2160 only when cast.__platform__.canDisplayType exists', () => {
        const recorded: unknown[][] = [];
        const base = createFakeCaf();
        const makeCastCaf = (
            canDisplay: (
                mime: string,
                codec?: string,
                width?: number,
                height?: number
            ) => boolean,
            withPlatform: boolean
        ): CafGlobal => {
            const caf: CafGlobal = {
                framework: {
                    ...base.caf.framework,
                    CastReceiverContext: {
                        getInstance: () => ({
                            ...base.caf.framework.CastReceiverContext.getInstance(),
                            canDisplayType: canDisplay,
                            getDeviceCapabilities: () => ({})
                        })
                    }
                }
            };

            if (withPlatform) {
                Reflect.set(caf, '__platform__', {
                    canDisplayType: (): boolean => true
                });
            }

            return caf;
        };

        // Without __platform__.canDisplayType, CAF's non-Cast fallback returns true; must be ignored.
        expect(readCaf4kSupport(makeCastCaf(() => true, false))).toBe(false);

        // Non-object or null __platform__, or missing platform method, is ignored too.
        const nullPlatformCaf = makeCastCaf(() => true, false);

        Reflect.set(nullPlatformCaf, '__platform__', null);
        expect(readCaf4kSupport(nullPlatformCaf)).toBe(false);

        const badPlatformCaf = makeCastCaf(() => true, false);

        Reflect.set(badPlatformCaf, '__platform__', {});
        expect(readCaf4kSupport(badPlatformCaf)).toBe(false);

        // On real Cast hardware where HEVC 4K is supported (e.g. Chromecast Ultra), returns true.
        const hevc4k = makeCastCaf((mime, codec, width, height) => {
            recorded.push([mime, codec, width, height]);

            return (
                codec === 'hev1.1.6.L150.B0' &&
                width === 3840 &&
                height === 2160
            );
        }, true);

        expect(readCaf4kSupport(hevc4k)).toBe(true);
        expect(recorded).toEqual([
            ['video/mp4', 'avc1.640033', 3840, 2160],
            ['video/mp4', 'hev1.1.6.L150.B0', 3840, 2160]
        ]);

        // On 1080p Cast hardware, all 4K queries return false.
        expect(readCaf4kSupport(makeCastCaf(() => false, true))).toBe(false);

        // Missing context.canDisplayType with __platform__ present returns false.
        const noContextMethod = createFakeCaf();

        Reflect.set(noContextMethod.caf, '__platform__', {
            canDisplayType: (): boolean => true
        });
        expect(readCaf4kSupport(noContextMethod.caf)).toBe(false);

        // Throwing capability checks return false safely.
        const throwingCaf: CafGlobal = {
            framework: {
                ...base.caf.framework,
                CastReceiverContext: {
                    getInstance: () => {
                        throw new Error('caf unavailable');
                    }
                }
            }
        };

        expect(readCaf4kSupport(throwingCaf)).toBe(false);
    });
});

describe('readCafHdr10Support', () => {
    test('reads IS_HDR_SUPPORTED capability flags and falls back to native PQ HEVC Main 10 canDisplayType', () => {
        const base = createFakeCaf();

        expect(readCafHdr10Support(base.caf)).toBe(false);

        const withEnumTrue: CafGlobal = {
            framework: {
                ...base.caf.framework,
                CastReceiverContext: {
                    getInstance: () => ({
                        ...base.caf.framework.CastReceiverContext.getInstance(),
                        getDeviceCapabilities: () => ({
                            custom_hdr_key: true
                        })
                    })
                },
                system: {
                    ...base.caf.framework.system,
                    DeviceCapabilities: { IS_HDR_SUPPORTED: 'custom_hdr_key' }
                }
            }
        };

        expect(readCafHdr10Support(withEnumTrue)).toBe(true);

        const withDefaultKeyFalse: CafGlobal = {
            framework: {
                ...base.caf.framework,
                CastReceiverContext: {
                    getInstance: () => ({
                        ...base.caf.framework.CastReceiverContext.getInstance(),
                        canDisplayType: () => true,
                        getDeviceCapabilities: () => ({
                            is_hdr_supported: false
                        })
                    })
                }
            }
        };

        Reflect.set(withDefaultKeyFalse, '__platform__', {
            canDisplayType: (): boolean => true
        });
        expect(readCafHdr10Support(withDefaultKeyFalse)).toBe(false);

        const calls: unknown[][] = [];
        const nativeHdr10: CafGlobal = {
            framework: {
                ...base.caf.framework,
                CastReceiverContext: {
                    getInstance: () => ({
                        ...base.caf.framework.CastReceiverContext.getInstance(),
                        canDisplayType: (
                            mime: string,
                            codec?: string
                        ): boolean => {
                            calls.push([mime, codec]);

                            return (
                                mime === 'video/mp4; eotf=smpte2084' &&
                                codec === 'hvc1.2.4.L153.B0'
                            );
                        },
                        getDeviceCapabilities: () => ({})
                    })
                }
            }
        };

        Reflect.set(nativeHdr10, '__platform__', {
            canDisplayType: (): boolean => true
        });
        expect(readCafHdr10Support(nativeHdr10)).toBe(true);
        expect(calls).toEqual([
            ['video/mp4; eotf=smpte2084', 'hev1.2.4.L153.B0'],
            ['video/mp4; eotf=smpte2084', 'hvc1.2.4.L153.B0']
        ]);
    });
});

describe('readCafMaxRefreshRateHz and readCafHdrFormats', () => {
    test('probes 120/60/30 Hz across 4K and 1080p modes and falls back to 60 Hz', () => {
        const base = createFakeCaf();

        const makeNativeCaf = (
            canDisplayType: (
                mime: string,
                codec?: string,
                width?: number,
                height?: number,
                framerate?: number
            ) => boolean
        ): CafGlobal => {
            const caf: CafGlobal = {
                framework: {
                    ...base.caf.framework,
                    CastReceiverContext: {
                        getInstance: () => ({
                            ...base.caf.framework.CastReceiverContext.getInstance(),
                            canDisplayType
                        })
                    }
                }
            };

            Reflect.set(caf, '__platform__', { canDisplayType: () => true });

            return caf;
        };

        // 4K 120 Hz device matches UHD 120 using genuine 120 Hz codec levels (not L5.0/L4.1).
        const uhd120Calls: unknown[][] = [];
        const uhd120 = makeNativeCaf((mime, codec, width, height, hz) => {
            uhd120Calls.push([mime, codec, width, height, hz]);

            return (
                width === 3840 &&
                hz === 120 &&
                (codec === 'hev1.1.6.L156.B0' || codec === 'av01.0.14M.08')
            );
        });

        expect(readCafMaxRefreshRateHz(uhd120, true)).toBe(120);
        expect(uhd120Calls).toEqual([
            ['video/mp4', 'hev1.1.6.L156.B0', 3840, 2160, 120]
        ]);
        // Without 4K support, UHD queries are skipped so the same stub falls back to 60.
        expect(readCafMaxRefreshRateHz(uhd120, false)).toBe(60);

        // 1080p 120 Hz device matches FHD 120 with genuine 1080p120 codec levels.
        const fhd120Calls: unknown[][] = [];
        const fhd120 = makeNativeCaf((mime, codec, width, height, hz) => {
            fhd120Calls.push([mime, codec, width, height, hz]);

            return width === 1920 && hz === 120 && codec === 'av01.0.13M.08';
        });

        expect(readCafMaxRefreshRateHz(fhd120)).toBe(120);
        expect(fhd120Calls).toEqual([
            ['video/mp4', 'avc1.640034', 1920, 1080, 120],
            ['video/mp4', 'hev1.1.6.L153.B0', 1920, 1080, 120],
            ['video/mp4', 'av01.0.13M.08', 1920, 1080, 120]
        ]);

        // 30 Hz Cast device returns 30.
        const fhd30 = makeNativeCaf(
            (_mime, _codec, width, _height, hz) => width === 1920 && hz === 30
        );

        expect(readCafMaxRefreshRateHz(fhd30, true)).toBe(30);

        // Unavailable or throwing CAF falls back to 60 Hz.
        expect(readCafMaxRefreshRateHz(base.caf, true)).toBe(60);
    });

    test('probes HDR10, HLG and Dolby Vision from CAF flags and native canDisplayType', () => {
        const base = createFakeCaf();

        const makeHdrCaf = (
            capabilities: Record<string, unknown>,
            canDisplayType: (mime: string, codec?: string) => boolean
        ): CafGlobal => {
            const caf: CafGlobal = {
                framework: {
                    ...base.caf.framework,
                    CastReceiverContext: {
                        getInstance: () => ({
                            ...base.caf.framework.CastReceiverContext.getInstance(),
                            canDisplayType,
                            getDeviceCapabilities: () => capabilities
                        })
                    }
                }
            };

            Reflect.set(caf, '__platform__', { canDisplayType: () => true });

            return caf;
        };

        // Native probing detects all three formats in canonical order.
        const allNative = makeHdrCaf({}, (mime, codec) => {
            return (
                (mime === 'video/mp4; eotf=smpte2084' &&
                    codec === 'hvc1.2.4.L153.B0') ||
                mime === 'video/mp4; eotf=arib-std-b67' ||
                codec === 'dvh1.05.06'
            );
        });
        const allFormats = readCafHdrFormats(allNative);

        expect(allFormats).toEqual(['hdr10', 'hlg', 'dv']);
        expect(Object.isFrozen(allFormats)).toBe(true);

        // Explicit IS_HDR_SUPPORTED=false blocks HDR10 and HLG while honoring IS_DV_SUPPORTED=true.
        const dvFlagOnly = makeHdrCaf(
            { is_dv_supported: true, is_hdr_supported: false },
            () => true
        );

        expect(readCafHdrFormats(dvFlagOnly)).toEqual(['dv']);

        // Explicit false flags return empty frozen list.
        const noneByFlag = makeHdrCaf(
            { is_dv_supported: false, is_hdr_supported: false },
            () => true
        );

        expect(readCafHdrFormats(noneByFlag)).toEqual([]);
        expect(Object.isFrozen(readCafHdrFormats(noneByFlag))).toBe(true);

        // No flags and no native support returns empty frozen list.
        expect(readCafHdrFormats(base.caf)).toEqual([]);

        // readCafDisplayHints probes 4K, refresh ceiling and HDR formats in one context lookup.
        const hints = readCafDisplayHints(allNative);

        expect(hints).toEqual({
            hdrFormats: ['hdr10', 'hlg', 'dv'],
            is4k: false,
            maxRefreshRateHz: 60
        });
        expect(Object.isFrozen(hints)).toBe(true);
        expect(
            readCafDisplayHints(
                makeHdrCaf({ is_4k_supported: true }, () => true)
            )
        ).toEqual({
            hdrFormats: ['hdr10', 'hlg', 'dv'],
            is4k: true,
            maxRefreshRateHz: 120
        });

        const throwingCaf: CafGlobal = {
            framework: {
                ...base.caf.framework,
                CastReceiverContext: {
                    getInstance: (): never => {
                        throw new Error('caf unavailable');
                    }
                }
            }
        };

        expect(readCafDisplayHints(throwingCaf)).toEqual({
            hdrFormats: [],
            is4k: false,
            maxRefreshRateHz: 60
        });
    });
});
