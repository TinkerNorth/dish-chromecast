import type { CastMessage, CastPayload } from './castMessage.ts';
import {
    AUTH_ERROR,
    parseChallenge,
    type AuthChallenge
} from './deviceAuth.ts';

/** The namespaces of the Cast platform itself. */
export const NAMESPACE = Object.freeze({
    CONNECTION: 'urn:x-cast:com.google.cast.tp.connection',
    DEVICE_AUTH: 'urn:x-cast:com.google.cast.tp.deviceauth',
    HEARTBEAT: 'urn:x-cast:com.google.cast.tp.heartbeat',
    RECEIVER: 'urn:x-cast:com.google.cast.receiver'
});

export const PLATFORM_ID = 'receiver-0';

const APP_NAME = 'Dish';
const BROADCAST_ID = '*';

const AUTH_PROBLEM = Object.freeze({
    malformed: 'a malformed challenge',
    unsupported: 'an unsupported algorithm'
});

type JsonObject = Readonly<Record<string, unknown>>;

/** A sender endpoint: a source id on one TLS connection. */
export interface Peer {
    readonly connectionId: string;
    readonly peerId: string;
}

/** The running app. Its session id is also its transport id. */
export interface RunningApp {
    readonly namespaces: readonly string[];
    readonly sessionId: string;
    readonly statusText: string;
}

interface PendingRequest extends Peer {
    readonly requestId: number;
}

interface PendingLaunch {
    readonly requests: readonly PendingRequest[];
    readonly sessionId: string;
}

/** Everything the stand-in device knows. Its one writer is reduceDevice. */
export interface DeviceState {
    readonly app: RunningApp | null;
    readonly appPeers: readonly Peer[];
    readonly launch: PendingLaunch | null;
    readonly platformPeers: readonly Peer[];
}

export const INITIAL_DEVICE_STATE: DeviceState = Object.freeze({
    app: null,
    appPeers: [],
    launch: null,
    platformPeers: []
});

export interface MessageReceived {
    readonly connectionId: string;
    /** An id nothing else has, for the session a LAUNCH may open. */
    readonly freshId: string;
    readonly message: CastMessage;
    readonly type: 'MessageReceived';
}

export type AppEvent =
    | {
          readonly namespace: string;
          readonly senderId: string | null;
          readonly sessionId: string;
          readonly text: string;
          readonly type: 'AppSent';
      }
    | {
          readonly namespaces: readonly string[];
          readonly sessionId: string;
          readonly type: 'AppStarted';
      }
    | {
          readonly sessionId: string;
          readonly text: string;
          readonly type: 'AppStatusChanged';
      }
    | { readonly sessionId: string; readonly type: 'AppEnded' };

export type DeviceEvent =
    | AppEvent
    | MessageReceived
    | { readonly connectionId: string; readonly type: 'ConnectionLost' };

/** What the bridge tells the page through the CAF stand-in. */
export type PageCommand =
    | {
          readonly data: unknown;
          readonly namespace: string;
          readonly senderId: string;
          readonly type: 'message';
      }
    | {
          readonly reason: 'requested_by_sender' | 'unknown';
          readonly senderId: string;
          readonly senders: readonly string[];
          readonly type: 'senderDisconnected';
      }
    | {
          readonly senderId: string;
          readonly senders: readonly string[];
          readonly type: 'senderConnected';
      }
    | { readonly senders: readonly string[]; readonly type: 'ready' };

export type DeviceEffect =
    | {
          readonly challenge: AuthChallenge;
          readonly connectionId: string;
          readonly from: string;
          readonly to: string;
          readonly type: 'Authenticate';
      }
    | { readonly command: PageCommand; readonly type: 'ToPage' }
    | {
          readonly connectionId: string;
          readonly message: CastMessage;
          readonly type: 'Send';
      }
    | { readonly sessionId: string; readonly type: 'CloseApp' | 'OpenApp' }
    | { readonly text: string; readonly type: 'Log' };

export interface DeviceReduction {
    readonly effects: readonly DeviceEffect[];
    readonly state: DeviceState;
}

