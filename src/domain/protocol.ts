import { parseLaunchApp, type LaunchAppMetadata } from './launchApp';
import { isRecord, readOwn, type CapabilityReport } from './report';

export { isRecord, readOwn };
export type { LaunchAppMetadata };

export const DISH_NAMESPACE = 'urn:x-cast:com.tinkernorth.dish';

/**
 * Version of this JSON protocol, sent in every STATUS. CONTRIBUTING.md says
 * when it rises.
 */
export const PROTOCOL_VERSION = 1;

const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/u;
const MAX_CANDIDATE_CHARS = 2048;
const MAX_HINT_MS = 4000;
const MAX_SDP_CHARS = 65_536;
const MAX_SDP_MID_CHARS = 256;
const MAX_SDP_MLINE_INDEX = 65_535;
const MAX_VIDEO_SYNC_DELAY_MS = 500;
const ID_SUFFIX = ' must be 1-64 letters, digits or _.:-';
const SESSION_ID_ERROR = `sessionId${ID_SUFFIX}`;

export type CommandType =
    | 'APP_PREPARE'
    | 'PING'
    | 'PROBE'
    | 'STOP'
    | 'STREAM_ANSWER'
    | 'STREAM_ICE'
    | 'STREAM_OVERLAY'
    | 'STREAM_START'
    | 'STREAM_STATS'
    | 'STREAM_STOP'
    | 'STREAM_SYNC_DELAY';

export type CaptureStrategy = 'mirror' | 'virtual';

export type StopReason = 'appExited' | 'closed' | 'failed' | 'stopped';

export type StreamMode = 'webcodecs-dc' | 'webrtc-media';

export type WebCodecsRenderMode = '2d' | 'mstg' | 'webgl2' | 'webgpu';

export type WebCodecsRenderRequest = 'auto' | WebCodecsRenderMode;

export type WebCodecsAudioRenderMode = 'auto' | 'mstg' | 'webaudio';

export type ResolvedAudioRenderMode = 'mstg' | 'webaudio';

export type StreamRenderMode = 'video' | WebCodecsRenderRequest;

export type StreamOverlayMode = 'intro' | 'off' | 'pinned';

export type KeyframeReason =
    | 'decoder-backlog'
    | 'decoder-error'
    | 'incomplete-frame'
    | 'missing-keyframe'
    | 'reassembly-timeout';

export type StreamPresentMode = 'immediate' | 'raf';

export type StreamState =
    'closed' | 'connected' | 'connecting' | 'failed' | 'idle' | 'starting';

export type StreamStage = 'live' | 'stalled' | 'starting';

export type StreamFailureReason =
    | 'connection-failed'
    | 'decoder-failed'
    | 'sender-failed'
    | 'stall-timeout'
    | 'start-failed'
    | 'start-timeout'
    | 'unsupported';

export type StreamHealth =
    | 'connection-failed'
    | 'decoder-failed'
    | 'live'
    | 'stalled'
    | 'start-failed'
    | 'unsupported';

export type ErrorCode =
    | 'engine-error'
    | 'inactive-session'
    | 'invalid-command'
    | 'not-owner'
    | 'probe-busy'
    | 'probe-failed'
    | 'start-failed'
    | 'unsupported';

export type HdrFormat = 'dv' | 'hdr10' | 'hlg';

/** The screen in physical pixels, plus refresh rate and HDR formats when reported. */
export interface DisplaySize {
    readonly hdr10?: true;
    readonly hdrFormats?: readonly HdrFormat[];
    readonly height: number;
    readonly maxRefreshRateHz?: number;
    readonly width: number;
}

export interface StreamStatus {
    readonly captureStrategy: CaptureStrategy | null;
    readonly hdr10?: true;
    readonly mode: StreamMode;
    readonly overlayMode: StreamOverlayMode;
    readonly sessionId: string;
    readonly stage: StreamStage;
}

export interface StreamFailure {
    readonly message: string | null;
    readonly reason: StreamFailureReason;
    readonly sessionId: string;
}

export interface AppPrepareCommand {
    readonly app: LaunchAppMetadata;
    readonly requestId: string | null;
    readonly type: 'APP_PREPARE';
}

