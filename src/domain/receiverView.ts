import {
    PROTOCOL_VERSION,
    type DisplaySize,
    type LaunchAppMetadata,
    type OutgoingMessage,
    type ReceiverPhase,
    type StreamFailure,
    type StreamFailureReason,
    type StreamStage,
    type StreamStatus
} from './protocol';
import type { ReceiverState } from './receiverState';
import type { ScreenWords } from './words';

export interface ScreenView {
    readonly app: LaunchAppMetadata | null;
    readonly hidden: boolean;
    readonly hint: string;
    readonly notice: string;
    readonly status: string;
}

export interface StatusSnapshot {
    readonly phase: ReceiverPhase;
    readonly stream: StreamStatus | null;
    readonly streamFailure: StreamFailure | null;
}

/** What a STATUS says about the receiver itself, fixed from start to stop. */
export interface ReceiverIdentity {
    readonly display: DisplaySize | null;
    readonly version: string;
}

/**
 * Say why the last stream ended, in the TV's words. The detailed reason goes
 * to the senders in STATUS.
 * @param reason - Machine-readable failure reason.
 * @param words - The TV's words.
 * @returns One status line.
 */
function failureLine(reason: StreamFailureReason, words: ScreenWords): string {
    return reason === 'connection-failed' || reason === 'stall-timeout'
        ? words.lost
        : words.unshown;
}

/**
 * Say which stage a stream without a picture is in, in the TV's words.
 * @param stage - Stream stage.
 * @param words - The TV's words.
 * @returns One status line, empty while the picture shows.
 */
function stageLine(stage: StreamStage, words: ScreenWords): string {
    switch (stage) {
        case 'live':
            return '';
        case 'stalled':
            return words.lost;
        case 'starting':
            return words.starting;
    }
}

/**
 * Derive the one line on the TV: the stream's stage, why the last stream
 * ended, or Starting… while a sender-pushed launch splash is preparing.
 * @param state - Receiver state.
 * @param words - The TV's words.
 * @returns One status line, empty when there is nothing to say.
 */
export function deriveStatusText(
    state: ReceiverState,
    words: ScreenWords
): string {
    if (state.session !== null) {
        return stageLine(state.session.stage, words);
    }

    if (state.streamFailure !== null) {
        return failureLine(state.streamFailure.reason, words);
    }

    return state.launchApp === null ? '' : words.starting;
}

/**
 * Return the launch app metadata when the screen is not reporting an error or
 * stall, otherwise null.
 * @param state - Receiver state.
 * @returns Visible launch app metadata, or null.
 */
function visibleLaunchApp(state: ReceiverState): LaunchAppMetadata | null {
    return state.streamFailure === null && state.session?.stage !== 'stalled'
        ? state.launchApp
        : null;
}

/**
 * Derive the Cast application state text mirrored to sender cards: mirrors
 * the prepared or active app title when present, falling back to the TV
 * status line on errors, stalls or legacy streams without app metadata.
 * @param state - Receiver state.
 * @param words - The TV's words.
 * @returns Application state text for setApplicationState().
 */
export function deriveApplicationState(
    state: ReceiverState,
    words: ScreenWords
): string {
    const app = visibleLaunchApp(state);

    return app === null ? deriveStatusText(state, words) : app.title;
}

/**
 * Say what action or explanation belongs on the secondary hint line for a
 * stream failure, or empty when no extra hint helps.
 * @param reason - Machine-readable failure reason.
 * @param words - The TV's words.
 * @returns Secondary hint text, or empty string.
 */
function failureHint(reason: StreamFailureReason, words: ScreenWords): string {
    switch (reason) {
        case 'connection-failed':
        case 'start-timeout':
            return words.checkNetwork;
        case 'stall-timeout':
            return words.streamPaused;
        case 'decoder-failed':
        case 'unsupported':
            return words.decoderUnsupported;
        case 'sender-failed':
        case 'start-failed':
            return '';
    }
}

/**
 * Derive the secondary hint line shown below #status on startup or failure.
 * Empty on bare cold boot and while a stream is live.
 * @param state - Receiver state.
 * @param words - The TV's words.
 * @returns Hint line text, or empty string.
 */
export function deriveHintText(
    state: ReceiverState,
    words: ScreenWords
): string {
    if (state.session !== null) {
        if (state.session.stage === 'starting') {
            return words.controllerHint;
        }

        return state.session.stage === 'stalled' ? words.streamPaused : '';
    }

    if (state.streamFailure !== null) {
        return failureHint(state.streamFailure.reason, words);
    }

    return state.launchApp === null ? '' : words.controllerHint;
}

