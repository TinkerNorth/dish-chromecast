import type { CastCustomMessage, CastRuntimePort } from '../cast/types';
import {
    NORTHERN_LIGHT_NAMESPACE,
    parseCommand,
    type OutgoingMessage,
    type ReceiverPhase
} from '../domain/protocol';
import { describeError, type CapabilityReport } from '../domain/report';
import {
    decideAtReady,
    decideWhenSenderLeaves,
    SENDER_GRACE_MS,
    type PresenceAction
} from '../domain/senderPresence';
import {
    createProbeCancelController,
    type ProbeRunner
} from '../probe/runProbe';
import { summarizeOutcome } from '../probe/summary';
import type { ScreenRenderer } from '../ui/screen';

export type { ProbeRunner };

export const MAX_PROBE_WAITERS = 16;

export interface TimerPort {
    readonly clear: (id: number) => void;
    readonly schedule: (callback: () => void, ms: number) => number;
}

export interface ReceiverDependencies {
    readonly castRuntime: CastRuntimePort;
    readonly renderer: ScreenRenderer;
    readonly runProbe: ProbeRunner;
    readonly timers: TimerPort;
    readonly version: string;
}

export interface Receiver {
    readonly shutdown: () => void;
    readonly start: () => void;
}

/**
 * Create the Cast receiver: it answers the Northern Light namespace, shares one
 * cancellable probe run across overlapping requests, bounds pending probe
 * waiters and closes once its senders are gone.
 * @param deps - Cast runtime, screen, probe runner, timers and version.
 * @returns Frozen Receiver.
 */
export function createReceiver(deps: ReceiverDependencies): Receiver {
    const cleanups: (() => void)[] = [];
    let leaveTimer: number | null = null;
    let phase: ReceiverPhase = 'starting';
    let probeCancel: ReturnType<typeof createProbeCancelController> | null =
        null;
    let probeWaiters = 0;
    let probing: Promise<CapabilityReport> | null = null;
    let ready = false;
    let started = false;
    let stopped = false;

    const isStopped = (): boolean => stopped;
    const showPhase = (next: ReceiverPhase, statusText: string): void => {
        phase = next;
        deps.renderer.setStatus(statusText);
    };
    const reply = (senderId: string, message: OutgoingMessage): void => {
        try {
            deps.castRuntime.sendCustomMessage(
                NORTHERN_LIGHT_NAMESPACE,
                senderId,
                Object.freeze(message)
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
    const shutdown = (): void => {
        if (stopped) {
            return;
        }

        stopped = true;
        cancelLeave();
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

                return await deps.runProbe((name, outcome) => {
                    if (!isStopped()) {
                        deps.renderer.addRow(name, summarizeOutcome(outcome));
                    }
                }, controller.signal);
            } finally {
                probing = null;
                probeCancel = null;

                if (!isStopped()) {
                    if (ready) {
                        showPhase('ready', 'Ready');
                    } else {
                        showPhase('starting', 'Starting');
                    }
                }
            }
        })();
    };
    const answerProbe = async (
        senderId: string,
        requestId: string | null
    ): Promise<void> => {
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

        const { requestId, type } = parsed.command;

        if (type === 'PING') {
            reply(message.senderId, {
                phase: probing !== null ? 'probing' : phase,
                requestId,
                type: 'STATUS',
                version: deps.version
            });
        } else if (type === 'PROBE') {
            void answerProbe(message.senderId, requestId);
        } else {
            stopApplication();
        }
    };

    return Object.freeze({
        shutdown,
        start: (): void => {
            if (started || stopped) {
                return;
            }

            started = true;
            deps.renderer.setVersion(
                `Northern Light Cast receiver ${deps.version}`
            );
            showPhase('starting', 'Starting');

            try {
                cleanups.push(
                    deps.castRuntime.subscribeSystemEvents({
                        onReady: (senders: number): void => {
                            if (stopped) {
                                return;
                            }

                            ready = true;

                            if (probing === null) {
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
                        NORTHERN_LIGHT_NAMESPACE,
                        onMessage
                    )
                );
                deps.castRuntime.start(NORTHERN_LIGHT_NAMESPACE);
            } catch (error) {
                shutdown();
                throw error;
            }
        }
    });
}