export interface SimpleCommand {
    readonly requestId: string | null;
    readonly type: 'PING' | 'PROBE' | 'STREAM_STATS' | 'STREAM_STOP';
}

export interface StopCommand {
    /** Why the sender ends it; null for no reason or one not known here. */
    readonly reason: StopReason | null;
    readonly requestId: string | null;
    readonly type: 'STOP';
}

export interface StreamOverlayCommand {
    readonly overlay: StreamOverlayMode;
    readonly requestId: string | null;
    readonly type: 'STREAM_OVERLAY';
}

export interface StreamStartCommand {
    readonly app: LaunchAppMetadata | null;
    readonly audio: boolean;
    readonly audioRender: WebCodecsAudioRenderMode;
    readonly captureStrategy: CaptureStrategy | null;
    readonly dcAudio: boolean;
    readonly frameKeepalive: boolean;
    readonly hdr10: boolean;
    readonly hintMs: number | null;
    readonly mode: StreamMode;
    readonly overlay: StreamOverlayMode;
    readonly present: StreamPresentMode;
    readonly render: StreamRenderMode;
    readonly requestId: string | null;
    readonly type: 'STREAM_START';
    readonly unorderedVideo: boolean;
    readonly videoSyncDelayMs: number;
}

export interface StreamSyncDelayCommand {
    readonly requestId: string | null;
    readonly type: 'STREAM_SYNC_DELAY';
    readonly videoSyncDelayMs: number;
}

export interface StreamAnswerCommand {
    readonly requestId: string | null;
    readonly sdp: string;
    readonly sessionId: string;
    readonly type: 'STREAM_ANSWER';
}

export interface StreamIceCommand {
    readonly candidate: string | null;
    readonly requestId: string | null;
    readonly sdpMid: string | null;
    readonly sdpMLineIndex: number | null;
    readonly sessionId: string;
    readonly type: 'STREAM_ICE';
}

export type IncomingCommand =
    | AppPrepareCommand
    | SimpleCommand
    | StopCommand
    | StreamAnswerCommand
    | StreamIceCommand
    | StreamOverlayCommand
    | StreamStartCommand
    | StreamSyncDelayCommand;

export type ParsedCommand =
    | { readonly command: IncomingCommand; readonly ok: true }
    | {
          readonly error: string;
          readonly ok: false;
          readonly requestId: string | null;
      };

export type ReceiverPhase = 'probing' | 'ready' | 'starting' | 'streaming';

export interface WebGpuAdapterInfo {
    readonly architecture: string;
    readonly available: boolean;
    readonly description: string;
    readonly device: string;
    readonly isFallbackAdapter: boolean;
    readonly reason: string | null;
    readonly vendor: string;
}

export interface WebRtcMediaMetrics {
    readonly audioArrivalE2eP50Ms: number | null;
    readonly audioChannels: number | null;
    readonly audioCodec: string | null;
    readonly audioConcealedSamples: number | null;
    readonly audioDecodeP50Ms: number | null;
    readonly audioError: string | null;
    readonly audioFramesDecoded: number;
    readonly audioFramesDropped: number;
    readonly audioJbDelayMs: number | null;
    readonly audioJbMinDelayMs: number | null;
    readonly audioOutputLatencyMs: number | null;
    readonly audioPacketsLost: number | null;
    readonly audioPacketsReceived: number | null;
    readonly audioPlayoutDelayMs: number | null;
    readonly audioRender: ResolvedAudioRenderMode | null;
    readonly bitrateKbps: number | null;
    readonly channelsRefused: number;
    readonly codec: string | null;
    readonly decodeMs: number | null;
    readonly e2eMinMs: number | null;
    readonly e2eP50Ms: number | null;
    readonly e2eP95Ms: number | null;
    readonly fps: number | null;
    readonly frameHeight: number | null;
    readonly framesDecoded: number | null;
    readonly framesDropped: number | null;
    readonly framesReceived: number | null;
    readonly frameWidth: number | null;
    readonly hdr10: boolean;
    readonly jbDelayMs: number | null;
    readonly playbackDropped: number | null;
    readonly playbackTotal: number | null;
    readonly presE2eP50Ms: number | null;
    readonly processingDelayMs: number | null;
    readonly rafFps: number | null;
    readonly rttMs: number | null;
    readonly rvfcFps: number | null;
    readonly rxInternalMs: number | null;
}

