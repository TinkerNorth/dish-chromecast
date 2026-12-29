import { hasMethod, isObject } from '../domain/report';
import type { HdrFormat, OutgoingMessage } from '../domain/protocol';
import type { DisconnectKind } from '../domain/senderPresence';
import type {
    CafContextLike,
    CafEventType,
    CafGlobal,
    CafMessageLike,
    CastCustomMessage,
    CastRuntimePort,
    CastSystemCallbacks
} from './types';

const MP4 = 'video/mp4';
const WEBM = 'video/webm';
const HEVC_51 = 'hev1.1.6.L153.B0';
const UHD_DIMS: readonly [number, number] = [3840, 2160];
const FHD_DIMS: readonly [number, number] = [1920, 1080];
const DEFAULT_REFRESH_RATE_HZ = 60;
const REFRESH_RATE_CANDIDATES = [120, 60, 30] as const;

type DisplayTypeEntry = readonly [string, string];

const mp4 = (...codecs: readonly string[]): readonly DisplayTypeEntry[] =>
    codecs.map((codec) => [MP4, codec]);

const UHD_CAN_DISPLAY_TYPES: readonly DisplayTypeEntry[] = [
    ...mp4('avc1.640033', 'hev1.1.6.L150.B0'),
    [WEBM, 'vp09.00.51.08']
];

const UHD_120_CAN_DISPLAY_TYPES: readonly DisplayTypeEntry[] = [
    ...mp4('hev1.1.6.L156.B0', HEVC_51, 'av01.0.14M.08'),
    [WEBM, 'vp09.00.52.08']
];

const FHD_CAN_DISPLAY_TYPES = mp4('avc1.64002a', 'hev1.1.6.L123.B0');

const FHD_120_CAN_DISPLAY_TYPES = mp4('avc1.640034', HEVC_51, 'av01.0.13M.08');

const withEotf = (eotf: string): readonly DisplayTypeEntry[] => {
    const mime = `${MP4}; eotf=${eotf}`;

    return [
        [mime, 'hev1.2.4.L153.B0'],
        [mime, 'hvc1.2.4.L153.B0']
    ];
};

const HDR10_CAN_DISPLAY_TYPES = withEotf('smpte2084');
const HLG_CAN_DISPLAY_TYPES = withEotf('arib-std-b67');

const DV_CAN_DISPLAY_TYPES = mp4('dvh1.05.06', 'dvhe.05.06');

const EMPTY_HDR_FORMATS: readonly HdrFormat[] = Object.freeze([]);

/**
 * Read a boolean capability flag from CAF's getDeviceCapabilities(), when exposed.
 * @param caf - Injected Google Cast CAF global namespace.
 * @param context - CAF receiver context.
 * @param enumKey - Property name on cast.framework.system.DeviceCapabilities.
 * @returns True or false when a boolean capability flag exists, else null.
 */
function readCapabilityFlag(
    caf: CafGlobal,
    context: CafContextLike,
    enumKey: string
): boolean | null {
    const caps =
        context.getDeviceCapabilities === undefined
            ? undefined
            : context.getDeviceCapabilities();

    if (!isObject(caps)) {
        return null;
    }

    const devCaps = caf.framework.system.DeviceCapabilities;
    const rawKey: unknown =
        devCaps === undefined ? undefined : Reflect.get(devCaps, enumKey);
    const key = typeof rawKey === 'string' ? rawKey : enumKey.toLowerCase();
    const value: unknown = Reflect.get(caps, key);

    return typeof value === 'boolean' ? value : null;
}

/**
 * Query Cast's native platform canDisplayType() against candidate MIME/codec
 * pairs. CAF's context.canDisplayType() returns true unconditionally outside
 * Cast hardware (when cast.__platform__.canDisplayType is absent), so this
 * only queries when the native platform hook exists.
 * @param caf - Injected Google Cast CAF global namespace.
 * @param context - CAF receiver context.
 * @param types - Candidate [mimeType, codec] pairs.
 * @param dims - Optional [width, height] pixel dimensions.
 * @param framerate - Optional refresh rate in Hz.
 * @returns True when any candidate type is displayable on Cast hardware.
 */
function canDisplayTypes(
    caf: CafGlobal,
    context: CafContextLike,
    types: readonly DisplayTypeEntry[],
    dims?: readonly [number, number],
    framerate?: number
): boolean {
    const check = context.canDisplayType;

    if (
        !hasMethod(Reflect.get(caf, '__platform__'), 'canDisplayType') ||
        check === undefined
    ) {
        return false;
    }

    return types.some(([mime, codec]) =>
        check.call(
            context,
            mime,
            codec,
            ...(dims ?? []),
            ...(framerate === undefined ? [] : [framerate])
        )
    );
}

/**
 * Run a CAF context read safely, returning a fallback if CAF throws.
 * @param caf - Injected Google Cast CAF global namespace.
 * @param fallback - Value returned if getInstance or the reader throws.
 * @param read - Reader invoked with the live CAF context.
 * @returns Reader result or fallback.
 */
