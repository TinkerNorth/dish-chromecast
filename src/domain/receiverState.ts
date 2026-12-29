import type {
    CaptureStrategy,
    IncomingCommand,
    LaunchAppMetadata,
    OutgoingMessage,
    StreamFailure,
    StreamHealth,
    StreamMode,
    StreamNoticeKind,
    StreamOverlayMode,
    StreamStage,
    StreamStartCommand
} from './protocol';
import type { CapabilityReport } from './report';
import { SENDER_GRACE_MS, type DisconnectKind } from './senderPresence';

export const MAX_PROBE_WAITERS = 16;

/**
 * The sender waits six seconds for the offer and six more for the connection,
 * so the receiver does not give up first. That holds for every start after an
 * ending: one that repeats a start still waiting has what is left of its time.
 */
export const STREAM_START_TIMEOUT_MS = 12_000;

/** How long a stalled stream may stay stalled before it is ended. */
export const STREAM_STALL_FAIL_AFTER_MS = 15_000;

/** How long a cold-path stream notice pill stays visible before auto-hiding. */
export const STREAM_NOTICE_MS = 3_500;

export type ReceiverLifecycle = 'created' | 'ready' | 'starting' | 'stopped';

export type TimerName = 'leave' | 'notice' | 'stall' | 'start';

export interface StreamNotice {
    readonly kind: StreamNoticeKind;
    readonly label: string | null;
}

export interface ProbeWaiter {
    readonly requestId: string | null;
    readonly senderId: string;
}

export interface StreamSessionState {
    readonly captureStrategy: CaptureStrategy | null;
    readonly generation: number;
    readonly hdr10: boolean;
    readonly mode: StreamMode;
    readonly overlay: StreamOverlayMode;
    readonly ownerId: string;
    readonly sessionId: string;
    readonly stage: StreamStage;
    readonly viewerCount: number;
}

/**
 * Everything the receiver knows about its own life cycle. One immutable value
 * with one writer: reduceReceiver.
 */
export interface ReceiverState {
    readonly cachedReport: CapabilityReport | null;
    readonly generation: number;
    readonly launchApp: LaunchAppMetadata | null;
    readonly launchAppSenderId: string | null;
    readonly lifecycle: ReceiverLifecycle;
    readonly notice: StreamNotice | null;
    readonly pcName: string | null;
    readonly probe: 'idle' | 'running';
    readonly probeWaiters: readonly ProbeWaiter[];
    readonly session: StreamSessionState | null;
    /** While set, the TV says why and the leave timer runs: only a start ends that. */
    readonly streamFailure: StreamFailure | null;
}

/** Events about the receiver itself, its senders and their commands. */
export type ReceiverSystemEvent =
    | {
          readonly senders: number;
          readonly type: 'CastReady';
      }
    | {
          readonly command: IncomingCommand;
          readonly senderId: string;
          readonly type: 'CommandReceived';
      }
    | {
          readonly error: string;
          readonly requestId: string | null;
          readonly senderId: string;
          readonly type: 'CommandRejected';
      }
    | {
          readonly reason: DisconnectKind;
          readonly remainingSenders: number;
          readonly senderId: string | null;
          readonly type: 'SenderDisconnected';
      }
    | {
          readonly type:
              'LeaveGraceElapsed' | 'SenderConnected' | 'ShutdownRequested';
      }
    | {
          readonly type: 'Started';
      };

/** Events raised by a probe run or a stream session. */
export type ReceiverWorkEvent =
    | {
          readonly message: string;
          readonly type: 'ProbeFailed';
      }
    | {
          readonly report: CapabilityReport;
          readonly type: 'ProbeSucceeded';
      }
    | {
          readonly generation: number;
          readonly health: StreamHealth;
          readonly type: 'StreamHealthChanged';
      }
    | {
          readonly generation: number;
          readonly type: 'StreamRendering' | 'StreamStallTimedOut';
      }
    | {
          readonly type: 'StreamNoticeExpired';
      }
    | {
          readonly type: 'StreamStartTimedOut';
      }
    | {
          readonly generation: number;
          readonly message: string;
          readonly requestId: string | null;
          readonly type: 'StreamStartFailed';
          readonly unsupported: boolean;
      };

export type ReceiverEvent = ReceiverSystemEvent | ReceiverWorkEvent;