export interface WebCodecsDcMetrics {
    readonly arrivalE2eP50Ms: number | null;
    readonly audioArrivalE2eP50Ms: number | null;
    readonly audioChannels: number | null;
    readonly audioCodec: string | null;
    readonly audioDecodeP50Ms: number | null;
    readonly audioError: string | null;
    readonly audioFramesDecoded: number;
    readonly audioFramesDropped: number;
    readonly audioOutputLatencyMs: number | null;
    readonly audioRender: ResolvedAudioRenderMode | null;
    readonly bitrateKbps: number | null;
    readonly channelsRefused: number;
    readonly codec: string | null;
    readonly decodeP50Ms: number | null;
    readonly decodeP95Ms: number | null;
    readonly drawP50Ms: number | null;
    readonly drawP95Ms: number | null;
    readonly fps: number | null;
    readonly frameHeight: number | null;
    readonly framesDecoded: number;
    readonly framesDropped: number;
    readonly frameWidth: number | null;
    readonly hdr10: boolean;
    readonly keyframeRequests: number;
    readonly present: StreamPresentMode;
    readonly presentE2eP50Ms: number | null;
    readonly presentE2eP95Ms: number | null;
    readonly qMax: number;
    readonly rafFps: number | null;
    readonly render: WebCodecsRenderMode;
    readonly rttMs: number | null;
    readonly unorderedVideo: boolean;
    readonly videoPlaybackDropped: number | null;
    readonly videoPlaybackTotal: number | null;
    readonly webgpuAdapter: WebGpuAdapterInfo | null;
}

export interface StreamKeyframeOutgoing {
    readonly frameId: number | null;
    readonly reason: KeyframeReason;
    readonly sessionId: string;
    readonly type: 'STREAM_KEYFRAME';
}

export type StreamIceOutgoing =
    | {
          readonly candidate: string;
          readonly sdpMid: string | null;
          readonly sdpMLineIndex: number | null;
          readonly sessionId: string;
          readonly type: 'STREAM_ICE';
      }
    | {
          readonly candidate: null;
          readonly sessionId: string;
          readonly type: 'STREAM_ICE';
      };

export type OutgoingMessage =
    | {
          readonly code: ErrorCode;
          readonly message: string;
          readonly requestId: string | null;
          readonly type: 'ERROR';
      }
    | {
          readonly display: DisplaySize | null;
          readonly phase: ReceiverPhase;
          readonly protocol: number;
          readonly requestId: string | null;
          readonly stream: StreamStatus | null;
          readonly streamFailure: StreamFailure | null;
          readonly type: 'STATUS';
          readonly version: string;
      }
    | {
          readonly report: CapabilityReport;
          readonly requestId: string | null;
          readonly type: 'CAPABILITIES';
      }
    | {
          readonly requestId: string | null;
          readonly sdp: string;
          readonly sessionId: string;
          readonly type: 'STREAM_OFFER';
      }
    | StreamIceOutgoing
    | StreamKeyframeOutgoing
    | {
          readonly requestId: string | null;
          readonly sessionId: string;
          readonly type: 'STREAM_ACK';
      }
    | {
          readonly metrics: WebCodecsDcMetrics | WebRtcMediaMetrics | null;
          readonly mode: StreamMode | null;
          readonly requestId: string | null;
          readonly sessionId: string | null;
          readonly state: StreamState;
          readonly type: 'STREAM_METRICS';
      };

/**
 * Build a frozen refusal result for parseCommand.
 * @param error - Human-readable validation reason.
 * @param requestId - Parsed requestId when available.
 * @returns Frozen failed ParsedCommand.
 */
function refuse(error: string, requestId: string | null): ParsedCommand {
    return Object.freeze({ error, ok: false, requestId });
}

/**
 * Read the optional request id a sender attached to a command. Both undefined
 * and null are accepted as absent so senders that serialize nullable fields
 * match the receiver's outgoing messages.
 * @param value - The command's requestId field.
 * @returns The id, null when absent, or undefined when it is malformed.
 */
function readRequestId(value: unknown): string | null | undefined {
    if (value === undefined || value === null) {
        return null;
    }

    return readSessionId(value) ?? undefined;
}

