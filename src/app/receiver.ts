import type { CastCustomMessage, CastRuntimePort } from '../cast/types';
import {
    buildOverlayViewModel,
    computeOverlayPhase,
    OVERLAY_REFRESH_MS
} from '../domain/overlay';
import {
    DISH_NAMESPACE,
    parseCommand,
    type OutgoingMessage,
    type ReceiverPhase,
    type StreamAnswerCommand,
    type StreamIceCommand,
    type StreamOverlayMode,
    type StreamStartCommand,
    type StreamSyncDelayCommand
} from '../domain/protocol';
import {
    deepFreeze,
    describeError,
    type CapabilityReport
} from '../domain/report';
import {
    decideAtReady,
    decideWhenSenderLeaves,
    SENDER_GRACE_MS,
    type PresenceAction
} from '../domain/senderPresence';
import { createProbeCancelController } from '../probe/cancel';
import type { ProbeRunner } from '../probe/runProbe';
import { summarizeOutcome } from '../probe/summary';
import type { StreamEnginePort, StreamMetricsSnapshot } from '../stream/types';
import type { OverlayRenderer } from '../ui/overlay';
import type { ScreenRenderer } from '../ui/screen';

export type { ProbeRunner };

export const MAX_PROBE_WAITERS = 16;

export interface TimerPort {
    readonly clear: (id: number) => void;
    readonly schedule: (callback: () => void, ms: number) => number;
}

export interface ReceiverDependencies {
    readonly castRuntime: CastRuntimePort;
    readonly now: () => number;
    readonly overlay: OverlayRenderer;
    readonly renderer: ScreenRenderer;
    readonly runProbe: ProbeRunner;
    readonly streamEngine: StreamEnginePort;
    readonly timers: TimerPort;
    readonly version: string;
}

export interface Receiver {
    readonly shutdown: () => void;
    readonly start: () => void;
}

/**
 * Create the Cast receiver: it answers the Dish Cast namespace, shares one
 * cancellable probe run across overlapping requests, caches healthy completed
 * reports for the session, bounds pending probe waiters, coordinates
 * single-owner WebRTC/WebCodecs streaming sessions and closes once its senders
 * are gone.
 * @param deps - Cast runtime, screen, probe runner, stream engine, timers and version.
 * @returns Frozen Receiver.
 */