function withCafContext<T>(
    caf: CafGlobal,
    fallback: T,
    read: (context: CafContextLike) => T
): T {
    try {
        return read(caf.framework.CastReceiverContext.getInstance());
    } catch {
        return fallback;
    }
}

/**
 * Query one boolean Cast display capability, checking getDeviceCapabilities()
 * first and falling back to Cast's native canDisplayType().
 * @param caf - Injected Google Cast CAF global namespace.
 * @param enumKey - DeviceCapabilities enum key.
 * @param types - Native canDisplayType fallback candidates.
 * @param dims - Optional [width, height] dimensions for canDisplayType.
 * @returns True when supported, else false.
 */
function readCafDisplayCapability(
    caf: CafGlobal,
    enumKey: string,
    types: readonly DisplayTypeEntry[],
    dims?: readonly [number, number]
): boolean {
    return withCafContext(
        caf,
        false,
        (context) =>
            readCapabilityFlag(caf, context, enumKey) ??
            canDisplayTypes(caf, context, types, dims)
    );
}

export interface CafDisplayHints {
    readonly hdrFormats: readonly HdrFormat[];
    readonly is4k: boolean;
    readonly maxRefreshRateHz: number;
}

const DEFAULT_CAF_DISPLAY: CafDisplayHints = Object.freeze({
    hdrFormats: EMPTY_HDR_FORMATS,
    is4k: false,
    maxRefreshRateHz: DEFAULT_REFRESH_RATE_HZ
});

/**
 * Probe the highest display refresh rate against a live CAF context.
 * @param caf - Injected Google Cast CAF global namespace.
 * @param context - Live CAF receiver context.
 * @param is4kSupported - Whether 4K display output is supported.
 * @returns Probed maximum refresh rate in Hz (120, 60 or 30; fallback 60).
 */
function probeMaxRefreshRateHz(
    caf: CafGlobal,
    context: CafContextLike,
    is4kSupported: boolean
): number {
    for (const hz of REFRESH_RATE_CANDIDATES) {
        const uhdTypes =
            hz > 60 ? UHD_120_CAN_DISPLAY_TYPES : UHD_CAN_DISPLAY_TYPES;
        const fhdTypes =
            hz > 60 ? FHD_120_CAN_DISPLAY_TYPES : FHD_CAN_DISPLAY_TYPES;

        if (
            (is4kSupported &&
                canDisplayTypes(caf, context, uhdTypes, UHD_DIMS, hz)) ||
            canDisplayTypes(caf, context, fhdTypes, FHD_DIMS, hz)
        ) {
            return hz;
        }
    }

    return DEFAULT_REFRESH_RATE_HZ;
}

/**
 * Probe supported HDR formats against a live CAF context.
 * @param caf - Injected Google Cast CAF global namespace.
 * @param context - Live CAF receiver context.
 * @returns Frozen canonical list of supported HDR formats.
 */
function probeHdrFormats(
    caf: CafGlobal,
    context: CafContextLike
): readonly HdrFormat[] {
    const hdrFlag = readCapabilityFlag(caf, context, 'IS_HDR_SUPPORTED');
    const dvFlag = readCapabilityFlag(caf, context, 'IS_DV_SUPPORTED');
    const canHdr = hdrFlag !== false;
    const can = (types: readonly DisplayTypeEntry[]): boolean =>
        canDisplayTypes(caf, context, types);
    const formats: HdrFormat[] = [];

    if (hdrFlag ?? can(HDR10_CAN_DISPLAY_TYPES)) {
        formats.push('hdr10');
    }

    if (canHdr && can(HLG_CAN_DISPLAY_TYPES)) {
        formats.push('hlg');
    }

    if (dvFlag ?? (canHdr && can(DV_CAN_DISPLAY_TYPES))) {
        formats.push('dv');
    }

    return formats.length === 0 ? EMPTY_HDR_FORMATS : Object.freeze(formats);
}

/**
 * Probe 4K, refresh-rate ceiling and HDR format hints from CAF in a single
 * context lookup at cold boot.
 * @param caf - Injected Google Cast CAF global namespace.
 * @returns Combined display capability hints, or safe defaults when CAF throws.
 */
export function readCafDisplayHints(caf: CafGlobal): CafDisplayHints {
    return withCafContext(caf, DEFAULT_CAF_DISPLAY, (context) => {
        const is4k =
            readCapabilityFlag(caf, context, 'IS_4K_SUPPORTED') ??
            canDisplayTypes(caf, context, UHD_CAN_DISPLAY_TYPES, UHD_DIMS);

        return Object.freeze({
            hdrFormats: probeHdrFormats(caf, context),
            is4k,
            maxRefreshRateHz: probeMaxRefreshRateHz(caf, context, is4k)
        });
    });
}

/**
 * Ask CAF whether the Cast device and connected display support 4K output.
 * Checks getDeviceCapabilities() for IS_4K_SUPPORTED when exposed, then falls
 * back to Cast's native canDisplayType() at 3840x2160.
 * @param caf - Injected Google Cast CAF global namespace.
 * @returns True when 4K display support is reported, else false.
 */