/**
 * Validate a required session id string.
 * @param value - Candidate sessionId field.
 * @returns Valid sessionId, or null when malformed.
 */
function readSessionId(value: unknown): string | null {
    return typeof value === 'string' && ID_PATTERN.test(value) ? value : null;
}

/**
 * Tell whether a value is a supported stream mode.
 * @param value - Candidate mode field.
 * @returns True for webrtc-media or webcodecs-dc.
 */
function isStreamMode(value: unknown): value is StreamMode {
    return value === 'webrtc-media' || value === 'webcodecs-dc';
}

/**
 * Tell whether a value is a supported WebCodecs render mode.
 * @param value - Candidate render field.
 * @returns True for 2d, webgl2, webgpu or mstg.
 */
export function isWebCodecsRenderMode(
    value: unknown
): value is WebCodecsRenderMode {
    return (
        value === '2d' ||
        value === 'webgl2' ||
        value === 'webgpu' ||
        value === 'mstg'
    );
}

/**
 * Tell whether a value is a supported WebCodecs render request.
 * @param value - Candidate render request.
 * @returns True for auto, 2d, webgl2, webgpu or mstg.
 */
export function isWebCodecsRenderRequest(
    value: unknown
): value is WebCodecsRenderRequest {
    return value === 'auto' || isWebCodecsRenderMode(value);
}

/**
 * Tell whether a value is a supported WebCodecs audio render mode.
 * @param value - Candidate audioRender field.
 * @returns True for auto, mstg or webaudio.
 */
export function isWebCodecsAudioRenderMode(
    value: unknown
): value is WebCodecsAudioRenderMode {
    return value === 'auto' || value === 'mstg' || value === 'webaudio';
}

/**
 * Tell whether a value is a supported stream overlay mode.
 * @param value - Candidate overlay field.
 * @returns True for off, intro or pinned.
 */
export function isStreamOverlayMode(
    value: unknown
): value is StreamOverlayMode {
    return value === 'off' || value === 'intro' || value === 'pinned';
}

/**
 * Tell whether a value is a supported capture strategy.
 * @param value - Candidate captureStrategy field.
 * @returns True for virtual or mirror.
 */
export function isCaptureStrategy(value: unknown): value is CaptureStrategy {
    return value === 'mirror' || value === 'virtual';
}

/**
 * Read a known STOP reason, collapsing any other value to null.
 * @param value - Candidate reason field.
 * @returns Recognized StopReason or null.
 */
function readStopReason(value: unknown): StopReason | null {
    return value === 'appExited' ||
        value === 'closed' ||
        value === 'failed' ||
        value === 'stopped'
        ? value
        : null;
}

/**
 * Tell whether a value is a supported stream presentation mode.
 * @param value - Candidate present field.
 * @returns True for immediate or raf.
 */
function isStreamPresentMode(value: unknown): value is StreamPresentMode {
    return value === 'immediate' || value === 'raf';
}

/**
 * Tell whether a value is a non-negative integer bounded by max.
 * @param value - Candidate field value.
 * @param max - Inclusive upper bound.
 * @returns True for integers between 0 and max inclusive.
 */
function isIntInRange(value: unknown, max: number): value is number {
    return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= max
    );
}

/**
 * Tell whether a value is a boolean.
 * @param value - Candidate field value.
 * @returns True for true or false.
 */
const isBoolean = (value: unknown): value is boolean =>
    typeof value === 'boolean';

/**
 * Validation rule for an optional command field: absent (undefined or null)
 * takes the fallback, a valid value passes through, anything else is refused
 * with the rule's error.
 */
interface OptionalField<T> {
    readonly error: string;
    readonly fallback: T;
    readonly isValid: (value: unknown) => value is T;
    readonly key: string;
}

/**
 * Build a frozen acceptance result for parseCommand.
 * @param command - Validated command record.
 * @returns Frozen accepted ParsedCommand.
 */
function accept(command: IncomingCommand): ParsedCommand {
    return Object.freeze({ command: Object.freeze(command), ok: true });
}

/**
 * Build an optional field validation descriptor.
 * @param key - Command property name.
 * @param fallback - Default value when absent or null.
 * @param isValid - Predicate narrowing non-null values.
 * @param requirement - Requirement suffix placed after "<key> must be ".
 * @returns OptionalField descriptor.
 */