/**
 * Build the Cast sender id the receiver page sees. Every sender library calls
 * itself sender-0 or similar, so the connection is part of it.
 * @param peer - Sender endpoint.
 * @returns Sender id.
 */
function senderIdOf(peer: Peer): string {
    return `${peer.connectionId}:${peer.peerId}`;
}

/**
 * List the ids of the senders connected to the app.
 * @param state - Device state.
 * @returns Sender ids, oldest first.
 */
export function senderIds(state: DeviceState): readonly string[] {
    return state.appPeers.map(senderIdOf);
}

/**
 * Compare two sender endpoints.
 * @param a - One endpoint.
 * @param b - Another endpoint.
 * @returns True when they are the same.
 */
function samePeer(a: Peer, b: Peer): boolean {
    return a.connectionId === b.connectionId && a.peerId === b.peerId;
}

/**
 * Build the effect that sends JSON to a sender.
 * @param to - Recipient.
 * @param from - Local endpoint it comes from.
 * @param namespace - Message namespace.
 * @param body - JSON body.
 * @returns Send effect.
 */
function send(
    to: Peer,
    from: string,
    namespace: string,
    body: unknown
): DeviceEffect {
    return sendText(to, from, namespace, JSON.stringify(body));
}

/**
 * Build the effect that sends text to a sender.
 * @param to - Recipient.
 * @param from - Local endpoint it comes from.
 * @param namespace - Message namespace.
 * @param text - Message text.
 * @returns Send effect.
 */
function sendText(
    to: Peer,
    from: string,
    namespace: string,
    text: string
): DeviceEffect {
    return {
        connectionId: to.connectionId,
        message: {
            destinationId: to.peerId,
            namespace,
            payload: { kind: 'string', text },
            sourceId: from
        },
        type: 'Send'
    };
}

/**
 * Address every TLS connection some peers are on, once each.
 * @param peers - Peers.
 * @returns One broadcast recipient per connection.
 */
function everyConnection(peers: readonly Peer[]): readonly Peer[] {
    return [...new Set(peers.map((peer) => peer.connectionId))].map(
        (connectionId) => ({ connectionId, peerId: BROADCAST_ID })
    );
}

/**
 * Build a RECEIVER_STATUS body.
 * @param state - Device state.
 * @param appId - The receiver's Cast application id.
 * @param requestId - Request it answers, or 0 for a broadcast.
 * @returns Status body.
 */
function receiverStatus(
    state: DeviceState,
    appId: string,
    requestId: number
): JsonObject {
    const { app } = state;

    return {
        requestId,
        status: {
            ...(app === null
                ? {}
                : {
                      applications: [
                          {
                              appId,
                              displayName: APP_NAME,
                              isIdleScreen: false,
                              launchedFromCloud: false,
                              namespaces: app.namespaces.map((name) => ({
                                  name
                              })),
                              sessionId: app.sessionId,
                              statusText: app.statusText,
                              transportId: app.sessionId,
                              universalAppId: appId
                          }
                      ]
                  }),
            userEq: {},
            volume: {
                controlType: 'attenuation',
                level: 1,
                muted: false,
                stepInterval: 0.05
            }
        },
        type: 'RECEIVER_STATUS'
    };
}

/**
 * Build the effects that tell every connected sender the device status.
 * @param state - Device state.
 * @param appId - The receiver's Cast application id.
 * @returns One Send effect per connection.
 */
function broadcastStatus(
    state: DeviceState,
    appId: string
): readonly DeviceEffect[] {
    return everyConnection(state.platformPeers).map((peer) =>
        send(
            peer,
            PLATFORM_ID,
            NAMESPACE.RECEIVER,
            receiverStatus(state, appId, 0)
        )
    );
}

/**
 * Parse a payload that must be a JSON object.
 * @param payload - Message payload.
 * @returns The object, or null when it is anything else.
 */
function parseObject(payload: CastPayload): JsonObject | null {
    const value = payload.kind === 'string' ? parseJson(payload.text) : null;

    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value))
        : null;
}

