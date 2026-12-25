import { describe, expect, test } from 'vitest';
import { reduceDevice } from '../device.ts';
import {
    INITIAL_DEVICE_STATE,
    NAMESPACE,
    senderIds,
    type DeviceEvent
} from '../deviceModel.ts';
import {
    MAX_ASKED_APPS,
    MAX_ID_LENGTH,
    MAX_PAGE_WAITING_BYTES,
    MAX_PAGE_WAITING_BYTES_IN_ALL,
    MAX_CONNECTIONS,
    MAX_EXTRA_LAUNCHES,
    MAX_EXTRA_LAUNCHES_PER_CONNECTION,
    MAX_EXTRA_PEERS,
    MAX_EXTRA_PEERS_PER_CONNECTION
} from '../limits.ts';
import {
    APP_ID,
    APP_NAMESPACE,
    connect,
    connectedState,
    message,
    pageCommands,
    request,
    run,
    runningState,
    sentJson,
    SESSION,
    STARTED
} from './device.helpers.ts';

const FLOOD = 3000;

/**
 * Build many CONNECTs, each from a virtual sender of its own.
 * @param to - Endpoint they connect to.
 * @param connectionId - The TLS connection they share.
 * @returns Events.
 */
function connects(to: string, connectionId = 'c1'): readonly DeviceEvent[] {
    return Array.from({ length: FLOOD }, (_value, index) =>
        message(
            NAMESPACE.CONNECTION,
            { type: 'CONNECT' },
            { connectionId, from: `v${index}`, to }
        )
    );
}

/**
 * Count the events of one kind among some effects.
 * @param result - Reduction.
 * @param kind - Kind.
 * @returns How many.
 */
function counted(result: ReturnType<typeof run>, kind: string): number {
    return result.effects.filter(
        (effect) => effect.type === 'Count' && effect.kind === kind
    ).length;
}

