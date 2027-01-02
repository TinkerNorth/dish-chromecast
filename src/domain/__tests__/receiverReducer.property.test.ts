import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import type {
    IncomingCommand,
    StreamHealth,
    StreamNoticeKind,
    StreamOverlayMode
} from '../protocol';
import { reduceReceiver } from '../receiverReducer';
import {
    INITIAL_RECEIVER_STATE,
    MAX_PROBE_WAITERS,
    type ReceiverEffect,
    type ReceiverEvent,
    type ReceiverState,
    type TimerName
} from '../receiverState';
import {
    deriveApplicationState,
    deriveScreenView,
    deriveStatus
} from '../receiverView';
import type { CapabilityReport } from '../report';
import type { DisconnectKind } from '../senderPresence';
import { STREAM_LANGUAGES } from '../streamWords';
import { chooseScreenWords } from '../words';
import { HEALTHY_REPORT, START_COMMAND } from './receiverMachine.helpers';

const SEED = 0x4449_5348;
const NUM_RUNS = Number(process.env['FAST_CHECK_RUNS'] ?? 200);
const FC_OPTS: fc.Parameters<unknown> = {
    endOnFailure: true,
    numRuns: Number.isFinite(NUM_RUNS) && NUM_RUNS > 0 ? NUM_RUNS : 200,
    seed: SEED
};

const EN_WORDS = chooseScreenWords(['en']);
const EN_STREAM_WORDS = STREAM_LANGUAGES.en;

const UNHEALTHY_REPORT: CapabilityReport = Object.freeze({
    ...HEALTHY_REPORT,
    sections: {
        ...HEALTHY_REPORT.sections,
        webGl: { error: 'context lost', ok: false as const }
    }
});

interface MachineModel {
    readonly activeTimers: Set<TimerName>;
    castReadyFired: boolean;
    closed: boolean;
    hasSession: boolean;
    maxGeneration: number;
    probeRunning: boolean;
}

interface MachineReal {
    state: ReceiverState;
}

type ReducerCommand = fc.Command<MachineModel, MachineReal>;

/**
 * Apply one event to the real reducer, update the timer/lifecycle model, and
 * verify every state, timer, immutability and projection invariant.
 * @param model - Reference tracking model.
 * @param real - Live reducer state holder.
 * @param event - Event to dispatch.
 * @returns Emitted effects for caller-specific checks.
 */
