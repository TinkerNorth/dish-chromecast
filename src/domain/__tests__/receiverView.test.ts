import { describe, expect, test } from 'vitest';
import { INITIAL_RECEIVER_STATE, type ReceiverState } from '../receiverState';
import {
    buildStatusMessage,
    deriveApplicationState,
    deriveBootFailureView,
    deriveHintText,
    deriveNoticeText,
    deriveScreenView,
    deriveStatus,
    deriveStatusText,
    sameStatus
} from '../receiverView';
import { streamWordsFor } from '../streamWords';
import { chooseScreenWords, SCREEN_LANGUAGES } from '../words';
import {
    liveState,
    readyState,
    received,
    run,
    stalledState,
    startingState
} from './receiverMachine.helpers';

const EN_STREAM = streamWordsFor('en');

/**
 * Put a probe run in flight on top of a state.
 * @param state - Starting state.
 * @returns State with a running probe.
 */
function probeRunningOn(state: ReceiverState): ReceiverState {
    return run(state, [received('s1', { requestId: 'p', type: 'PROBE' })])
        .state;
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

    test('says a stream is starting, and nothing on #status over live or stalled video', () => {
        expect(deriveStatusText(startingState(), EN)).toBe('Starting…');
        expect(deriveStatusText(liveState(), EN)).toBe('');
        expect(deriveStatusText(stalledState(), EN)).toBe('');
    });

    test('says nothing about a probe', () => {
        expect(deriveStatusText(probeRunningOn(readyState()), EN)).toBe('');
        expect(deriveStatusText(probeRunningOn(liveState()), EN)).toBe('');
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

        expect(
            lineAfter(
                liveState(),
                received('s1', {
                    reason: 'failed',
                    requestId: null,
                    type: 'STOP'
                })
            )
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
            const stream = streamWordsFor(words.lang);

            expect(deriveStatusText(startingState(), words)).toBe(
                words.starting
            );
            expect(deriveNoticeText(stalledState(), stream)).toBe(
                stream.reconnecting
            );
        }
    });
});