function optionalField<T>(
    key: string,
    fallback: T,
    isValid: (value: unknown) => value is T,
    requirement: string
): OptionalField<T> {
    return {
        error: `${key} must be ${requirement}`,
        fallback,
        isValid,
        key
    };
}

/**
 * Build an optional boolean field descriptor defaulting to false.
 * @param key - Command property name.
 * @returns OptionalField descriptor for a boolean option.
 */
function boolField(key: string): OptionalField<boolean> {
    return optionalField(key, false, isBoolean, 'a boolean');
}

/**
 * Build an optional bounded integer field descriptor.
 * @param key - Command property name.
 * @param fallback - Default value when absent or null.
 * @param max - Inclusive upper bound shown in the validation error.
 * @returns OptionalField descriptor for an integer option.
 */
function intField<T extends number | null>(
    key: string,
    fallback: T,
    max: number
): OptionalField<T> {
    return optionalField(
        key,
        fallback,
        (value): value is T => isIntInRange(value, max),
        `an integer between 0 and ${max}`
    );
}

const PRESENT_FIELD = optionalField<StreamPresentMode>(
    'present',
    'immediate',
    isStreamPresentMode,
    'immediate or raf'
);
const AUDIO_RENDER_FIELD = optionalField<WebCodecsAudioRenderMode>(
    'audioRender',
    'auto',
    isWebCodecsAudioRenderMode,
    'auto, mstg or webaudio'
);
const OVERLAY_FIELD = optionalField<StreamOverlayMode>(
    'overlay',
    'off',
    isStreamOverlayMode,
    'off, intro or pinned'
);
const CAPTURE_STRATEGY_FIELD = optionalField<CaptureStrategy | null>(
    'captureStrategy',
    null,
    isCaptureStrategy,
    'virtual or mirror'
);
const HINT_MS_FIELD = optionalField<number>(
    'hintMs',
    0,
    (value): value is number =>
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= 0 &&
        value <= MAX_HINT_MS,
    `a finite number between 0 and ${MAX_HINT_MS}`
);
const VIDEO_SYNC_DELAY_FIELD = intField<number>(
    'videoSyncDelayMs',
    0,
    MAX_VIDEO_SYNC_DELAY_MS
);
const SDP_MID_FIELD = optionalField<string | null>(
    'sdpMid',
    null,
    (value): value is string =>
        typeof value === 'string' && value.length <= MAX_SDP_MID_CHARS,
    'a string or null'
);
const SDP_MLINE_INDEX_FIELD = intField<number | null>(
    'sdpMLineIndex',
    null,
    MAX_SDP_MLINE_INDEX
);

const RENDER_ERRORS: Readonly<Record<StreamMode, string>> = {
    'webcodecs-dc':
        'render must be auto, 2d, webgl2, webgpu or mstg for webcodecs-dc',
    'webrtc-media': 'render must be auto or video for webrtc-media'
};

/**
 * Read an optional command field through its validation rule.
 * @param data - Plain command record.
 * @param field - Validation rule for the field.
 * @returns The fallback when absent, the value when valid, or undefined when malformed.
 */
function readOptional<T>(
    data: Readonly<Record<string, unknown>>,
    field: OptionalField<T>
): T | undefined {
    const raw = readOwn(data, field.key);

    if (raw === undefined || raw === null) {
        return field.fallback;
    }

    return field.isValid(raw) ? raw : undefined;
}

/**
 * Resolve the requested render mode for a stream mode. WebRTC media always
 * renders through a video element; WebCodecs accepts auto or a concrete mode.
 * @param mode - Validated stream mode.
 * @param raw - The command's render field.
 * @returns Resolved render mode, or null when it is not valid for the mode.
 */
function readRender(mode: StreamMode, raw: unknown): StreamRenderMode | null {
    const absent = raw === undefined || raw === null || raw === 'auto';

    if (mode === 'webrtc-media') {
        return absent || raw === 'video' ? 'video' : null;
    }

    if (absent) {
        return 'auto';
    }

    return isWebCodecsRenderMode(raw) ? raw : null;
}