export function readCaf4kSupport(caf: CafGlobal): boolean {
    return readCafDisplayCapability(
        caf,
        'IS_4K_SUPPORTED',
        UHD_CAN_DISPLAY_TYPES,
        UHD_DIMS
    );
}

/**
 * Ask CAF whether the Cast device and connected display support 10-bit HDR10
 * (PQ / BT.2020) output. Checks getDeviceCapabilities() for IS_HDR_SUPPORTED
 * when exposed, then falls back to Cast's native canDisplayType() for HEVC
 * Main 10 with SMPTE ST 2084 (PQ) transfer.
 * @param caf - Injected Google Cast CAF global namespace.
 * @returns True when HDR10 display support is reported, else false.
 */
export function readCafHdr10Support(caf: CafGlobal): boolean {
    return readCafDisplayCapability(
        caf,
        'IS_HDR_SUPPORTED',
        HDR10_CAN_DISPLAY_TYPES
    );
}

/**
 * Probe the highest display refresh rate supported by the Cast device and TV
 * at cold boot using native canDisplayType() framerate checks across 4K and
 * 1080p modes, falling back to 60 Hz when native probing is unavailable.
 * @param caf - Injected Google Cast CAF global namespace.
 * @param is4kSupported - Whether 4K display output is supported.
 * @returns Probed maximum refresh rate in Hz (120, 60 or 30; fallback 60).
 */
export function readCafMaxRefreshRateHz(
    caf: CafGlobal,
    is4kSupported = false
): number {
    return withCafContext(caf, DEFAULT_REFRESH_RATE_HZ, (context) =>
        probeMaxRefreshRateHz(caf, context, is4kSupported)
    );
}

/**
 * Probe HDR formats supported by the Cast device and TV at cold boot across
 * HDR10 (SMPTE ST 2084), HLG (ARIB STD-B67) and Dolby Vision (dvh1/dvhe),
 * combining CAF device capability flags with native canDisplayType().
 * @param caf - Injected Google Cast CAF global namespace.
 * @returns Frozen canonical list of supported HDR formats.
 */
export function readCafHdrFormats(caf: CafGlobal): readonly HdrFormat[] {
    return withCafContext(caf, EMPTY_HDR_FORMATS, (context) =>
        probeHdrFormats(caf, context)
    );
}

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
 * Subscribe to CAF READY, SENDER_CONNECTED, SENDER_DISCONNECTED and SHUTDOWN
 * events and return an idempotent cleanup callback.
 * @param caf - CAF global namespace.
 * @param context - Active CAF receiver context.
 * @param callbacks - Receiver lifecycle callbacks.
 * @returns Unsubscribe callback.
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
        [EventType.SENDER_CONNECTED, callbacks.onSenderConnected],
        [
            EventType.SENDER_DISCONNECTED,
            (event: object): void => {
                const rawId: unknown = Reflect.get(event, 'senderId');
                const departedId =
                    typeof rawId === 'string' && rawId.length > 0
                        ? rawId
                        : null;
                const senders = context.getSenders();
                const remainingSenders =
                    departedId === null
                        ? senders.length
                        : senders.filter((sender) => sender.id !== departedId)
                              .length;

                callbacks.onSenderDisconnected(
                    Object.freeze({
                        reason: readDisconnectKind(
                            event,
                            DisconnectReason.REQUESTED_BY_SENDER
                        ),
                        remainingSenders,
                        senderId: departedId
                    })
                );
            }
        ],
        [EventType.SHUTDOWN, callbacks.onShutdown]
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
 * Run a CAF teardown or fire-and-forget call, swallowing runtime throws when
 * no sender remains or the receiver is shutting down.
 * @param action - CAF side effect to execute.
 */
function ignoreCafThrow(action: () => void): void {
    try {
        action();
    } catch {
        // CAF throws while shutting down, when no sender remains, or when a
        // namespace is already inactive.
    }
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
    const send = (
        namespace: string,
        senderId: string | undefined,
        message: OutgoingMessage
    ): void => {
        ignoreCafThrow(() => {
            context.sendCustomMessage(namespace, senderId, message);
        });
    };

    return Object.freeze({
        addCustomMessageListener: (
            namespace: string,
            listener: (message: CastCustomMessage) => void
        ): (() => void) => {
            const handler = (event: CafMessageLike): void => {
                if (
                    typeof event.senderId === 'string' &&
                    event.senderId.length > 0
                ) {
                    listener(
                        Object.freeze({
                            data: event.data,
                            senderId: event.senderId
                        })
                    );
                }
            };

            context.addCustomMessageListener(namespace, handler);

            return (): void => {
                ignoreCafThrow(() => {
                    context.removeCustomMessageListener(namespace, handler);
                });
            };
        },
        broadcastCustomMessage: (
            namespace: string,
            message: OutgoingMessage
        ): void => {
            send(namespace, undefined, message);
        },
        sendCustomMessage: (
            namespace: string,
            senderId: string,
            message: OutgoingMessage
        ): void => {
            if (senderId.length > 0) {
                send(namespace, senderId, message);
            }
        },
        setApplicationState: (text: string): void => {
            ignoreCafThrow(() => {
                context.setApplicationState(text);
            });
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