/**
 * Parse JSON text.
 * @param text - JSON text.
 * @returns The value, or undefined when the text is not JSON.
 */
export function parseJson(text: string): unknown {
    try {
        const value: unknown = JSON.parse(text);

        return value;
    } catch {
        return undefined;
    }
}

/**
 * Leave the state alone and say why a message was dropped.
 * @param state - Device state.
 * @param event - The dropped message.
 * @param why - Reason.
 * @returns Reduction.
 */
function drop(
    state: DeviceState,
    event: MessageReceived,
    why: string
): DeviceReduction {
    const { destinationId, namespace, sourceId } = event.message;

    return {
        effects: [
            {
                text: `${event.connectionId}: dropped a message from ${sourceId} to ${destinationId} on ${namespace}: ${why}`,
                type: 'Log'
            }
        ],
        state
    };
}

/**
 * Open a virtual connection to the platform or to the running app.
 * @param state - Device state.
 * @param event - The CONNECT message.
 * @param body - Its body.
 * @returns Reduction.
 */
function reduceConnect(
    state: DeviceState,
    event: MessageReceived,
    body: JsonObject
): DeviceReduction {
    const { destinationId, sourceId } = event.message;
    const peer: Peer = { connectionId: event.connectionId, peerId: sourceId };
    const toPlatform = destinationId === PLATFORM_ID;

    if (!toPlatform && destinationId !== state.app?.sessionId) {
        return {
            effects: [
                send(peer, destinationId, NAMESPACE.CONNECTION, {
                    type: 'CLOSE'
                })
            ],
            state
        };
    }

    const peers = toPlatform ? state.platformPeers : state.appPeers;
    const isKnown = peers.some((known) => samePeer(known, peer));
    const joined = isKnown ? peers : [...peers, peer];
    const next = toPlatform
        ? { ...state, platformPeers: joined }
        : { ...state, appPeers: joined };
    const effects: DeviceEffect[] = [];

    if (
        body['protocolVersion'] !== undefined ||
        body['protocolVersionList'] !== undefined
    ) {
        effects.push(
            send(peer, destinationId, NAMESPACE.CONNECTION, {
                protocolVersion: 0,
                type: 'CONNECTED'
            })
        );
    }

    if (!toPlatform && !isKnown) {
        effects.push({
            command: {
                senderId: senderIdOf(peer),
                senders: senderIds(next),
                type: 'senderConnected'
            },
            type: 'ToPage'
        });
    }

    return { effects, state: next };
}

/**
 * Take senders off the app and tell the page about each.
 * @param state - Device state.
 * @param leaves - Tells which senders leave.
 * @param reason - Why, in CAF's words.
 * @returns Reduction.
 */
function removeAppPeers(
    state: DeviceState,
    leaves: (peer: Peer) => boolean,
    reason: 'requested_by_sender' | 'unknown'
): DeviceReduction {
    const next = {
        ...state,
        appPeers: state.appPeers.filter((peer) => !leaves(peer))
    };

    return {
        effects: state.appPeers.filter(leaves).map((peer) => ({
            command: {
                reason,
                senderId: senderIdOf(peer),
                senders: senderIds(next),
                type: 'senderDisconnected'
            },
            type: 'ToPage'
        })),
        state: next
    };
}

/**
 * Handle the connection namespace.
 * @param state - Device state.
 * @param event - Received message.
 * @returns Reduction.
 */
function reduceConnection(
    state: DeviceState,
    event: MessageReceived
): DeviceReduction {
    const body = parseObject(event.message.payload);

    if (body?.['type'] === 'CONNECT') {
        return reduceConnect(state, event, body);
    }

    if (body?.['type'] !== 'CLOSE') {
        return drop(state, event, 'neither CONNECT nor CLOSE');
    }

    const { destinationId, sourceId } = event.message;
    const leaves = (peer: Peer): boolean =>
        samePeer(peer, { connectionId: event.connectionId, peerId: sourceId });

    if (destinationId === PLATFORM_ID) {
        return {
            effects: [],
            state: {
                ...state,
                platformPeers: state.platformPeers.filter(
                    (peer) => !leaves(peer)
                )
            }
        };
    }

    return removeAppPeers(state, leaves, 'requested_by_sender');
}

