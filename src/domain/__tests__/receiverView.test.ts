import { describe, expect, test } from 'vitest';
import { INITIAL_RECEIVER_STATE, type ReceiverState } from '../receiverState';
import {
    buildStatusMessage,
    deriveScreenView,
    deriveStatus,
    deriveStatusText,
    sameStatus
} from '../receiverView';
import { chooseScreenWords, SCREEN_LANGUAGES } from '../words';
import {
    liveState,
    readyState,
    START_COMMAND,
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

const EN = chooseScreenWords(['en']);

/**
 * Apply one event and read the line the TV then shows.
 * @param state - Starting state.
 * @param event - Event to apply.
 * @returns The status line.
 */
function lineAfter(
    state: ReceiverState,
    event: Parameters<typeof run>[1][number]
): string {
    return deriveStatusText(run(state, [event]).state, EN);
}

describe('receiver view: the status line', () => {
    test('is empty while nobody asked for a stream, before Cast is ready and after', () => {
        expect(deriveStatusText(INITIAL_RECEIVER_STATE, EN)).toBe('');
        expect(
            deriveStatusText(
                run(INITIAL_RECEIVER_STATE, [{ type: 'Started' }]).state,
                EN
            )
        ).toBe('');
        expect(deriveStatusText(readyState(), EN)).toBe('');
    });

    test('says a stream is starting or its connection is lost, and nothing over the picture', () => {
        expect(deriveStatusText(startingState(), EN)).toBe('Starting…');
        expect(deriveStatusText(liveState(), EN)).toBe('');
        expect(deriveStatusText(stalledState(), EN)).toBe('Connection lost');
    });

    test('names a running probe only while there is no stream, and a requested one not at all', () => {
        expect(deriveStatusText(probeRunningOn(readyState()), EN)).toBe(
            'Probing this device'
        );
        expect(deriveStatusText(probeRunningOn(startingState()), EN)).toBe(
            'Starting…'
        );
        expect(deriveStatusText(probeRunningOn(liveState()), EN)).toBe('');
        expect(deriveStatusText(probePending(), EN)).toBe('');
    });

    test('says the connection was lost when that ended the stream', () => {
        expect(
            lineAfter(stalledState(), {
                generation: 1,
                type: 'StreamStallTimedOut'
            })
        ).toBe('Connection lost');
        expect(
            lineAfter(liveState(), {
                generation: 1,
                health: 'connection-failed',
                type: 'StreamHealthChanged'
            })
        ).toBe('Connection lost');
    });

    test('says the screen could not be shown for every other failure, without the detail', () => {
        const failed = "Couldn't show the screen";

        expect(
            lineAfter(startingState(), {
                generation: 1,
                type: 'StreamStartTimedOut'
            })
        ).toBe(failed);
        expect(
            lineAfter(liveState(), {
                generation: 1,
                health: 'decoder-failed',
                type: 'StreamHealthChanged'
            })
        ).toBe(failed);

        for (const unsupported of [true, false]) {
            expect(
                lineAfter(startingState(), {
                    generation: 1,
                    message: 'failed to create SDP offer',
                    requestId: 'start-1',
                    type: 'StreamStartFailed',
                    unsupported
                })
            ).toBe(failed);
        }
    });

    test('is said in the words it is given', () => {
        for (const words of SCREEN_LANGUAGES) {
            expect(deriveStatusText(startingState(), words)).toBe(
                words.starting
            );
            expect(deriveStatusText(stalledState(), words)).toBe(words.lost);
        }
    });
});

describe('receiver view: the screen without a picture', () => {
    const reported = run(probeRunningOn(readyState()), [
        { label: 'screen', text: 'ok', type: 'ProbeSectionReported' },
        { message: 'later sections crashed', type: 'ProbeFailed' }
    ]).state;

    test('is hidden only while a stream is live', () => {
        expect(deriveScreenView(readyState(), EN)).toEqual({
            hidden: false,
            report: false,
            rows: [],
            status: ''
        });
        expect(deriveScreenView(startingState(), EN).hidden).toBe(false);
        expect(deriveScreenView(liveState(), EN).hidden).toBe(true);
        expect(deriveScreenView(stalledState(), EN).hidden).toBe(false);
        expect(Object.isFrozen(deriveScreenView(readyState(), EN))).toBe(true);
    });

    test('is the report from the start of a probe on, and stays it with the rows', () => {
        expect(deriveScreenView(probeRunningOn(readyState()), EN).report).toBe(
            true
        );
        expect(deriveScreenView(reported, EN).report).toBe(true);
        expect(deriveScreenView(reported, EN).rows).toBe(reported.probeRows);
    });

    test('is never the report while a stream is asked for or after one failed', () => {
        const started = run(reported, [received('s1', START_COMMAND)]).state;
        const failed = run(started, [
            {
                generation: started.generation,
                type: 'StreamStartTimedOut'
            }
        ]).state;

        expect(deriveScreenView(probeRunningOn(liveState()), EN).report).toBe(
            false
        );
        expect(deriveScreenView(started, EN)).toMatchObject({
            report: false,
            rows: [],
            status: 'Starting…'
        });
        expect(deriveScreenView(failed, EN).report).toBe(false);
    });

    test('is not the report when a probe reports rows after a stream failed', () => {
        const failed = run(startingState(), [
            { generation: 1, type: 'StreamStartTimedOut' }
        ]).state;
        const probed = run(probeRunningOn(failed), [
            { label: 'screen', text: 'ok', type: 'ProbeSectionReported' },
            { message: 'later sections crashed', type: 'ProbeFailed' }
        ]).state;

        expect(probed.probeRows).toHaveLength(1);
        expect(deriveScreenView(probed, EN)).toMatchObject({
            report: false,
            status: "Couldn't show the screen"
        });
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