describe('receiver view: the screen without a picture', () => {
    test('stays hidden while a stream is live or stalled (reusing #streamNotice for Reconnecting…)', () => {
        expect(deriveScreenView(readyState(), EN)).toEqual({
            app: null,
            hidden: false,
            hint: '',
            notice: '',
            status: ''
        });
        expect(deriveScreenView(startingState(), EN)).toEqual({
            app: null,
            hidden: false,
            hint: EN.controllerHint,
            notice: '',
            status: EN.starting
        });
        expect(deriveScreenView(liveState(), EN)).toEqual({
            app: null,
            hidden: true,
            hint: '',
            notice: '',
            status: ''
        });
        expect(deriveScreenView(stalledState(), EN, EN_STREAM)).toEqual({
            app: null,
            hidden: true,
            hint: '',
            notice: EN_STREAM.reconnecting,
            status: ''
        });
        expect(deriveScreenView(stalledState(), EN)).toEqual({
            app: null,
            hidden: true,
            hint: '',
            notice: '',
            status: ''
        });
        expect(deriveApplicationState(stalledState(), EN)).toBe('');
        expect(Object.isFrozen(deriveScreenView(readyState(), EN))).toBe(true);
    });

    test('is the glyph alone while a probe runs', () => {
        expect(deriveScreenView(probeRunningOn(readyState()), EN)).toEqual({
            app: null,
            hidden: false,
            hint: '',
            notice: '',
            status: ''
        });
    });

    test('says a receiver that could not boot cannot show the screen, in the words of the TV', () => {
        for (const words of SCREEN_LANGUAGES) {
            expect(deriveBootFailureView(words)).toEqual({
                app: null,
                hidden: false,
                hint: '',
                notice: '',
                status: words.unshown
            });
        }
    });

    test('derives actionable failure hints for each StreamFailureReason and formats live notices across all locales', () => {
        const failHint = (
            state: ReceiverState,
            event: Parameters<typeof run>[1][number],
            withStreamWords = true
        ): string =>
            deriveHintText(
                run(state, [event]).state,
                EN,
                withStreamWords ? EN_STREAM : null
            );

        expect(failHint(startingState(), { type: 'StreamStartTimedOut' })).toBe(
            'Check Wi-Fi and Satellite on your PC'
        );
        expect(
            failHint(
                startingState({
                    app: Object.freeze({
                        artDataUrl: null,
                        badge: 'LIVING-ROOM-PC',
                        subtitle: null,
                        title: 'Hades II'
                    })
                }),
                { type: 'StreamStartTimedOut' }
            )
        ).toBe('Check Wi-Fi and Satellite on LIVING-ROOM-PC');
        expect(
            failHint(liveState(), {
                generation: 1,
                health: 'connection-failed',
                type: 'StreamHealthChanged'
            })
        ).toBe('Check Wi-Fi and Satellite on your PC');
        expect(
            failHint(stalledState(), {
                generation: 1,
                type: 'StreamStallTimedOut'
            })
        ).toBe(EN_STREAM.streamPaused);
        expect(
            failHint(
                stalledState(),
                {
                    generation: 1,
                    type: 'StreamStallTimedOut'
                },
                false
            )
        ).toBe('');
        expect(
            failHint(liveState(), {
                generation: 1,
                health: 'decoder-failed',
                type: 'StreamHealthChanged'
            })
        ).toBe(EN_STREAM.decoderUnsupported);
        expect(
            failHint(
                liveState(),
                {
                    generation: 1,
                    health: 'decoder-failed',
                    type: 'StreamHealthChanged'
                },
                false
            )
        ).toBe('');
        expect(
            failHint(startingState(), {
                generation: 1,
                message: 'unsupported',
                requestId: 's',
                type: 'StreamStartFailed',
                unsupported: true
            })
        ).toBe(EN_STREAM.decoderUnsupported);
        expect(
            failHint(
                liveState(),
                received('s1', {
                    reason: 'failed',
                    requestId: null,
                    type: 'STOP'
                })
            )
        ).toBe('');

        for (const words of SCREEN_LANGUAGES) {
            const stream = streamWordsFor(words.lang);
            const withPhone = run(liveState(), [
                received('s1', {
                    kind: 'audio-phone',
                    label: null,
                    requestId: 'n1',
                    type: 'STREAM_NOTICE'
                })
            ]).state;
            const withLabeledPhone = run(liveState(), [
                received('s1', {
                    kind: 'audio-phone',
                    label: 'Pixel 9',
                    requestId: 'n2',
                    type: 'STREAM_NOTICE'
                })
            ]).state;
            const withTv = run(liveState(), [
                received('s1', {
                    kind: 'audio-tv',
                    label: null,
                    requestId: 'n3',
                    type: 'STREAM_NOTICE'
                })
            ]).state;
            const withPad = run(liveState(), [
                received('s1', {
                    kind: 'controller',
                    label: null,
                    requestId: 'n4',
                    type: 'STREAM_NOTICE'
                })
            ]).state;
            const withLabeledPad = run(liveState(), [
                received('s1', {
                    kind: 'controller',
                    label: 'DualSense',
                    requestId: 'n5',
                    type: 'STREAM_NOTICE'
                })
            ]).state;
            const withViewerJoined = run(liveState(), [
                received('s1', {
                    kind: 'viewer-joined',
                    label: 'Ignored Peer',
                    requestId: 'n6',
                    type: 'STREAM_NOTICE'
                })
            ]).state;
            const withViewerLeft = run(liveState(), [
                received('s1', {
                    kind: 'viewer-left',
                    label: 'Ignored Peer',
                    requestId: 'n7',
                    type: 'STREAM_NOTICE'
                })
            ]).state;

            expect(deriveNoticeText(withPhone, stream)).toBe(
                stream.notices['audio-phone']
            );
            // D-66: never disclose peer device names on shared living-room TV.
            expect(deriveNoticeText(withLabeledPhone, stream)).toBe(
                stream.notices['audio-phone']
            );
            expect(deriveNoticeText(withTv, stream)).toBe(
                stream.notices['audio-tv']
            );
            expect(deriveNoticeText(withPad, stream)).toBe(
                stream.notices.controller
            );
            expect(deriveNoticeText(withLabeledPad, stream)).toBe(
                `${stream.notices.controller}: DualSense`
            );
            expect(deriveNoticeText(withViewerJoined, stream)).toBe(
                stream.notices['viewer-joined']
            );
            expect(deriveNoticeText(withViewerLeft, stream)).toBe(
                stream.notices['viewer-left']
            );
        }

        expect(deriveNoticeText(readyState(), EN_STREAM)).toBe('');
        expect(deriveNoticeText(startingState(), EN_STREAM)).toBe('');
        expect(deriveNoticeText(liveState(), null)).toBe('');
    });
});