describe('device: limits', () => {
    test.each(['receiver-0', SESSION])(
        'one connection gets a few virtual connections to %s, and a CLOSE for the rest',
        (to) => {
            const before = runningState();
            const free = MAX_EXTRA_PEERS_PER_CONNECTION;
            const result = run(before, connects(to));
            const { appPeers, platformPeers } = result.state;

            expect(appPeers.length + platformPeers.length).toBe(free + 2);
            expect(counted(result, 'refusedConnect')).toBe(FLOOD - free);
            expect(
                sentJson(result.effects).map(({ body, from }) => [body, from])
            ).toEqual(
                Array.from({ length: FLOOD - free }, () => [
                    { type: 'CLOSE' },
                    to
                ])
            );
            expect(pageCommands(result.effects)).toHaveLength(
                to === SESSION ? free : 0
            );
        }
    );

    test('many connections together get a bounded number, and each its first two', () => {
        const ids = Array.from(
            { length: MAX_CONNECTIONS - 1 },
            (_value, index) => `c${index + 2}`
        );
        const { state } = run(
            runningState(),
            ids.flatMap((id) => [
                ...connects(SESSION, id),
                ...connects('receiver-0', id)
            ])
        );

        expect(state.appPeers.length + state.platformPeers.length).toBe(
            2 * MAX_CONNECTIONS + MAX_EXTRA_PEERS
        );

        for (const peers of [state.appPeers, state.platformPeers]) {
            expect(
                new Set(peers.map(({ connectionId }) => connectionId)).size
            ).toBe(MAX_CONNECTIONS);
        }

        const { state: after } = run(state, [
            { connectionId: 'c2', type: 'ConnectionLost' },
            message(
                NAMESPACE.CONNECTION,
                { type: 'CONNECT' },
                { from: 'second', to: SESSION }
            )
        ]);

        expect(after.appPeers).toContainEqual({
            connectionId: 'c1',
            peerId: 'second'
        });
    });

    test('eight connections that ask for all they can leave the ninth its own', () => {
        const { state } = run(
            INITIAL_DEVICE_STATE,
            Array.from({ length: 8 }, (_value, index) =>
                connects('receiver-0', `c${index + 2}`)
            ).flat()
        );
        const ninth = run(state, [
            connect('receiver-0', 'late'),
            request({ requestId: 1, type: 'GET_STATUS' }, 'late'),
            request({ appId: APP_ID, requestId: 2, type: 'LAUNCH' }, 'late'),
            STARTED,
            connect(SESSION, 'late')
        ]);

        expect(ninth.state.appPeers).toEqual([
            { connectionId: 'late', peerId: 'sender-0' }
        ]);
        expect(counted(ninth, 'refusedConnect')).toBe(0);
        expect(counted(ninth, 'noConnect')).toBe(0);
    });

    test('a sender that says CONNECT again is not refused when the device is full', () => {
        const { state } = run(runningState(), connects(SESSION));
        const again = run(state, [connect(SESSION), connect()]);

        expect(again.state).toEqual(state);
        expect(counted(again, 'refusedConnect')).toBe(0);
    });

    test('what the page must hear at worst is the size limits.ts says, far from its limit', () => {
        const events = Array.from({ length: MAX_CONNECTIONS }, (_value, id) =>
            Array.from({ length: 200 }, (_peer, index) =>
                message(
                    NAMESPACE.CONNECTION,
                    { type: 'CONNECT' },
                    {
                        connectionId: `connection-${Number.MAX_SAFE_INTEGER - id}`,
                        from: `${index}`.padEnd(MAX_ID_LENGTH, '"'),
                        to: SESSION
                    }
                )
            )
        ).flat();
        const { state } = run(
            run(runningState(), [
                { connectionId: 'c1', type: 'ConnectionLost' }
            ]).state,
            events
        );
        const names = senderIds(state);
        const list = Buffer.from(
            JSON.stringify({
                reason: 'requested_by_sender',
                senders: names,
                type: 'sendersLeft'
            })
        ).byteLength;

        expect(names).toHaveLength(MAX_CONNECTIONS + MAX_EXTRA_PEERS);
        expect(list).toBeGreaterThan(27_000);
        expect(list).toBeLessThan(28 * 1024);
        expect(MAX_PAGE_WAITING_BYTES + 160 * 1024).toBeLessThan(
            MAX_PAGE_WAITING_BYTES_IN_ALL
        );
    });

    test.each(['a b', 'caf\u00e9', '\u0001', '\u200b', '\u007f'])(
        'an id is printable ASCII, not %j',
        (from) => {
            const result = run(runningState(), [
                message(
                    NAMESPACE.CONNECTION,
                    { type: 'CONNECT' },
                    { from, to: SESSION }
                )
            ]);

            expect(result.state).toEqual(runningState());
            expect(counted(result, 'badId')).toBe(1);
        }
    );

    test.each([
        'sender-0',
        'sender-123456',
        'gms_cast_mrp-2',
        'Tr@n$p0rt',
        '*'
    ])('an id real senders use is taken: %s', (from) => {
        expect(
            run(runningState(), [
                message(
                    NAMESPACE.CONNECTION,
                    { type: 'CONNECT' },
                    { from, to: SESSION }
                )
            ]).state.appPeers
        ).toContainEqual({ connectionId: 'c1', peerId: from });
    });

    test.each([
        ['source id', { from: 'x'.repeat(60_000) }, APP_NAMESPACE],
        ['destination id', { to: 'x'.repeat(60_000) }, APP_NAMESPACE],
        ['namespace', { to: SESSION }, 'x'.repeat(60_000)]
    ])(
        'a %s that is too long is dropped, and the log repeats little of it',
        (_name, options, namespace) => {
            const state = runningState();

            for (const [body, space] of [
                [{ type: 'CONNECT' }, NAMESPACE.CONNECTION],
                [{ type: 'PING' }, NAMESPACE.HEARTBEAT],
                [{ requestId: 1, type: 'GET_STATUS' }, NAMESPACE.RECEIVER],
                [{}, namespace]
            ] as const) {
                const result = reduceDevice(
                    state,
                    message(
                        namespace === APP_NAMESPACE ? space : namespace,
                        body,
                        options
                    ),
                    APP_ID
                );

                expect(result.state).toBe(state);
                expect(result.effects).toHaveLength(1);
                expect(counted(result, 'badId')).toBe(1);
                expect(JSON.stringify(result.effects).length).toBeLessThan(400);
            }
        }
    );

    test('an id of the longest length is taken', () => {
        const from = 'x'.repeat(MAX_ID_LENGTH);
        const { state } = run(runningState(), [
            message(
                NAMESPACE.CONNECTION,
                { type: 'CONNECT' },
                { from, to: SESSION }
            )
        ]);

        expect(state.appPeers).toContainEqual({
            connectionId: 'c1',
            peerId: from
        });
    });

    test.each([1.5, -1, 1e300, Number.MAX_SAFE_INTEGER + 1, '1'])(
        'a request id must be a whole number that is not too long, not %j',
        (requestId) => {
            const state = connectedState();
            const result = run(state, [
                request({ appId: APP_ID, requestId, type: 'LAUNCH' })
            ]);

            expect(result.state).toBe(state);
            expect(counted(result, 'badRequest')).toBe(1);
        }
    );

    test('launches that wait are bounded, for one connection and for all', () => {
        const launches = (connectionId: string): readonly DeviceEvent[] => [
            connect('receiver-0', connectionId),
            ...Array.from({ length: FLOOD }, (_value, requestId) =>
                request(
                    { appId: APP_ID, requestId, type: 'LAUNCH' },
                    connectionId
                )
            )
        ];
        const one = run(INITIAL_DEVICE_STATE, launches('c1'));

        expect(one.state.launch?.requests).toHaveLength(
            MAX_EXTRA_LAUNCHES_PER_CONNECTION + 1
        );
        expect(counted(one, 'refusedLaunch')).toBe(
            FLOOD - MAX_EXTRA_LAUNCHES_PER_CONNECTION - 1
        );
        expect(
            sentJson(one.effects).filter(
                ({ body }) =>
                    typeof body === 'object' &&
                    body !== null &&
                    Reflect.get(body, 'type') === 'LAUNCH_ERROR'
            )
        ).toHaveLength(FLOOD - MAX_EXTRA_LAUNCHES_PER_CONNECTION - 1);

        const all = run(
            INITIAL_DEVICE_STATE,
            Array.from({ length: 20 }, (_value, index) =>
                launches(`c${index}`)
            ).flat()
        );

        expect(all.state.launch?.requests).toHaveLength(
            20 + MAX_EXTRA_LAUNCHES
        );
        expect(
            new Set(
                all.state.launch?.requests.map(
                    ({ connectionId }) => connectionId
                )
            ).size
        ).toBe(20);
        expect(run(all.state, [STARTED]).state.launch).toBeNull();
    });

    test('an availability request is answered for a bounded number of apps', () => {
        const appId = Array.from({ length: FLOOD }, (_value, index) =>
            String(index)
        );
        const { effects } = run(connectedState(), [
            request({
                appId: ['x'.repeat(1000), ...appId],
                requestId: 1,
                type: 'GET_APP_AVAILABILITY'
            })
        ]);
        const [reply] = sentJson(effects);

        expect(
            JSON.stringify(reply?.body).match(/APP_UNAVAILABLE/gu)
        ).toHaveLength(MAX_ASKED_APPS);
        expect(JSON.stringify(reply?.body)).not.toContain('xxx');
    });
});