type StreamStartOptions = Omit<
    StreamStartCommand,
    'mode' | 'render' | 'requestId' | 'type'
>;

/**
 * Read the optional STREAM_START fields in their documented validation order,
 * stopping at the first malformed one.
 * @param data - Plain command record.
 * @returns The resolved options, or the error of the first malformed field.
 */
function readStreamStartOptions(
    data: Readonly<Record<string, unknown>>
): StreamStartOptions | string {
    const errors: string[] = [];
    const pick = <T>(field: OptionalField<T>): T => {
        const value = readOptional(data, field);

        if (value === undefined) {
            errors.push(field.error);

            return field.fallback;
        }

        return value;
    };
    const pickBool = (key: string): boolean => pick(boolField(key));
    const present = pick(PRESENT_FIELD);
    const audio = pickBool('audio');
    const audioRender = pick(AUDIO_RENDER_FIELD);
    const overlay = pick(OVERLAY_FIELD);
    const unorderedVideo = pickBool('unorderedVideo');
    const dcAudio = pickBool('dcAudio');
    const hintMs = pick(HINT_MS_FIELD);
    const videoSyncDelayMs = pick(VIDEO_SYNC_DELAY_FIELD);
    const frameKeepalive = pickBool('frameKeepalive');
    const captureStrategy = pick(CAPTURE_STRATEGY_FIELD);
    const hdr10 = pickBool('hdr10');
    const rawApp = readOwn(data, 'app');
    const parsedApp =
        rawApp === undefined || rawApp === null ? null : parseLaunchApp(rawApp);

    if (errors[0] !== undefined) {
        return errors[0];
    }

    if (typeof parsedApp === 'string') {
        return parsedApp;
    }

    return {
        app: parsedApp,
        audio,
        audioRender,
        captureStrategy,
        dcAudio,
        frameKeepalive,
        hdr10,
        hintMs,
        overlay,
        present,
        unorderedVideo,
        videoSyncDelayMs
    };
}

/**
 * Parse and validate a STREAM_START command payload.
 * @param data - Plain command record.
 * @param requestId - Validated requestId.
 * @returns Frozen ParsedCommand.
 */
function parseStreamStart(
    data: Readonly<Record<string, unknown>>,
    requestId: string | null
): ParsedCommand {
    const mode = readOwn(data, 'mode');

    if (!isStreamMode(mode)) {
        return refuse('mode must be webrtc-media or webcodecs-dc', requestId);
    }

    const render = readRender(mode, readOwn(data, 'render'));

    if (render === null) {
        return refuse(RENDER_ERRORS[mode], requestId);
    }

    const options = readStreamStartOptions(data);

    if (typeof options === 'string') {
        return refuse(options, requestId);
    }

    return accept({
        ...options,
        mode,
        render,
        requestId,
        type: 'STREAM_START'
    });
}

/**
 * Parse and validate a STREAM_OVERLAY command payload, accepting either
 * overlay or overlayMode for live telemetry HUD toggling.
 * @param data - Plain command record.
 * @param requestId - Validated requestId.
 * @returns Frozen ParsedCommand.
 */
function parseStreamOverlay(
    data: Readonly<Record<string, unknown>>,
    requestId: string | null
): ParsedCommand {
    const rawOverlay = readOwn(data, 'overlay');
    const raw =
        rawOverlay === undefined ? readOwn(data, 'overlayMode') : rawOverlay;

    if (!isStreamOverlayMode(raw)) {
        return refuse(OVERLAY_FIELD.error, requestId);
    }

    return accept({ overlay: raw, requestId, type: 'STREAM_OVERLAY' });
}

/**
 * Parse and validate a STREAM_ANSWER command payload.
 * @param data - Plain command record.
 * @param requestId - Validated requestId.
 * @returns Frozen ParsedCommand.
 */
function parseStreamAnswer(
    data: Readonly<Record<string, unknown>>,
    requestId: string | null
): ParsedCommand {
    const sessionId = readSessionId(readOwn(data, 'sessionId'));

    if (sessionId === null) {
        return refuse(SESSION_ID_ERROR, requestId);
    }

    const sdp = readOwn(data, 'sdp');

    if (
        typeof sdp !== 'string' ||
        sdp.length === 0 ||
        sdp.length > MAX_SDP_CHARS
    ) {
        return refuse('sdp must be a non-empty string', requestId);
    }

    return accept({ requestId, sdp, sessionId, type: 'STREAM_ANSWER' });
}