/**
 * Close the app, or give up opening it: its senders get a CLOSE, a LAUNCH
 * that still waits gets an error, and everyone gets the new status.
 * @param state - Device state.
 * @param appId - The receiver's Cast application id.
 * @param launchError - Reason for a LAUNCH that still waits.
 * @returns Reduction.
 */
function endApp(
    state: DeviceState,
    appId: string,
    launchError: string
): DeviceReduction {
    const next: DeviceState = {
        ...state,
        app: null,
        appPeers: [],
        launch: null
    };

    if (state.launch !== null) {
        return {
            effects: [
                { sessionId: state.launch.sessionId, type: 'CloseApp' },
                ...state.launch.requests.map((request) =>
                    send(request, PLATFORM_ID, NAMESPACE.RECEIVER, {
                        reason: launchError,
                        requestId: request.requestId,
                        type: 'LAUNCH_ERROR'
                    })
                )
            ],
            state: next
        };
    }

    if (state.app === null) {
        return { effects: [], state };
    }

    const { sessionId } = state.app;

    return {
        effects: [
            { sessionId, type: 'CloseApp' },
            ...state.appPeers.map((peer) =>
                send(peer, sessionId, NAMESPACE.CONNECTION, { type: 'CLOSE' })
            ),
            ...broadcastStatus(next, appId)
        ],
        state: next
    };
}

/**
 * Handle LAUNCH: open the app, join a launch in flight, or answer with the
 * app that already runs.
 * @param state - Device state.
 * @param request - Who asked.
 * @param freshId - Session id for a new app.
 * @param appId - The receiver's Cast application id.
 * @returns Reduction.
 */
function reduceLaunch(
    state: DeviceState,
    request: PendingRequest,
    freshId: string,
    appId: string
): DeviceReduction {
    const allowed = send(request, PLATFORM_ID, NAMESPACE.RECEIVER, {
        launchRequestId: request.requestId,
        status: 'USER_ALLOWED',
        type: 'LAUNCH_STATUS'
    });

    if (state.app !== null) {
        return {
            effects: [
                allowed,
                send(
                    request,
                    PLATFORM_ID,
                    NAMESPACE.RECEIVER,
                    receiverStatus(state, appId, request.requestId)
                )
            ],
            state
        };
    }

    const launch = {
        requests: [...(state.launch?.requests ?? []), request],
        sessionId: state.launch?.sessionId ?? freshId
    };

    return {
        effects:
            state.launch === null
                ? [allowed, { sessionId: freshId, type: 'OpenApp' }]
                : [allowed],
        state: { ...state, launch }
    };
}

/**
 * Handle a request on the receiver namespace.
 * @param state - Device state.
 * @param event - Received message.
 * @param appId - The receiver's Cast application id.
 * @returns Reduction.
 */
