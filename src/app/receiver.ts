import type { CastCustomMessage, CastRuntimePort } from '../cast/types';
import {
    parseCommand,
    SATELLITE_NAMESPACE,
    type OutgoingMessage,
    type ReceiverPhase
} from '../domain/protocol';
import {
    describeError,
    type CapabilityReport,
    type SectionName,
    type SectionOutcome
} from '../domain/report';
import {
    decideAtReady,
    decideWhenSenderLeaves,
    SENDER_GRACE_MS,
    type PresenceAction
} from '../domain/senderPresence';
import { summarizeOutcome } from '../probe/summary';
import type { ScreenRenderer } from '../ui/screen';

export interface TimerPort {
    readonly clear: (id: number) => void;
    readonly schedule: (callback: () => void, ms: number) => number;
}

export type ProbeRunner = (
    onSection: (name: SectionName, outcome: SectionOutcome) => void
) => Promise<CapabilityReport>;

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
 * Create the Cast receiver: it answers the Satellite namespace, probes the
 * device on request and closes once its senders are gone.
 * @param deps - Cast runtime, screen, probe runner, timers and version.
 * @returns Frozen Receiver.
 */
export function createReceiver(deps: ReceiverDependencies): Receiver {
    const cleanups: (() => void)[] = [];
    let phase: ReceiverPhase = 'starting';
    let probing: Promise<CapabilityReport> | null = null;
    let leaveTimer: number | null = null;
    let stopped = false;

    const showPhase = (next: ReceiverPhase, statusText: string): void => {
        phase = next;
        deps.renderer.setStatus(statusText);
    };
    const reply = (senderId: string, message: OutgoingMessage): void => {
        deps.castRuntime.sendCustomMessage(
            SATELLITE_NAMESPACE,
            senderId,
            message
        );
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

        for (const cleanup of cleanups.reverse()) {
            cleanup();
        }

        cleanups.length = 0;
    };
    const stopApplication = (): void => {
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
    const startProbe = async (): Promise<CapabilityReport> => {
        showPhase('probing', 'Probing this device');
        deps.renderer.clearRows();

        try {
            return await deps.runProbe((name, outcome) => {
                deps.renderer.addRow(name, summarizeOutcome(outcome));
            });
        } finally {
            probing = null;
            showPhase('ready', 'Ready');
        }
    };
    const answerProbe = async (
        senderId: string,
        requestId: string | null
    ): Promise<void> => {
        probing ??= startProbe();

        try {
            const report = await probing;

            reply(senderId, { report, requestId, type: 'CAPABILITIES' });
        } catch (error) {
            reply(senderId, {
                message: describeError(error),
                requestId,
                type: 'ERROR'
            });
        }
    };
    const onMessage = (message: CastCustomMessage): void => {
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
                phase,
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
            deps.renderer.setVersion(`Satellite Cast receiver ${deps.version}`);
            showPhase('starting', 'Starting');
            cleanups.push(
                deps.castRuntime.subscribeSystemEvents({
                    onReady: (senders: number): void => {
                        showPhase('ready', 'Ready');
                        applyPresence(decideAtReady(senders));
                    },
                    onSenderConnected: cancelLeave,
                    onSenderDisconnected: (event): void => {
                        applyPresence(
                            decideWhenSenderLeaves(
                                event.remainingSenders,
                                event.reason
                            )
                        );
                    },
                    onShutdown: shutdown
                }),
                deps.castRuntime.addCustomMessageListener(
                    SATELLITE_NAMESPACE,
                    onMessage
                )
            );
            deps.castRuntime.start(SATELLITE_NAMESPACE);
        }
    });
}
