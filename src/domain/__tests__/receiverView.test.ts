import { describe, expect, test } from 'vitest';
import { INITIAL_RECEIVER_STATE, type ReceiverState } from '../receiverState';
import {
    buildStatusMessage,
    deriveScreenView,
    deriveStatus,
    deriveStatusText,
    sameStatus,
    STALLED_STATUS
} from '../receiverView';
import {
    liveState,
    readyState,
    received,
    run,
    stalledState,
    startingState
} from './receiverMachine.helpers';

/**
 * A ready receiver with a probe requested by sender s1.
 * @returns State with a pending probe.
 */
function probePending(): ReceiverState {
    return run(readyState(), [
        received('s1', { requestId: 'p', type: 'PROBE' })
    ]).state;
}

/**
 * Put a probe run in flight on top of a state.
 * @param state - Starting state.
 * @returns State with a running probe.
 */
function probeRunningOn(state: ReceiverState): ReceiverState {
    return run(state, [
        received('s1', { requestId: 'p', type: 'PROBE' }),
        { type: 'ProbeRunStarted' }
    ]).state;
}

describe('receiver view: the status line', () => {
    test('reads Starting until Cast is ready, then Ready', () => {
        expect(deriveStatusText(INITIAL_RECEIVER_STATE)).toBe('Starting');
        expect(
            deriveStatusText(
                run(INITIAL_RECEIVER_STATE, [{ type: 'Started' }]).state
            )
        ).toBe('Starting');
        expect(deriveStatusText(readyState())).toBe('Ready');
    });

    test('follows the stream stage', () => {
        expect(deriveStatusText(startingState())).toBe('Starting stream');
        expect(deriveStatusText(liveState())).toBe('Streaming');
        expect(deriveStatusText(stalledState())).toBe(STALLED_STATUS);
        expect(STALLED_STATUS).toBe('Connection lost, waiting for the stream');
    });

    test('a running probe wins over the stream, and a requested one changes nothing yet', () => {
        expect(deriveStatusText(probeRunningOn(readyState()))).toBe(
            'Probing this device'
        );
        expect(deriveStatusText(probeRunningOn(liveState()))).toBe(
            'Probing this device'
        );
        expect(deriveStatusText(probePending())).toBe('Ready');
    });

    test('names why the last stream failed until the next start or stop', () => {
        const textAfter = (
            state: ReceiverState,
            event: Parameters<typeof run>[1][number]
        ): string => deriveStatusText(run(state, [event]).state);

        expect(
            textAfter(startingState(), {
                generation: 1,
                type: 'StreamStartTimedOut'
            })
        ).toBe('Stream could not start: no video arrived');
        expect(
            textAfter(stalledState(), {
                generation: 1,
                type: 'StreamStallTimedOut'
            })
        ).toBe('Stream ended: the connection was lost');
        expect(
            textAfter(liveState(), {
                generation: 1,
                health: 'connection-failed',
                type: 'StreamHealthChanged'
            })
        ).toBe('Stream ended: the connection was lost');
        expect(
            textAfter(liveState(), {
                generation: 1,
                health: 'decoder-failed',
                type: 'StreamHealthChanged'
            })
        ).toBe('Stream ended: this device could not decode it');
        expect(
            textAfter(startingState(), {
                generation: 1,
                message: 'VideoDecoder is not supported on this device',
                requestId: 'start-1',
                type: 'StreamStartFailed',
                unsupported: true
            })
        ).toBe(
            'Stream could not start: VideoDecoder is not supported on this device'
        );
        expect(
            textAfter(startingState(), {
                generation: 1,
                message: 'failed to create SDP offer',
                requestId: 'start-1',
                type: 'StreamStartFailed',
                unsupported: false
            })
        ).toBe('Stream could not start: failed to create SDP offer');
    });
});

describe('receiver view: the idle screen', () => {
    test('is hidden only while a stream is live, and carries the probe rows', () => {
        const rows = run(probeRunningOn(readyState()), [
            { label: 'screen', text: 'ok', type: 'ProbeSectionReported' }
        ]).state;

        expect(deriveScreenView(readyState())).toEqual({
            hidden: false,
            rows: [],
            status: 'Ready'
        });
        expect(deriveScreenView(startingState()).hidden).toBe(false);
        expect(deriveScreenView(liveState()).hidden).toBe(true);
        expect(deriveScreenView(stalledState()).hidden).toBe(false);
        expect(deriveScreenView(rows).rows).toBe(rows.probeRows);
        expect(Object.isFrozen(deriveScreenView(rows))).toBe(true);
    });
});