/** Effects on the Cast runtime, the timers, the probe and the listeners. */
export type ReceiverCoreEffect =
    | {
          readonly delayMs: number;
          readonly event: ReceiverEvent;
          readonly timer: TimerName;
          readonly type: 'ArmTimer';
      }
    | {
          readonly timer: TimerName;
          readonly type: 'ClearTimer';
      }
    | {
          readonly requestId: string | null;
          readonly senderId: string;
          readonly type: 'ReplyStatus';
      }
    | {
          readonly message: OutgoingMessage;
          readonly senderId: string;
          readonly type: 'Send';
      }
    | {
          readonly message: OutgoingMessage;
          readonly type: 'Broadcast';
      }
    | {
          readonly type: 'CancelProbe';
      }
    | {
          readonly type: 'ReleaseListeners';
      }
    | {
          readonly type: 'StartProbe' | 'StopApplication';
      };

/** Effects on the stream engine and the HUD. */
export type ReceiverStreamEffect =
    | {
          readonly candidate: string | null;
          readonly generation: number;
          readonly requestId: string | null;
          readonly sdpMid: string | null;
          readonly sdpMLineIndex: number | null;
          readonly senderId: string;
          readonly sessionId: string;
          readonly type: 'AddIceCandidate';
      }
    | {
          readonly generation: number;
          readonly requestId: string | null;
          readonly sdp: string;
          readonly senderId: string;
          readonly sessionId: string;
          readonly type: 'ApplyAnswer';
      }
    | {
          readonly requestId: string | null;
          readonly senderId: string;
          readonly type: 'ReplyMetrics';
      }
    | {
          readonly requestId: string | null;
          readonly senderId: string;
          readonly sessionId: string;
          readonly type: 'SetSyncDelay';
          readonly videoSyncDelayMs: number;
      }
    | {
          readonly captureStrategy: CaptureStrategy | null;
          readonly generation: number;
          readonly hdr10: boolean;
          readonly mode: Exclude<StreamOverlayMode, 'off'>;
          readonly type: 'StartOverlay';
      }
    | {
          readonly command: StreamStartCommand;
          readonly generation: number;
          readonly senderId: string;
          readonly sessionId: string;
          readonly type: 'StartStream';
      }
    | {
          readonly type: 'StopOverlay' | 'StopStream';
      };

export type ReceiverEffect = ReceiverCoreEffect | ReceiverStreamEffect;

export interface Reduction {
    readonly effects: readonly ReceiverEffect[];
    readonly state: ReceiverState;
}

export const NO_WAITERS: readonly ProbeWaiter[] = Object.freeze([]);

export const NO_LAUNCH_APP = Object.freeze({
    launchApp: null,
    launchAppSenderId: null,
    pcName: null
});

export const INITIAL_RECEIVER_STATE: ReceiverState = Object.freeze({
    ...NO_LAUNCH_APP,
    cachedReport: null,
    generation: 0,
    lifecycle: 'created',
    notice: null,
    probe: 'idle',
    probeWaiters: NO_WAITERS,
    session: null,
    streamFailure: null
});

/**
 * Build a frozen reduction.
 * @param state - Next state.
 * @param effects - Effects for the coordinator to run, in order.
 * @returns Frozen Reduction.
 */
export function reduction(
    state: ReceiverState,
    effects: readonly ReceiverEffect[] = []
): Reduction {
    return Object.freeze({ effects: Object.freeze([...effects]), state });
}

/**
 * Copy a state with some fields replaced.
 * @param state - Current state.
 * @param patch - Fields to replace.
 * @returns Frozen next state.
 */
export function withState(
    state: ReceiverState,
    patch: Partial<ReceiverState>
): ReceiverState {
    return Object.freeze({ ...state, ...patch });
}

/**
 * Build the effect that arms one named timer.
 * @param timer - Named timer slot.
 * @param delayMs - Delay in milliseconds.
 * @param event - Event dispatched when the timer fires.
 * @returns ArmTimer effect.
 */
export function armTimer(
    timer: TimerName,
    delayMs: number,
    event: ReceiverEvent
): ReceiverEffect {
    return { delayMs, event, timer, type: 'ArmTimer' };
}

/**
 * Build the effect that arms the sender grace close.
 * @returns ArmTimer effect for the leave timer.
 */
export function armLeaveTimer(): ReceiverEffect {
    return armTimer('leave', SENDER_GRACE_MS, { type: 'LeaveGraceElapsed' });
}

/**
 * Build the effect that clears one named timer.
 * @param timer - Timer to clear.
 * @returns ClearTimer effect.
 */
export function clearTimer(timer: TimerName): ReceiverEffect {
    return { timer, type: 'ClearTimer' };
}