export function createReceiver(deps: ReceiverDependencies): Receiver {
    const cleanups: (() => void)[] = [];
    let activeSessionId: string | null = null;
    let boundSenderId: string | null = null;
    let cachedReport: CapabilityReport | null = null;
    let leaveTimer: number | null = null;
    let overlayTimer: number | null = null;
    let phase: ReceiverPhase = 'starting';
    let probeCancel: ReturnType<typeof createProbeCancelController> | null =
        null;
    let probeWaiters = 0;
    let probing: Promise<CapabilityReport> | null = null;
    let ready = false;
    let started = false;
    let stopped = false;
    let streamGeneration = 0;

    const isStopped = (): boolean => stopped;
    const showPhase = (next: ReceiverPhase, statusText: string): void => {
        phase = next;
        deps.renderer.setStatus(statusText);
    };
    const restoreIdlePhase = (): void => {
        if (ready) {
            showPhase('ready', 'Ready');
        } else {
            showPhase('starting', 'Starting');
        }
    };
    const reply = (senderId: string, message: OutgoingMessage): void => {
        try {
            deps.castRuntime.sendCustomMessage(
                DISH_NAMESPACE,
                senderId,
                deepFreeze(message)
            );
        } catch {
            return;
        }
    };
    const cancelLeave = (): void => {
        if (leaveTimer !== null) {
            deps.timers.clear(leaveTimer);
            leaveTimer = null;
        }
    };
    const stopOverlay = (): void => {
        if (overlayTimer !== null) {
            deps.timers.clear(overlayTimer);
            overlayTimer = null;
        }

        deps.overlay.hide();
    };
    const refreshOverlay = async (
        myGeneration: number,
        mode: StreamOverlayMode,
        startedAtMs: number
    ): Promise<void> => {
        const scheduleNext = (): void => {
            overlayTimer = deps.timers.schedule(() => {
                overlayTimer = null;
                void refreshOverlay(myGeneration, mode, startedAtMs);
            }, OVERLAY_REFRESH_MS);
        };

        let snapshot: StreamMetricsSnapshot;

        try {
            snapshot = await deps.streamEngine.getMetrics();
        } catch {
            if (
                !stopped &&
                streamGeneration === myGeneration &&
                computeOverlayPhase(
                    mode,
                    Math.max(0, deps.now() - startedAtMs)
                ) !== 'hidden'
            ) {
                scheduleNext();
            }

            return;
        }

        if (stopped || streamGeneration !== myGeneration) {
            return;
        }

        const model = buildOverlayViewModel(
            mode,
            snapshot,
            Math.max(0, deps.now() - startedAtMs)
        );

        deps.overlay.render(model);

        if (model.phase !== 'hidden') {
            scheduleNext();
        }
    };
    const stopStream = (restoreUi: boolean): void => {
        streamGeneration += 1;
        activeSessionId = null;
        boundSenderId = null;
        stopOverlay();

        try {
            deps.streamEngine.stop();
        } catch {
            // Ensure UI restoration and lifecycle teardown still proceed.
        }

        if (restoreUi && !stopped) {
            deps.renderer.setHidden(false);

            if (probing === null) {
                restoreIdlePhase();
            }
        }
    };
    const shutdown = (): void => {
        if (stopped) {
            return;
        }

        stopped = true;
        cachedReport = null;
        cancelLeave();
        stopStream(false);
        probeCancel?.cancel();
        probeCancel = null;
        probing = null;

        const pending = cleanups.splice(0).reverse();

        for (const cleanup of pending) {
            try {
                cleanup();
            } catch {
                continue;
            }
        }
    };
    const stopApplication = (): void => {
        if (stopped) {
            return;
        }

        shutdown();
        deps.castRuntime.stopApplication();
    };
    const applyPresence = (action: PresenceAction): void => {
        cancelLeave();

        if (action === 'close-now') {
            stopApplication();
        } else if (action === 'close-after-grace') {
            leaveTimer = deps.timers.schedule(stopApplication, SENDER_GRACE_MS);
        }
    };
    const startProbe = (): Promise<CapabilityReport> => {
        const controller = createProbeCancelController();

        probeCancel = controller;

        return (async (): Promise<CapabilityReport> => {
            await Promise.resolve();

            if (isStopped()) {
                throw new Error('receiver stopped');
            }

            try {
                showPhase('probing', 'Probing this device');
                deps.renderer.clearRows();

                const report = await deps.runProbe((name, outcome) => {
                    if (!isStopped()) {
                        deps.renderer.addRow(name, summarizeOutcome(outcome));
                    }
                }, controller.signal);

                if (
                    !isStopped() &&
                    Object.values(report.sections).every(
                        (outcome) => outcome.ok
                    )
                ) {
                    cachedReport = report;
                }

                return report;
            } finally {
                probing = null;
                probeCancel = null;

                if (!isStopped()) {
                    if (activeSessionId !== null) {
                        showPhase('streaming', 'Streaming');
                    } else {
                        restoreIdlePhase();
                    }
                }
            }
        })();
    };
    const answerProbe = async (
        senderId: string,
        requestId: string | null
    ): Promise<void> => {
        if (cachedReport !== null) {
            reply(senderId, {
                report: cachedReport,
                requestId,
                type: 'CAPABILITIES'
            });

            return;
        }

        if (probeWaiters >= MAX_PROBE_WAITERS) {
            reply(senderId, {
                message: 'too many pending probe requests',
                requestId,
                type: 'ERROR'
            });

            return;
        }

        probeWaiters += 1;

        const run = probing ?? startProbe();

        probing = run;

        let message: OutgoingMessage;

        try {
            const report = await run;

            message = { report, requestId, type: 'CAPABILITIES' };
        } catch (error) {
            message = {
                message: describeError(error),
                requestId,
                type: 'ERROR'
            };
        } finally {
            probeWaiters -= 1;
        }

        if (stopped) {
            return;
        }

        reply(senderId, message);
    };
    const refuseNonOwner = (
        senderId: string,
        requestId: string | null
    ): boolean => {
        if (boundSenderId !== null && boundSenderId !== senderId) {
            reply(senderId, {
                message: 'stream is owned by another sender',
                requestId,
                type: 'ERROR'
            });

            return true;
        }

        return false;
    };
    const handleStreamStart = async (
        senderId: string,
        command: StreamStartCommand
    ): Promise<void> => {
        if (refuseNonOwner(senderId, command.requestId)) {
            return;
        }

        streamGeneration += 1;

        const myGeneration = streamGeneration;
        const sessionId = `s-${myGeneration}`;

        boundSenderId = senderId;
        activeSessionId = sessionId;
        stopOverlay();
        deps.renderer.setHidden(false);
        showPhase('streaming', 'Starting stream');

        try {
            const offer = await deps.streamEngine.start({
                audio: command.audio,
                audioRender: command.audioRender,
                dcAudio: command.dcAudio,
                hintMs: command.hintMs,
                mode: command.mode,
                onIceCandidate: (ice): void => {
                    if (stopped || streamGeneration !== myGeneration) {
                        return;
                    }

                    reply(senderId, ice);
                },
                onKeyframeRequest: (keyframe): void => {
                    if (stopped || streamGeneration !== myGeneration) {
                        return;
                    }

                    reply(senderId, keyframe);
                },
                onRendering: (): void => {
                    if (stopped || streamGeneration !== myGeneration) {
                        return;
                    }

                    deps.renderer.setHidden(true);

                    if (command.overlay !== 'off') {
                        stopOverlay();
                        void refreshOverlay(
                            myGeneration,
                            command.overlay,
                            deps.now()
                        );
                    }
                },
                present: command.present,
                render: command.render,
                sessionId,
                unorderedVideo: command.unorderedVideo,
                videoSyncDelayMs: command.videoSyncDelayMs
            });

            if (stopped || streamGeneration !== myGeneration) {
                return;
            }

            reply(senderId, {
                requestId: command.requestId,
                sdp: offer.sdp,
                sessionId: offer.sessionId,
                type: 'STREAM_OFFER'
            });
        } catch (error) {
            if (stopped || streamGeneration !== myGeneration) {
                return;
            }

            stopStream(true);
            reply(senderId, {
                message: describeError(error),
                requestId: command.requestId,
                type: 'ERROR'
            });
        }
    };
    const handleStreamAnswer = async (
        senderId: string,
        command: StreamAnswerCommand
    ): Promise<void> => {
        if (refuseNonOwner(senderId, command.requestId)) {
            return;
        }

        if (activeSessionId === null || activeSessionId !== command.sessionId) {
            reply(senderId, {
                message: 'unknown or inactive stream session',
                requestId: command.requestId,
                type: 'ERROR'
            });

            return;
        }

        const myGeneration = streamGeneration;

        try {
            await deps.streamEngine.applyAnswer(command.sessionId, command.sdp);

            if (stopped || streamGeneration !== myGeneration) {
                return;
            }

            reply(senderId, {
                requestId: command.requestId,
                sessionId: command.sessionId,
                type: 'STREAM_ACK'
            });
        } catch (error) {
            if (stopped || streamGeneration !== myGeneration) {
                return;
            }

            reply(senderId, {
                message: describeError(error),
                requestId: command.requestId,
                type: 'ERROR'
            });
        }
    };
    const handleStreamIce = async (
        senderId: string,
        command: StreamIceCommand
    ): Promise<void> => {
        if (refuseNonOwner(senderId, command.requestId)) {
            return;
        }

        if (activeSessionId === null || activeSessionId !== command.sessionId) {
            reply(senderId, {
                message: 'unknown or inactive stream session',
                requestId: command.requestId,
                type: 'ERROR'
            });

            return;
        }

        const myGeneration = streamGeneration;

        try {
            await deps.streamEngine.addIceCandidate(command.sessionId, {
                candidate: command.candidate,
                sdpMid: command.sdpMid,
                sdpMLineIndex: command.sdpMLineIndex
            });

            if (
                stopped ||
                streamGeneration !== myGeneration ||
                command.requestId === null
            ) {
                return;
            }

            reply(senderId, {
                requestId: command.requestId,
                sessionId: command.sessionId,
                type: 'STREAM_ACK'
            });
        } catch (error) {
            if (stopped || streamGeneration !== myGeneration) {
                return;
            }

            reply(senderId, {
                message: describeError(error),
                requestId: command.requestId,
                type: 'ERROR'
            });
        }
    };
    const handleStreamStats = async (
        senderId: string,
        requestId: string | null
    ): Promise<void> => {
        try {
            const snapshot = await deps.streamEngine.getMetrics();

            if (stopped) {
                return;
            }

            reply(senderId, {
                metrics: snapshot.metrics,
                mode: snapshot.mode,
                requestId,
                sessionId: snapshot.sessionId,
                state: snapshot.state,
                type: 'STREAM_METRICS'
            });
        } catch (error) {
            if (stopped) {
                return;
            }

            reply(senderId, {
                message: describeError(error),
                requestId,
                type: 'ERROR'
            });
        }
    };
    const handleStreamSyncDelay = (
        senderId: string,
        command: StreamSyncDelayCommand
    ): void => {
        if (refuseNonOwner(senderId, command.requestId)) {
            return;
        }

        if (activeSessionId === null) {
            reply(senderId, {
                message: 'unknown or inactive stream session',
                requestId: command.requestId,
                type: 'ERROR'
            });

            return;
        }

        try {
            deps.streamEngine.setSyncDelay(command.videoSyncDelayMs);
            reply(senderId, {
                requestId: command.requestId,
                sessionId: activeSessionId,
                type: 'STREAM_ACK'
            });
        } catch (error) {
            reply(senderId, {
                message: describeError(error),
                requestId: command.requestId,
                type: 'ERROR'
            });
        }
    };
    const handleStreamStop = (
        senderId: string,
        requestId: string | null
    ): void => {
        if (refuseNonOwner(senderId, requestId)) {
            return;
        }

        stopStream(true);
        reply(senderId, {
            phase: ready ? 'ready' : 'starting',
            requestId,
            type: 'STATUS',
            version: deps.version
        });
    };
    const onMessage = (message: CastCustomMessage): void => {
        if (stopped) {
            return;
        }

        const parsed = parseCommand(message.data);

        if (!parsed.ok) {
            reply(message.senderId, {
                message: parsed.error,
                requestId: parsed.requestId,
                type: 'ERROR'
            });

            return;
        }

        const { command } = parsed;

        switch (command.type) {
            case 'PING':
                reply(message.senderId, {
                    phase:
                        probing !== null
                            ? 'probing'
                            : activeSessionId !== null
                              ? 'streaming'
                              : phase,
                    requestId: command.requestId,
                    type: 'STATUS',
                    version: deps.version
                });
                break;
            case 'PROBE':
                void answerProbe(message.senderId, command.requestId);
                break;
            case 'STOP':
                stopApplication();
                break;
            case 'STREAM_START':
                void handleStreamStart(message.senderId, command);
                break;
            case 'STREAM_ANSWER':
                void handleStreamAnswer(message.senderId, command);
                break;
            case 'STREAM_ICE':
                void handleStreamIce(message.senderId, command);
                break;
            case 'STREAM_STATS':
                void handleStreamStats(message.senderId, command.requestId);
                break;
            case 'STREAM_STOP':
                handleStreamStop(message.senderId, command.requestId);
                break;
            case 'STREAM_SYNC_DELAY':
                handleStreamSyncDelay(message.senderId, command);
                break;
        }
    };

    return Object.freeze({
        shutdown,
        start: (): void => {
            if (started || stopped) {
                return;
            }

            started = true;
            deps.renderer.setVersion(`Dish Cast receiver ${deps.version}`);
            showPhase('starting', 'Starting');

            try {
                cleanups.push(
                    deps.castRuntime.subscribeSystemEvents({
                        onReady: (senders: number): void => {
                            if (stopped) {
                                return;
                            }

                            ready = true;

                            if (probing === null && activeSessionId === null) {
                                showPhase('ready', 'Ready');
                            }

                            applyPresence(decideAtReady(senders));
                        },
                        onSenderConnected: (): void => {
                            if (stopped) {
                                return;
                            }

                            cancelLeave();
                        },
                        onSenderDisconnected: (event): void => {
                            if (stopped) {
                                return;
                            }

                            if (
                                boundSenderId !== null &&
                                (event.senderId === boundSenderId ||
                                    event.remainingSenders === 0)
                            ) {
                                stopStream(true);
                            }

                            applyPresence(
                                decideWhenSenderLeaves(
                                    event.remainingSenders,
                                    event.reason
                                )
                            );
                        },
                        onShutdown: shutdown
                    })
                );
                cleanups.push(
                    deps.castRuntime.addCustomMessageListener(
                        DISH_NAMESPACE,
                        onMessage
                    )
                );
                deps.castRuntime.start(DISH_NAMESPACE);
            } catch (error) {
                shutdown();
                throw error;
            }
        }
    });
}