describe('receiver view: the status senders are told', () => {
    test('a stream session wins, then a probe, then the idle phase', () => {
        expect(deriveStatus(INITIAL_RECEIVER_STATE)).toEqual({
            phase: 'starting',
            stream: null,
            streamFailure: null
        });
        expect(deriveStatus(readyState()).phase).toBe('ready');
        expect(deriveStatus(probeRunningOn(readyState())).phase).toBe(
            'probing'
        );
        expect(deriveStatus(probeRunningOn(liveState())).phase).toBe(
            'streaming'
        );
        expect(deriveStatus(startingState()).phase).toBe('streaming');
    });

    test('describes the stream by session, mode and stage, and the last failure', () => {
        const live = deriveStatus(liveState());
        const failed = deriveStatus(
            run(startingState(), [{ type: 'StreamStartTimedOut' }]).state
        );

        expect(live).toEqual({
            phase: 'streaming',
            stream: {
                captureStrategy: null,
                mode: 'webcodecs-dc',
                overlayMode: 'off',
                sessionId: 's-1',
                stage: 'live'
            },
            streamFailure: null
        });
        expect(Object.isFrozen(live)).toBe(true);
        expect(Object.isFrozen(live.stream)).toBe(true);
        expect(deriveStatus(stalledState()).stream?.stage).toBe('stalled');

        const hdrState = run(readyState(), [
            received('s1', {
                app: null,
                audio: false,
                audioRender: 'auto',
                captureStrategy: null,
                dcAudio: false,
                frameKeepalive: false,
                hdr10: true,
                hintMs: 0,
                mode: 'webcodecs-dc',
                overlay: 'off',
                present: 'immediate',
                render: 'auto',
                requestId: 'r-hdr',
                type: 'STREAM_START',
                unorderedVideo: false,
                videoSyncDelayMs: 0
            })
        ]).state;
        const hdrStatus = deriveStatus(hdrState);

        expect(hdrStatus.stream).toMatchObject({ hdr10: true });
        expect(sameStatus(live, hdrStatus)).toBe(false);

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
        expect(
            sameStatus(deriveStatus(readyState()), deriveStatus(readyState()))
        ).toBe(true);
        expect(sameStatus(deriveStatus(readyState()), live)).toBe(false);
        expect(sameStatus(live, deriveStatus(liveState()))).toBe(true);
        expect(sameStatus(live, deriveStatus(stalledState()))).toBe(false);
        expect(sameStatus(live, deriveStatus(startingState()))).toBe(false);
        expect(sameStatus(live, deriveStatus(readyState()))).toBe(false);
        expect(
            sameStatus(
                live,
                Object.freeze({
                    ...live,
                    stream: Object.freeze({
                        captureStrategy: null,
                        mode: 'webcodecs-dc',
                        overlayMode: 'off',
                        sessionId: 's-99',
                        stage: 'live'
                    })
                })
            )
        ).toBe(false);
        expect(
            sameStatus(
                live,
                Object.freeze({
                    ...live,
                    stream: Object.freeze({
                        captureStrategy: null,
                        hdr10: true,
                        mode: 'webcodecs-dc',
                        overlayMode: 'off',
                        sessionId: 's-1',
                        stage: 'live'
                    })
                })
            )
        ).toBe(false);
        expect(
            sameStatus(live, deriveStatus(probeRunningOn(liveState())))
        ).toBe(true);
        expect(
            sameStatus(
                deriveStatus(readyState()),
                deriveStatus(
                    run(startingState(), [{ type: 'StreamStartTimedOut' }])
                        .state
                )
            )
        ).toBe(false);
        expect(
            sameStatus(
                live,
                deriveStatus(
                    run(liveState(), [
                        received('s1', {
                            overlay: 'pinned',
                            requestId: 'ov-1',
                            type: 'STREAM_OVERLAY'
                        })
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
                            app: null,
                            audio: false,
                            audioRender: 'auto',
                            captureStrategy: 'virtual',
                            dcAudio: false,
                            frameKeepalive: false,
                            hdr10: false,
                            hintMs: 0,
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
        expect(
            sameStatus(
                live,
                Object.freeze({
                    ...live,
                    stream: Object.freeze({
                        captureStrategy: 'virtual',
                        mode: 'webcodecs-dc',
                        overlayMode: 'off',
                        sessionId: 's-1',
                        stage: 'live'
                    })
                })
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
            stream: {
                captureStrategy: null,
                mode: 'webcodecs-dc',
                overlayMode: 'off',
                sessionId: 's-1',
                stage: 'live'
            },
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

    test('surfaces launchApp on the screen and mirrors app.title to application state unless failed or stalled', () => {
        const app = Object.freeze({
            artDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
            badge: 'STEAM',
            subtitle: '4K \u00b7 60 Hz \u00b7 HDR10',
            title: 'Cyberpunk 2077'
        });
        const prepared = run(readyState(), [
            received('s1', { app, requestId: 'p', type: 'APP_PREPARE' })
        ]).state;

        expect(deriveStatusText(prepared, EN)).toBe('Starting\u2026');
        expect(deriveApplicationState(prepared, EN)).toBe('Cyberpunk 2077');
        expect(deriveScreenView(prepared, EN)).toEqual({
            app,
            hidden: false,
            hint: EN.controllerHint,
            notice: '',
            status: 'Starting\u2026'
        });

        const live = liveState({ app });

        expect(deriveScreenView(live, EN)).toEqual({
            app,
            hidden: true,
            hint: '',
            notice: '',
            status: ''
        });
        expect(deriveApplicationState(live, EN)).toBe('Cyberpunk 2077');

        const stalled = run(live, [
            { generation: 1, health: 'stalled', type: 'StreamHealthChanged' }
        ]).state;

        expect(deriveScreenView(stalled, EN, EN_STREAM)).toEqual({
            app: null,
            hidden: true,
            hint: '',
            notice: 'Reconnecting\u2026',
            status: ''
        });
        expect(deriveApplicationState(stalled, EN, EN_STREAM)).toBe(
            'Reconnecting\u2026'
        );

        const failed = run(startingState({ app }), [
            { type: 'StreamStartTimedOut' }
        ]).state;

        expect(deriveScreenView(failed, EN)).toEqual({
            app: null,
            hidden: false,
            hint: 'Check Wi-Fi and Satellite on STEAM',
            notice: '',
            status: "Couldn't show the screen"
        });
        expect(deriveApplicationState(failed, EN)).toBe(
            "Couldn't show the screen"
        );
    });
});