function stepAndAssert(
    model: MachineModel,
    real: MachineReal,
    event: ReceiverEvent
): readonly ReceiverEffect[] {
    const prev = real.state;
    const result = reduceReceiver(prev, event);
    const { effects, state } = result;

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(effects)).toBe(true);
    expect(state.generation).toBeGreaterThanOrEqual(prev.generation);
    expect(state.generation).toBeGreaterThanOrEqual(model.maxGeneration);
    model.maxGeneration = state.generation;

    if (prev.lifecycle === 'stopped') {
        expect(state).toBe(prev);
        expect(effects).toEqual([]);
        expect(model.activeTimers.size).toBe(0);

        return effects;
    }

    for (const effect of effects) {
        if (effect.type === 'ArmTimer') {
            expect(effect.delayMs).toBeGreaterThan(0);
            model.activeTimers.add(effect.timer);
        } else if (effect.type === 'ClearTimer') {
            model.activeTimers.delete(effect.timer);
        } else if (effect.type === 'StartProbe') {
            expect(model.probeRunning).toBe(false);
            model.probeRunning = true;
        } else if (effect.type === 'CancelProbe') {
            expect(model.probeRunning).toBe(true);
            model.probeRunning = false;
        } else if (effect.type === 'StopApplication') {
            expect(model.closed).toBe(false);
            model.closed = true;
        }
    }

    if (state.probe === 'idle') {
        model.probeRunning = false;
    }

    model.hasSession = state.session !== null;
    real.state = state;

    if (model.closed) {
        expect(state.lifecycle).toBe('stopped');
    }

    // Probe invariants.
    expect(state.probeWaiters.length).toBeLessThanOrEqual(MAX_PROBE_WAITERS);
    expect(state.probe === 'idle').toBe(state.probeWaiters.length === 0);

    // Session & failure mutual exclusion and timer invariants.
    if (state.lifecycle === 'stopped') {
        if (event.type !== 'ShutdownRequested') {
            expect(model.closed).toBe(true);
        }

        expect(state.session).toBeNull();
        expect(state.cachedReport).toBeNull();
        expect(state.probe).toBe('idle');
        expect(state.notice).toBeNull();
        expect(model.activeTimers.size).toBe(0);
    } else if (state.session !== null) {
        expect(state.streamFailure).toBeNull();
        expect(state.session.generation).toBe(state.generation);
        expect(state.session.sessionId).toBe(`s-${String(state.generation)}`);
        expect(model.activeTimers.has('leave')).toBe(false);
        expect(model.activeTimers.has('start')).toBe(
            state.session.stage === 'starting'
        );
        expect(model.activeTimers.has('stall')).toBe(
            state.session.stage === 'stalled'
        );
        expect(model.activeTimers.has('notice')).toBe(state.notice !== null);

        if (
            event.type === 'CommandReceived' &&
            event.command.type === 'STREAM_START' &&
            state.generation > prev.generation
        ) {
            expect(state.probe).toBe('idle');
        }

        if (state.notice !== null) {
            expect(state.session.stage).toBe('live');
        }
    } else {
        expect(state.notice).toBeNull();
        expect(model.activeTimers.has('start')).toBe(false);
        expect(model.activeTimers.has('stall')).toBe(false);
        expect(model.activeTimers.has('notice')).toBe(false);

        if (state.streamFailure !== null) {
            expect(model.activeTimers.has('leave')).toBe(true);
        }
    }

    // Pure view projections must stay total and obey phase priority.
    const status = deriveStatus(state);
    const view = deriveScreenView(state, EN_WORDS, EN_STREAM_WORDS);
    const appState = deriveApplicationState(state, EN_WORDS, EN_STREAM_WORDS);

    expect(typeof appState).toBe('string');
    expect(typeof view.status).toBe('string');

    if (state.session !== null) {
        expect(status.phase).toBe('streaming');
        expect(view.hidden).toBe(state.session.stage !== 'starting');
    } else if (state.probe !== 'idle') {
        expect(status.phase).toBe('probing');
        expect(view.hidden).toBe(false);
    } else {
        expect(view.hidden).toBe(false);
    }

    return effects;
}

/** Dispatch a direct lifecycle/system event. */
class SystemEventCommand implements ReducerCommand {
    private readonly event: ReceiverEvent;

    public constructor(event: ReceiverEvent) {
        this.event = event;
    }

    public check(model: Readonly<MachineModel>): boolean {
        if (this.event.type === 'CastReady') {
            if (model.castReadyFired) {
                return false;
            }

            if (model.hasSession && this.event.senders === 0) {
                return false;
            }
        }

        return true;
    }

    public run(model: MachineModel, real: MachineReal): void {
        if (this.event.type === 'CastReady') {
            model.castReadyFired = true;
        }

        stepAndAssert(model, real, this.event);
    }

    public toString(): string {
        if (this.event.type === 'CastReady') {
            return `Event(CastReady:${String(this.event.senders)})`;
        }

        return `Event(${this.event.type})`;
    }
}

/** Dispatch a parsed sender command (choosing active or bogus sessionId). */
class SenderCommand implements ReducerCommand {
    private readonly build: (sessionId: string) => IncomingCommand;
    private readonly label: string;
    private readonly senderId: string;
    private readonly useActiveSession: boolean;

    public constructor(
        senderId: string,
        build: (sessionId: string) => IncomingCommand,
        useActiveSession: boolean,
        label: string
    ) {
        this.senderId = senderId;
        this.build = build;
        this.useActiveSession = useActiveSession;
        this.label = label;
    }

    public check(): boolean {
        return true;
    }