describe('receiver view: the status senders are told', () => {
    test('a requested or running probe wins, then a stream session, then the idle phase', () => {
        expect(deriveStatus(INITIAL_RECEIVER_STATE)).toEqual({
            phase: 'starting',
            stream: null,
            streamFailure: null
        });
        expect(deriveStatus(readyState()).phase).toBe('ready');
        expect(deriveStatus(probePending()).phase).toBe('probing');
        expect(deriveStatus(probeRunningOn(liveState())).phase).toBe('probing');
        expect(deriveStatus(startingState()).phase).toBe('streaming');
    });

    test('describes the stream by session, mode and stage, and the last failure', () => {
        const live = deriveStatus(liveState());
        const failed = deriveStatus(
            run(startingState(), [
                { generation: 1, type: 'StreamStartTimedOut' }
            ]).state
        );

        expect(live).toEqual({
            phase: 'streaming',
            stream: { mode: 'webcodecs-dc', sessionId: 's-1', stage: 'live' },
            streamFailure: null
        });
        expect(Object.isFrozen(live)).toBe(true);
        expect(Object.isFrozen(live.stream)).toBe(true);
        expect(deriveStatus(stalledState()).stream?.stage).toBe('stalled');
        expect(failed).toEqual({
            phase: 'ready',
            stream: null,
            streamFailure: {
                message: null,
                reason: 'start-timeout',
                sessionId: 's-1'
            }
        });
    });

    test('two statuses read the same only when phase, session, stage and failure all match', () => {
        const live = deriveStatus(liveState());

        expect(sameStatus(null, live)).toBe(false);
        expect(sameStatus(live, deriveStatus(liveState()))).toBe(true);
        expect(sameStatus(live, deriveStatus(stalledState()))).toBe(false);
        expect(sameStatus(live, deriveStatus(startingState()))).toBe(false);
        expect(sameStatus(live, deriveStatus(readyState()))).toBe(false);
        expect(
            sameStatus(live, deriveStatus(probeRunningOn(liveState())))
        ).toBe(false);
        expect(
            sameStatus(
                deriveStatus(readyState()),
                deriveStatus(
                    run(startingState(), [
                        { generation: 1, type: 'StreamStartTimedOut' }
                    ]).state
                )
            )
        ).toBe(false);
        expect(
            sameStatus(
                live,
                deriveStatus(
                    run(liveState(), [
                        received('s1', {
                            requestId: 'again',
                            type: 'STREAM_STOP'
                        }),
                        received('s1', {
                            audio: false,
                            audioRender: 'auto',
                            dcAudio: false,
                            frameKeepalive: false,
                            hintMs: null,
                            mode: 'webcodecs-dc',
                            overlay: 'off',
                            present: 'immediate',
                            render: 'auto',
                            requestId: 'start-3',
                            type: 'STREAM_START',
                            unorderedVideo: false,
                            videoSyncDelayMs: 0
                        }),
                        { generation: 3, type: 'StreamRendering' }
                    ]).state
                )
            )
        ).toBe(false);
    });

    test('builds a STATUS message that carries the request id, the protocol, the display and the receiver version', () => {
        const identity = {
            display: { height: 2160, width: 3840 },
            version: '0.1.0'
        };

        expect(
            buildStatusMessage(deriveStatus(liveState()), identity, 'p1')
        ).toEqual({
            display: { height: 2160, width: 3840 },
            phase: 'streaming',
            protocol: 1,
            requestId: 'p1',
            stream: { mode: 'webcodecs-dc', sessionId: 's-1', stage: 'live' },
            streamFailure: null,
            type: 'STATUS',
            version: '0.1.0'
        });
        expect(
            buildStatusMessage(deriveStatus(readyState()), identity, null)
        ).toMatchObject({ phase: 'ready', requestId: null, stream: null });
    });

    test('says display null when the screen size is unknown, instead of leaving it out', () => {
        expect(
            buildStatusMessage(
                deriveStatus(readyState()),
                { display: null, version: '0.1.0' },
                null
            )
        ).toHaveProperty('display', null);
    });
});