/**
 * Parse and validate a STREAM_ICE command payload. Null and empty string both
 * signal end-of-candidates; an absent field is malformed.
 * @param data - Plain command record.
 * @param requestId - Validated requestId.
 * @returns Frozen ParsedCommand.
 */
function parseStreamIce(
    data: Readonly<Record<string, unknown>>,
    requestId: string | null
): ParsedCommand {
    const sessionId = readSessionId(readOwn(data, 'sessionId'));

    if (sessionId === null) {
        return refuse(SESSION_ID_ERROR, requestId);
    }

    const rawCandidate = readOwn(data, 'candidate');
    let candidate: string | null | undefined;

    if (rawCandidate === null || rawCandidate === '') {
        candidate = null;
    } else if (
        typeof rawCandidate === 'string' &&
        rawCandidate.length <= MAX_CANDIDATE_CHARS
    ) {
        candidate = rawCandidate;
    }

    if (candidate === undefined) {
        return refuse('candidate must be a string or null', requestId);
    }

    const sdpMid = readOptional(data, SDP_MID_FIELD);

    if (sdpMid === undefined) {
        return refuse(SDP_MID_FIELD.error, requestId);
    }

    const sdpMLineIndex = readOptional(data, SDP_MLINE_INDEX_FIELD);

    if (sdpMLineIndex === undefined) {
        return refuse(SDP_MLINE_INDEX_FIELD.error, requestId);
    }

    return accept({
        candidate,
        requestId,
        sdpMid,
        sdpMLineIndex,
        sessionId,
        type: 'STREAM_ICE'
    });
}

/**
 * Parse and validate one of the STREAM_* commands.
 * @param type - Command type name.
 * @param data - Plain command record.
 * @param requestId - Validated requestId.
 * @returns Frozen ParsedCommand, or null when type is not a STREAM_* command.
 */
function parseStreamCommand(
    type: unknown,
    data: Readonly<Record<string, unknown>>,
    requestId: string | null
): ParsedCommand | null {
    switch (type) {
        case 'STREAM_ANSWER':
            return parseStreamAnswer(data, requestId);
        case 'STREAM_ICE':
            return parseStreamIce(data, requestId);
        case 'STREAM_OVERLAY':
            return parseStreamOverlay(data, requestId);
        case 'STREAM_START':
            return parseStreamStart(data, requestId);
        case 'STREAM_STATS':
        case 'STREAM_STOP':
            return accept({ requestId, type });
        case 'STREAM_SYNC_DELAY': {
            const videoSyncDelayMs = readOwn(data, 'videoSyncDelayMs');

            return VIDEO_SYNC_DELAY_FIELD.isValid(videoSyncDelayMs)
                ? accept({ requestId, type, videoSyncDelayMs })
                : refuse(VIDEO_SYNC_DELAY_FIELD.error, requestId);
        }
        default:
            return null;
    }
}

/**
 * Validate one message a sender put on the Dish Cast namespace.
 * @param data - The message payload as CAF delivered it.
 * @returns A frozen command result, or a frozen refusal with its reason.
 */
export function parseCommand(data: unknown): ParsedCommand {
    if (!isRecord(data)) {
        return refuse('message must be a JSON object', null);
    }

    const requestId = readRequestId(readOwn(data, 'requestId'));

    if (requestId === undefined) {
        return refuse(`requestId${ID_SUFFIX}`, null);
    }

    const type = readOwn(data, 'type');

    switch (type) {
        case 'APP_PREPARE': {
            const rawApp = readOwn(data, 'app');
            const app = parseLaunchApp(rawApp === undefined ? data : rawApp);

            return typeof app === 'string'
                ? refuse(app, requestId)
                : accept({ app, requestId, type });
        }
        case 'PING':
        case 'PROBE':
            return accept({ requestId, type });
        case 'STOP':
            return accept({
                reason: readStopReason(readOwn(data, 'reason')),
                requestId,
                type
            });
        default:
            return (
                parseStreamCommand(type, data, requestId) ??
                refuse('unknown message type', requestId)
            );
    }
}