    public run(model: MachineModel, real: MachineReal): void {
        const sessionId =
            this.useActiveSession && real.state.session !== null
                ? real.state.session.sessionId
                : 's-99999';
        const prev = real.state;
        const command = this.build(sessionId);
        const effects = stepAndAssert(model, real, {
            command,
            senderId: this.senderId,
            type: 'CommandReceived'
        });

        if (
            prev.lifecycle !== 'stopped' &&
            prev.session !== null &&
            prev.session.ownerId !== this.senderId &&
            command.type !== 'PING'
        ) {
            expect(real.state).toBe(prev);
            expect(effects).toEqual([
                {
                    message: {
                        code: 'not-owner',
                        message: 'not owner',
                        requestId: command.requestId,
                        type: 'ERROR'
                    },
                    senderId: this.senderId,
                    type: 'Send'
                }
            ]);
        }
    }

    public toString(): string {
        return `Cmd(${this.senderId}:${this.label})`;
    }
}

type GenerationTarget = 'current' | 'future' | 'past';

/** Dispatch a generation-stamped stream event (active, retired past, or future generation). */
class StreamWorkCommand implements ReducerCommand {
    private readonly genTarget: GenerationTarget;
    private readonly health: StreamHealth;
    private readonly kind:
        'health' | 'rendering' | 'stall-timeout' | 'start-failed';
    private readonly unsupported: boolean;

    public constructor(
        kind: 'health' | 'rendering' | 'stall-timeout' | 'start-failed',
        genTarget: GenerationTarget,
        health: StreamHealth,
        unsupported: boolean
    ) {
        this.kind = kind;
        this.genTarget = genTarget;
        this.health = health;
        this.unsupported = unsupported;
    }

    public check(): boolean {
        return true;
    }

    public run(model: MachineModel, real: MachineReal): void {
        const prev = real.state;
        let generation: number;

        if (this.genTarget === 'current') {
            generation = prev.generation;
        } else if (this.genTarget === 'past' && prev.generation > 0) {
            generation = prev.generation - 1;
        } else {
            generation = prev.generation + 100;
        }

        let event: ReceiverEvent;

        switch (this.kind) {
            case 'rendering':
                event = { generation, type: 'StreamRendering' };
                break;
            case 'health':
                event = {
                    generation,
                    health: this.health,
                    type: 'StreamHealthChanged'
                };
                break;
            case 'stall-timeout':
                event = { generation, type: 'StreamStallTimedOut' };
                break;
            case 'start-failed':
                event = {
                    generation,
                    message: 'engine failed',
                    requestId: 'req-fail',
                    type: 'StreamStartFailed',
                    unsupported: this.unsupported
                };
                break;
        }

        const effects = stepAndAssert(model, real, event);

        if (prev.lifecycle !== 'stopped' && this.genTarget !== 'current') {
            expect(real.state).toBe(prev);
            expect(effects).toEqual([]);
        }
    }

    public toString(): string {
        return `Work(${this.kind}, gen=${this.genTarget})`;
    }
}

/** Fire a currently armed timer (matching the coordinator's timer semantics). */
class FireTimerCommand implements ReducerCommand {
    private readonly timer: TimerName;

    public constructor(timer: TimerName) {
        this.timer = timer;
    }

    public check(model: Readonly<MachineModel>): boolean {
        return model.activeTimers.has(this.timer);
    }

    public run(model: MachineModel, real: MachineReal): void {
        model.activeTimers.delete(this.timer);

        let event: ReceiverEvent;

        switch (this.timer) {
            case 'leave':
                event = { type: 'LeaveGraceElapsed' };
                break;
            case 'notice':
                event = { type: 'StreamNoticeExpired' };
                break;
            case 'start':
                event = { type: 'StreamStartTimedOut' };
                break;
            case 'stall':
                event = {
                    generation: real.state.generation,
                    type: 'StreamStallTimedOut'
                };
                break;
        }

        stepAndAssert(model, real, event);
    }

    public toString(): string {
        return `FireTimer(${this.timer})`;
    }
}