/**
 * Derive the transient cold-path notification pill shown over live video.
 * @param state - Receiver state.
 * @param words - The TV's words.
 * @returns Notice pill text, or empty string when hidden.
 */
export function deriveNoticeText(
    state: ReceiverState,
    words: ScreenWords
): string {
    if (state.session?.stage !== 'live' || state.notice === null) {
        return '';
    }

    const { kind, label } = state.notice;

    if (kind === 'audio-tv') {
        return words.noticeAudioTv;
    }

    if (kind === 'audio-phone') {
        return label === null
            ? words.noticeAudioPhone
            : `${words.noticeAudio}: ${label}`;
    }

    return label === null
        ? words.noticeController
        : `${words.noticeController}: ${label}`;
}

/**
 * Derive what the TV shows when it is not the picture, which hides it only
 * while a stream is live: the glyph, optional launch splash, status line,
 * secondary hint and live notice pill.
 * @param state - Receiver state.
 * @param words - The TV's words.
 * @returns Frozen screen view.
 */
export function deriveScreenView(
    state: ReceiverState,
    words: ScreenWords
): ScreenView {
    return Object.freeze({
        app: visibleLaunchApp(state),
        hidden: state.session?.stage === 'live',
        hint: deriveHintText(state, words),
        notice: deriveNoticeText(state, words),
        status: deriveStatusText(state, words)
    });
}

/**
 * Derive what the TV shows when the receiver could not even start.
 * @param words - The TV's words.
 * @returns Frozen screen view.
 */
export function deriveBootFailureView(words: ScreenWords): ScreenView {
    return Object.freeze({
        app: null,
        hidden: false,
        hint: '',
        notice: '',
        status: words.unshown
    });
}

/**
 * Derive the status senders are told: an active stream session wins, then a
 * probe, then the idle phase.
 * @param state - Receiver state.
 * @returns Frozen status snapshot.
 */
export function deriveStatus(state: ReceiverState): StatusSnapshot {
    const { session } = state;
    let phase: ReceiverPhase =
        state.lifecycle === 'created' || state.lifecycle === 'starting'
            ? 'starting'
            : 'ready';

    if (session !== null) {
        phase = 'streaming';
    } else if (state.probe !== 'idle') {
        phase = 'probing';
    }

    return Object.freeze({
        phase,
        stream:
            session === null
                ? null
                : Object.freeze({
                      captureStrategy: session.captureStrategy,
                      ...(session.hdr10 ? { hdr10: true } : {}),
                      mode: session.mode,
                      overlayMode: session.overlay,
                      sessionId: session.sessionId,
                      stage: session.stage
                  }),
        streamFailure: state.streamFailure
    });
}

/**
 * Tell whether two nullable StreamStatus snapshots carry the same fields.
 * @param a - First stream status, or null.
 * @param b - Second stream status, or null.
 * @returns True when both are null or all fields match.
 */
function sameStream(a: StreamStatus | null, b: StreamStatus | null): boolean {
    if (a === null || b === null) {
        return a === b;
    }

    return (
        a.sessionId === b.sessionId &&
        a.stage === b.stage &&
        a.overlayMode === b.overlayMode &&
        a.captureStrategy === b.captureStrategy &&
        a.hdr10 === b.hdr10
    );
}

/**
 * Tell whether two status snapshots would read the same to a sender, so an
 * unchanged status is never broadcast twice.
 * @param a - One snapshot, or null before the first broadcast.
 * @param b - Another snapshot.
 * @returns True when nothing a sender sees differs.
 */
export function sameStatus(
    a: StatusSnapshot | null,
    b: StatusSnapshot
): boolean {
    return (
        a?.phase === b.phase &&
        a.streamFailure === b.streamFailure &&
        sameStream(a.stream, b.stream)
    );
}

/**
 * Build a STATUS message from a snapshot.
 * @param status - Status snapshot.
 * @param identity - Screen size and receiver version.
 * @param requestId - Correlation id of the request, or null for a broadcast.
 * @returns STATUS message.
 */
export function buildStatusMessage(
    status: StatusSnapshot,
    identity: ReceiverIdentity,
    requestId: string | null
): OutgoingMessage {
    return {
        display: identity.display,
        phase: status.phase,
        protocol: PROTOCOL_VERSION,
        requestId,
        stream: status.stream,
        streamFailure: status.streamFailure,
        type: 'STATUS',
        version: identity.version
    };
}