function reduceRequest(
    state: DeviceState,
    event: MessageReceived,
    appId: string
): DeviceReduction {
    const body = parseObject(event.message.payload);
    const requestId = body?.['requestId'];
    const peer: Peer = {
        connectionId: event.connectionId,
        peerId: event.message.sourceId
    };

    if (body === null || typeof requestId !== 'number') {
        return drop(state, event, 'not a JSON object with a requestId');
    }

    if (!state.platformPeers.some((known) => samePeer(known, peer))) {
        return drop(state, event, `no CONNECT to ${PLATFORM_ID} came first`);
    }

    const answer = (reply: JsonObject): DeviceEffect =>
        send(peer, PLATFORM_ID, NAMESPACE.RECEIVER, { requestId, ...reply });

    switch (body['type']) {
        case 'GET_APP_AVAILABILITY':
            return {
                effects: [
                    answer({
                        availability: readAvailability(body['appId'], appId),
                        responseType: 'GET_APP_AVAILABILITY'
                    })
                ],
                state
            };
        case 'GET_STATUS':
            return {
                effects: [answer(receiverStatus(state, appId, requestId))],
                state
            };
        case 'LAUNCH':
            return body['appId'] === appId
                ? reduceLaunch(
                      state,
                      { ...peer, requestId },
                      event.freshId,
                      appId
                  )
                : {
                      effects: [
                          answer({ reason: 'NOT_FOUND', type: 'LAUNCH_ERROR' })
                      ],
                      state
                  };
        case 'STOP': {
            const { sessionId } = body;

            if (sessionId !== undefined && sessionId !== state.app?.sessionId) {
                return {
                    effects: [
                        answer({
                            reason: 'INVALID_SESSION_ID',
                            type: 'INVALID_REQUEST'
                        })
                    ],
                    state
                };
            }

            const ended = endApp(state, appId, 'CANCELLED');

            return {
                effects: [
                    ...ended.effects,
                    answer(receiverStatus(ended.state, appId, requestId))
                ],
                state: ended.state
            };
        }
        default:
            return {
                effects: [
                    answer({
                        reason: 'INVALID_COMMAND',
                        type: 'INVALID_REQUEST'
                    })
                ],
                state
            };
    }
}

/**
 * Say which of the asked apps this device can run.
 * @param asked - The request's appId field, a list of ids.
 * @param appId - The receiver's Cast application id.
 * @returns Availability by app id.
 */
function readAvailability(asked: unknown, appId: string): JsonObject {
    const ids: readonly unknown[] = Array.isArray(asked) ? asked : [];

    return Object.fromEntries(
        ids
            .filter((id) => typeof id === 'string')
            .map((id) => [
                id,
                id === appId ? 'APP_AVAILABLE' : 'APP_UNAVAILABLE'
            ])
    );
}

/**
 * Relay a message on one of the app's own namespaces to the page.
 * @param state - Device state.
 * @param event - Received message.
 * @returns Reduction.
 */
function reduceAppMessage(
    state: DeviceState,
    event: MessageReceived
): DeviceReduction {
    const { destinationId, namespace, payload, sourceId } = event.message;
    const peer: Peer = { connectionId: event.connectionId, peerId: sourceId };

    if (state.app?.sessionId !== destinationId) {
        return drop(state, event, 'no such app is running');
    }

    if (!state.app.namespaces.includes(namespace)) {
        return drop(state, event, 'the app did not register that namespace');
    }

    if (!state.appPeers.some((known) => samePeer(known, peer))) {
        return drop(state, event, 'no CONNECT to the app came first');
    }

    const data =
        payload.kind === 'string' ? parseJson(payload.text) : undefined;

    return data === undefined
        ? drop(state, event, 'not JSON')
        : {
              effects: [
                  {
                      command: {
                          data,
                          namespace,
                          senderId: senderIdOf(peer),
                          type: 'message'
                      },
                      type: 'ToPage'
                  }
              ],
              state
          };
}

/**
 * Answer a device authentication challenge with the development credentials,
 * or with an error when it cannot be answered.
 * @param event - Received message.
 * @returns Effects.
 */
function answerDeviceAuth(event: MessageReceived): readonly DeviceEffect[] {
    const { connectionId } = event;
    const { destinationId, namespace, payload, sourceId } = event.message;
    const challenge =
        payload.kind === 'binary' ? parseChallenge(payload.bytes) : 'malformed';

    if (typeof challenge !== 'string') {
        return [
            {
                challenge,
                connectionId,
                from: destinationId,
                to: sourceId,
                type: 'Authenticate'
            }
        ];
    }

    return [
        {
            text: `${connectionId}: asked for device authentication with ${AUTH_PROBLEM[challenge]}. Answered with an error.`,
            type: 'Log'
        },
        {
            connectionId,
            message: {
                destinationId: sourceId,
                namespace,
                payload: { bytes: AUTH_ERROR[challenge], kind: 'binary' },
                sourceId: destinationId
            },
            type: 'Send'
        }
    ];
}