const SENDER_ARB = fc.constantFrom('s1', 's2', 's3');
const OVERLAY_ARB = fc.constantFrom<StreamOverlayMode>(
    'off',
    'intro',
    'pinned'
);
const NOTICE_KIND_ARB = fc.constantFrom<StreamNoticeKind>(
    'audio-phone',
    'audio-tv',
    'controller',
    'viewer-joined',
    'viewer-left'
);
const HEALTH_ARB = fc.constantFrom<StreamHealth>(
    'live',
    'stalled',
    'connection-failed',
    'decoder-failed',
    'unsupported'
);
const DISCONNECT_ARB = fc.constantFrom<DisconnectKind>('requested', 'other');

/**
 * Build the fast-check arbitrary over all receiver state-machine commands.
 * @returns Arbitrary command sequence for fc.modelRun.
 */
function receiverCommandsArb(): fc.Arbitrary<
    Iterable<fc.Command<MachineModel, MachineReal>>
> {
    return fc.commands(
        [
            fc.constant(new SystemEventCommand({ type: 'Started' })),
            fc
                .integer({ max: 3, min: 0 })
                .map(
                    (senders) =>
                        new SystemEventCommand({ senders, type: 'CastReady' })
                ),
            fc.constant(new SystemEventCommand({ type: 'SenderConnected' })),
            fc
                .tuple(
                    fc.option(SENDER_ARB, { nil: null }),
                    fc.integer({ max: 2, min: 0 }),
                    DISCONNECT_ARB
                )
                .map(
                    ([senderId, remainingSenders, reason]) =>
                        new SystemEventCommand({
                            reason,
                            remainingSenders,
                            senderId,
                            type: 'SenderDisconnected'
                        })
                ),
            fc.boolean().map(
                (healthy) =>
                    new SystemEventCommand({
                        report: healthy ? HEALTHY_REPORT : UNHEALTHY_REPORT,
                        type: 'ProbeSucceeded'
                    })
            ),
            fc.constant(
                new SystemEventCommand({
                    message: 'probe failed',
                    type: 'ProbeFailed'
                })
            ),
            fc.tuple(SENDER_ARB, fc.constantFrom('req-1', null)).map(
                ([senderId, requestId]) =>
                    new SystemEventCommand({
                        error: 'bad payload',
                        requestId,
                        senderId,
                        type: 'CommandRejected'
                    })
            ),
            fc.tuple(SENDER_ARB, OVERLAY_ARB, fc.boolean()).map(
                ([senderId, overlay, hdr10]) =>
                    new SenderCommand(
                        senderId,
                        () => ({
                            ...START_COMMAND,
                            hdr10,
                            overlay,
                            requestId: 'r-start'
                        }),
                        true,
                        'STREAM_START'
                    )
            ),
            fc.tuple(SENDER_ARB, fc.boolean()).map(
                ([senderId, useActive]) =>
                    new SenderCommand(
                        senderId,
                        (sessionId) => ({
                            requestId: 'r-ans',
                            sdp: 'v=0',
                            sessionId,
                            type: 'STREAM_ANSWER'
                        }),
                        useActive,
                        'STREAM_ANSWER'
                    )
            ),
            fc.tuple(SENDER_ARB, fc.boolean()).map(
                ([senderId, useActive]) =>
                    new SenderCommand(
                        senderId,
                        (sessionId) => ({
                            candidate: 'candidate:1',
                            requestId: 'r-ice',
                            sdpMid: '0',
                            sdpMLineIndex: 0,
                            sessionId,
                            type: 'STREAM_ICE'
                        }),
                        useActive,
                        'STREAM_ICE'
                    )
            ),
            fc.tuple(SENDER_ARB, OVERLAY_ARB).map(
                ([senderId, overlay]) =>
                    new SenderCommand(
                        senderId,
                        () => ({
                            overlay,
                            requestId: 'r-ov',
                            type: 'STREAM_OVERLAY'
                        }),
                        true,
                        'STREAM_OVERLAY'
                    )
            ),
            fc
                .tuple(
                    SENDER_ARB,
                    NOTICE_KIND_ARB,
                    fc.integer({ max: 4, min: 1 })
                )
                .map(
                    ([senderId, kind, viewerCount]) =>
                        new SenderCommand(
                            senderId,
                            () => ({
                                kind,
                                label: kind === 'controller' ? 'Pad' : null,
                                requestId: 'r-notice',
                                type: 'STREAM_NOTICE',
                                viewerCount
                            }),
                            true,
                            'STREAM_NOTICE'
                        )
                ),
            fc.tuple(SENDER_ARB, fc.integer({ max: 500, min: 0 })).map(
                ([senderId, videoSyncDelayMs]) =>
                    new SenderCommand(
                        senderId,
                        () => ({
                            requestId: 'r-sync',
                            type: 'STREAM_SYNC_DELAY',
                            videoSyncDelayMs
                        }),
                        true,
                        'STREAM_SYNC_DELAY'
                    )
            ),
            SENDER_ARB.map(
                (senderId) =>
                    new SenderCommand(
                        senderId,
                        () => ({ requestId: 'r-stop', type: 'STREAM_STOP' }),
                        true,
                        'STREAM_STOP'
                    )
            ),
            SENDER_ARB.map(
                (senderId) =>
                    new SenderCommand(
                        senderId,
                        () => ({ requestId: 'r-stats', type: 'STREAM_STATS' }),
                        true,
                        'STREAM_STATS'
                    )
            ),
            SENDER_ARB.map(
                (senderId) =>
                    new SenderCommand(
                        senderId,
                        () => ({ requestId: 'r-probe', type: 'PROBE' }),
                        true,
                        'PROBE'
                    )
            ),
            SENDER_ARB.map(
                (senderId) =>
                    new SenderCommand(
                        senderId,
                        () => ({ requestId: 'r-ping', type: 'PING' }),
                        true,
                        'PING'
                    )
            ),
            fc
                .tuple(
                    SENDER_ARB,
                    fc.constantFrom<'failed' | null>('failed', null)
                )
                .map(
                    ([senderId, reason]) =>
                        new SenderCommand(
                            senderId,
                            () => ({
                                reason,
                                requestId: 'r-quit',
                                type: 'STOP'
                            }),
                            true,
                            'STOP'
                        )
                ),
            SENDER_ARB.map(
                (senderId) =>
                    new SenderCommand(
                        senderId,
                        () => ({
                            app: Object.freeze({
                                accent: '#123456',
                                artDataUrl: null,
                                badge: 'Gaming PC',
                                monogram: 'GA',
                                subtitle: null,
                                title: 'Game'
                            }),
                            requestId: 'r-app',
                            type: 'APP_PREPARE'
                        }),
                        true,
                        'APP_PREPARE'
                    )
            ),
            fc
                .tuple(
                    fc.constantFrom<
                        | 'health'
                        | 'rendering'
                        | 'stall-timeout'
                        | 'start-failed'
                    >('rendering', 'health', 'stall-timeout', 'start-failed'),
                    fc.constantFrom<GenerationTarget>(
                        'current',
                        'past',
                        'future'
                    ),
                    HEALTH_ARB,
                    fc.boolean()
                )
                .map(
                    ([kind, genTarget, health, unsupported]) =>
                        new StreamWorkCommand(
                            kind,
                            genTarget,
                            health,
                            unsupported
                        )
                ),
            fc
                .constantFrom<TimerName>('leave', 'notice', 'stall', 'start')
                .map((timer) => new FireTimerCommand(timer)),
            fc.constant(new SystemEventCommand({ type: 'ShutdownRequested' }))
        ],
        { maxCommands: 60 }
    );
}

describe('reduceReceiver stateful property model', () => {
    test('preserves lifecycle, ownership, timer, probe-cap and stopped-absorption invariants over arbitrary event sequences', async () => {
        await fc.assert(
            fc.property(receiverCommandsArb(), (commands) => {
                const setup = (): {
                    readonly model: MachineModel;
                    readonly real: MachineReal;
                } => ({
                    model: {
                        activeTimers: new Set<TimerName>(),
                        castReadyFired: false,
                        closed: false,
                        hasSession: false,
                        maxGeneration: 0,
                        probeRunning: false
                    },
                    real: { state: INITIAL_RECEIVER_STATE }
                });

                fc.modelRun(setup, commands);
            }),
            FC_OPTS
        );
    });
});
