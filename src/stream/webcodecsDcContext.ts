import type { ClockSyncTracker } from '../domain/dhpp';
import type {
    DhwcFrameReassembler,
    KeyframeRequestGate
} from '../domain/dhwcReassembly';
import type { MonotonicTimestampAnchor } from '../domain/monotonicTimestamp';
import type { KeyframeReason } from '../domain/protocol';
import type { FpsWindow, SampleWindow } from '../domain/rollingStats';
import type { WebCodecsAudioPipeline } from './audioRenderers';
import type { RafTracker } from './peerControl';
import type { SessionHealth } from './sessionHealth';
import type {
    StreamDataChannelLike,
    StreamEncodedVideoChunkCtor,
    StreamFrameRenderer,
    StreamScope,
    StreamStartRequest,
    StreamVideoDecoderLike,
    StreamVideoDecoderStatic,
    StreamVideoFrameLike
} from './types';

export interface InFlightDecodeMeta {
    readonly arrivalMs: number;
    readonly decodeStartMs: number;
    readonly hostDrawMs: number;
}

export interface DcVideoChunk {
    readonly arrivalMs: number;
    readonly frameId: number;
    readonly hostDrawMs: number;
    readonly isKey: boolean;
    readonly payload: Uint8Array;
}

export interface DelayedVideoFrame {
    readonly frame: StreamVideoFrameLike;
    readonly meta: InFlightDecodeMeta | undefined;
    readonly targetPresentMs: number;
}

export interface PendingRafFrame {
    readonly frame: StreamVideoFrameLike;
    readonly meta: InFlightDecodeMeta | undefined;
}

export interface DcAudio {
    readonly initError: string | null;
    readonly pipeline: WebCodecsAudioPipeline | null;
}

/** Mutable per-session state shared by the WebCodecs DC modules. */
export interface DcState {
    channelsRefused: number;
    clockPingFailures: number;
    configGeneration: number;
    configuring: boolean;
    decoder: StreamVideoDecoderLike;
    decoderConfiguredCodec: number;
    decoderDescription: Uint8Array | null;
    decoderFailed: boolean;
    /** Since when the decoder has worked without an error, after one. */
    decoderHealthySinceMs: number | null;
    decoderRecoveries: number;
    frameHeight: number | null;
    framesDecoded: number;
    framesDropped: number;
    frameWidth: number | null;
    lastSubmittedFrameId: number;
    /** What the last liveness check saw. */
    observedDecoded: number;
    observedDrawn: number;
    observedPongs: number;
    pendingRafEntry: PendingRafFrame | null;
    pingSeq: number;
    qMax: number;
    rendered: boolean;
    stopped: boolean;
    videoSyncDelayMs: number;
    waitingForKey: boolean;
}

export interface DcDeps {
    readonly audio: DcAudio;
    readonly clockSync: ClockSyncTracker;
    readonly EncodedVideoChunkCtor: StreamEncodedVideoChunkCtor;
    readonly renderer: StreamFrameRenderer;
    readonly request: StreamStartRequest;
    readonly scope: StreamScope;
    readonly VideoDecoderCtor: StreamVideoDecoderStatic;
}

export interface DcDecoderEvents {
    readonly onError: (instance: StreamVideoDecoderLike) => void;
    readonly onOutput: (
        instance: StreamVideoDecoderLike,
        frame: StreamVideoFrameLike
    ) => void;
}

export interface DcContext extends DcDeps {
    readonly arrivalE2eWindow: SampleWindow;
    readonly channels: Set<StreamDataChannelLike>;
    readonly decodeFpsWindow: FpsWindow;
    readonly decoderEvents: DcDecoderEvents;
    readonly decodeWindow: SampleWindow;
    readonly delayedFrames: DelayedVideoFrame[];
    readonly drawWindow: SampleWindow;
    readonly health: SessionHealth;
    readonly inFlightDecode: Map<number, InFlightDecodeMeta>;
    readonly intervals: number[];
    readonly keyframeGate: KeyframeRequestGate;
    readonly pendingDuringConfig: DcVideoChunk[];
    readonly presentE2eWindow: SampleWindow;
    readonly rafTracker: RafTracker;
    readonly reassembler: DhwcFrameReassembler;
    readonly state: DcState;
    readonly videoTimestampAnchor: MonotonicTimestampAnchor;
}

/**
 * Create the initial mutable state record for a WebCodecs DC session.
 * @param videoSyncDelayMs - Initial A/V sync delay applied to decoded video.
 * @param decoder - First VideoDecoder instance.
 * @returns Fresh DcState.
 */
export function createDcState(
    videoSyncDelayMs: number,
    decoder: StreamVideoDecoderLike
): DcState {
    return {
        channelsRefused: 0,
        clockPingFailures: 0,
        configGeneration: 0,
        configuring: false,
        decoder,
        decoderConfiguredCodec: 0,
        decoderDescription: null,
        decoderFailed: false,
        decoderHealthySinceMs: null,
        decoderRecoveries: 0,
        frameHeight: null,
        framesDecoded: 0,
        framesDropped: 0,
        frameWidth: null,
        lastSubmittedFrameId: -1,
        observedDecoded: 0,
        observedDrawn: 0,
        observedPongs: 0,
        pendingRafEntry: null,
        pingSeq: 0,
        qMax: 0,
        rendered: false,
        stopped: false,
        videoSyncDelayMs,
        waitingForKey: false
    };
}

/**
 * Emit a rate-limited STREAM_KEYFRAME request to the bound sender.
 * @param ctx - Session context.
 * @param reason - Why a keyframe is needed.
 * @param frameId - Offending frame id, or null when not frame specific.
 * @param nowMs - Current client time used by the rate-limit gate.
 */
export function requestKeyframe(
    ctx: DcContext,
    reason: KeyframeReason,
    frameId: number | null,
    nowMs: number
): void {
    if (!ctx.keyframeGate.tryAcquire(nowMs)) {
        return;
    }

    ctx.request.onKeyframeRequest(
        Object.freeze({
            frameId,
            reason,
            sessionId: ctx.request.sessionId,
            type: 'STREAM_KEYFRAME'
        })
    );
}

/**
 * Close a VideoDecoder unless it is already closed, ignoring close races.
 * @param target - Decoder to close.
 */
export function closeDecoderSafely(target: StreamVideoDecoderLike): void {
    try {
        if (target.state !== 'closed') {
            target.close();
        }
    } catch {
        // Ignore close races during recovery or shutdown.
    }
}