/**
 * Handle one CASTV2 message.
 * @param state - Device state.
 * @param event - Received message.
 * @param appId - The receiver's Cast application id.
 * @returns Reduction.
 */
function reduceMessage(
    state: DeviceState,
    event: MessageReceived,
    appId: string
): DeviceReduction {
    const { destinationId, namespace, payload, sourceId } = event.message;
    const peer: Peer = { connectionId: event.connectionId, peerId: sourceId };

    switch (namespace) {
        case NAMESPACE.CONNECTION:
            return reduceConnection(state, event);
        case NAMESPACE.DEVICE_AUTH:
            return { effects: answerDeviceAuth(event), state };
        case NAMESPACE.HEARTBEAT:
            return {
                effects:
                    parseObject(payload)?.['type'] === 'PING'
                        ? [
                              send(peer, destinationId, namespace, {
                                  type: 'PONG'
                              })
                          ]
                        : [],
                state
            };
        case NAMESPACE.RECEIVER:
            return reduceRequest(state, event, appId);
        default:
            return reduceAppMessage(state, event);
    }
}

/**
 * Handle something the running app, or the one being opened, did.
 * @param state - Device state.
 * @param event - What it did.
 * @param appId - The receiver's Cast application id.
 * @returns Reduction.
 */
function reduceAppEvent(
    state: DeviceState,
    event: AppEvent,
    appId: string
): DeviceReduction {
    const { app, launch } = state;

    if (event.type === 'AppEnded') {
        return event.sessionId === (app ?? launch)?.sessionId
            ? endApp(state, appId, 'SYSTEM_ERROR')
            : { effects: [], state };
    }

    if (event.type === 'AppStarted') {
        if (launch?.sessionId !== event.sessionId) {
            return { effects: [], state };
        }

        const next: DeviceState = {
            ...state,
            app: {
                namespaces: event.namespaces,
                sessionId: event.sessionId,
                statusText: ''
            },
            launch: null
        };

        return {
            effects: [
                { command: { senders: [], type: 'ready' }, type: 'ToPage' },
                ...broadcastStatus(next, appId),
                ...launch.requests.map((request) =>
                    send(
                        request,
                        PLATFORM_ID,
                        NAMESPACE.RECEIVER,
                        receiverStatus(next, appId, request.requestId)
                    )
                )
            ],
            state: next
        };
    }

    if (app?.sessionId !== event.sessionId) {
        return { effects: [], state };
    }

    if (event.type === 'AppStatusChanged') {
        if (app.statusText === event.text) {
            return { effects: [], state };
        }

        const next = { ...state, app: { ...app, statusText: event.text } };

        return { effects: broadcastStatus(next, appId), state: next };
    }

    const recipients =
        event.senderId === null
            ? everyConnection(state.appPeers)
            : state.appPeers.filter(
                  (peer) => senderIdOf(peer) === event.senderId
              );

    return {
        effects: recipients.map((peer) =>
            sendText(peer, app.sessionId, event.namespace, event.text)
        ),
        state
    };
}

/**
 * The stand-in Cast device as a pure state machine: what it answers, relays,
 * opens and closes comes back as effects for the bridge to run.
 * @param state - Current state.
 * @param event - What happened.
 * @param appId - The receiver's Cast application id.
 * @returns The next state and the effects to run, in order.
 */
export function reduceDevice(
    state: DeviceState,
    event: DeviceEvent,
    appId: string
): DeviceReduction {
    if (event.type === 'MessageReceived') {
        return reduceMessage(state, event, appId);
    }

    if (event.type === 'ConnectionLost') {
        const stays = (peer: Peer): boolean =>
            peer.connectionId !== event.connectionId;

        return removeAppPeers(
            {
                ...state,
                launch:
                    state.launch === null
                        ? null
                        : {
                              ...state.launch,
                              requests: state.launch.requests.filter(stays)
                          },
                platformPeers: state.platformPeers.filter(stays)
            },
            (peer) => !stays(peer),
            'unknown'
        );
    }

    return reduceAppEvent(state, event, appId);
}
