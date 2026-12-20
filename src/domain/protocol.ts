import type { CapabilityReport } from './report';

export const DISH_NAMESPACE = 'urn:x-cast:com.tinkernorth.dish';

const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/u;
const MAX_CANDIDATE_CHARS = 2048;
const MAX_HINT_MS = 4000;
const MAX_SDP_CHARS = 65_536;
const MAX_SDP_MID_CHARS = 256;
const MAX_SDP_MLINE_INDEX = 65_535;
const MAX_VIDEO_SYNC_DELAY_MS = 500;

export type CommandType =
    | 'PING'
    | 'PROBE'
    | 'STOP'
    | 'STREAM_ANSWER'
    | 'STREAM_ICE'
    | 'STREAM_START'
    | 'STREAM_STATS'
    | 'STREAM_STOP'
    | 'STREAM_SYNC_DELAY';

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

export interface SimpleCommand {
    readonly requestId: string | null;
    readonly type: 'PING' | 'PROBE' | 'STOP' | 'STREAM_STATS' | 'STREAM_STOP';
}

export interface StreamStartCommand {
    readonly audio: boolean;
    readonly audioRender: WebCodecsAudioRenderMode;
    readonly dcAudio: boolean;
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
    | SimpleCommand
    | StreamAnswerCommand
    | StreamIceCommand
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
          readonly message: string;
          readonly requestId: string | null;
          readonly type: 'ERROR';
      }
    | {
          readonly phase: ReceiverPhase;
          readonly requestId: string | null;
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
 * Narrow an unknown value to a plain object record.
 * @param value - Candidate value.
 * @returns True when value is a non-null, non-array object.
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read an own property from a record without walking its prototype chain.
 * @param record - Plain object record.
 * @param key - Property name to inspect.
 * @returns The own property value, or undefined when absent.
 */
function readOwn(
    record: Readonly<Record<string, unknown>>,
    key: string
): unknown {
    return Object.prototype.hasOwnProperty.call(record, key)
        ? record[key]
        : undefined;
}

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

    return typeof value === 'string' && ID_PATTERN.test(value)
        ? value
        : undefined;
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
 * Tell whether a value is a supported stream presentation mode.
 * @param value - Candidate present field.
 * @returns True for immediate or raf.
 */
function isStreamPresentMode(value: unknown): value is StreamPresentMode {
    return value === 'immediate' || value === 'raf';
}

/**
 * Tell whether a value is a valid video sync delay integer in [0, 500].
 * @param value - Candidate videoSyncDelayMs field.
 * @returns True for finite integers between 0 and 500 inclusive.
 */
function isValidVideoSyncDelayMs(value: unknown): value is number {
    return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= MAX_VIDEO_SYNC_DELAY_MS
    );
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

    const renderRaw = readOwn(data, 'render');
    let render: StreamRenderMode;

    if (mode === 'webrtc-media') {
        if (
            renderRaw === undefined ||
            renderRaw === null ||
            renderRaw === 'auto' ||
            renderRaw === 'video'
        ) {
            render = 'video';
        } else {
            return refuse(
                'render must be auto or video for webrtc-media',
                requestId
            );
        }
    } else if (
        renderRaw === undefined ||
        renderRaw === null ||
        renderRaw === 'auto'
    ) {
        render = 'auto';
    } else if (isWebCodecsRenderMode(renderRaw)) {
        render = renderRaw;
    } else {
        return refuse(
            'render must be auto, 2d, webgl2, webgpu or mstg for webcodecs-dc',
            requestId
        );
    }

    const presentRaw = readOwn(data, 'present');
    let present: StreamPresentMode;

    if (presentRaw === undefined || presentRaw === null) {
        present = 'immediate';
    } else if (isStreamPresentMode(presentRaw)) {
        present = presentRaw;
    } else {
        return refuse('present must be immediate or raf', requestId);
    }

    const audioRaw = readOwn(data, 'audio');
    let audio: boolean;

    if (audioRaw === undefined || audioRaw === null) {
        audio = false;
    } else if (typeof audioRaw === 'boolean') {
        audio = audioRaw;
    } else {
        return refuse('audio must be a boolean', requestId);
    }

    const audioRenderRaw = readOwn(data, 'audioRender');
    let audioRender: WebCodecsAudioRenderMode;

    if (audioRenderRaw === undefined || audioRenderRaw === null) {
        audioRender = 'auto';
    } else if (isWebCodecsAudioRenderMode(audioRenderRaw)) {
        audioRender = audioRenderRaw;
    } else {
        return refuse('audioRender must be auto, mstg or webaudio', requestId);
    }

    const overlayRaw = readOwn(data, 'overlay');
    let overlay: StreamOverlayMode;

    if (overlayRaw === undefined || overlayRaw === null) {
        overlay = 'off';
    } else if (isStreamOverlayMode(overlayRaw)) {
        overlay = overlayRaw;
    } else {
        return refuse('overlay must be off, intro or pinned', requestId);
    }

    const unorderedVideoRaw = readOwn(data, 'unorderedVideo');
    let unorderedVideo: boolean;

    if (unorderedVideoRaw === undefined || unorderedVideoRaw === null) {
        unorderedVideo = false;
    } else if (typeof unorderedVideoRaw === 'boolean') {
        unorderedVideo = unorderedVideoRaw;
    } else {
        return refuse('unorderedVideo must be a boolean', requestId);
    }

    const dcAudioRaw = readOwn(data, 'dcAudio');
    let dcAudio: boolean;

    if (dcAudioRaw === undefined || dcAudioRaw === null) {
        dcAudio = false;
    } else if (typeof dcAudioRaw === 'boolean') {
        dcAudio = dcAudioRaw;
    } else {
        return refuse('dcAudio must be a boolean', requestId);
    }

    const hintRaw = readOwn(data, 'hintMs');
    let hintMs: number | null;

    if (hintRaw === undefined || hintRaw === null) {
        hintMs = null;
    } else if (
        typeof hintRaw === 'number' &&
        Number.isFinite(hintRaw) &&
        hintRaw >= 0 &&
        hintRaw <= MAX_HINT_MS
    ) {
        hintMs = hintRaw;
    } else {
        return refuse(
            'hintMs must be a finite number between 0 and 4000',
            requestId
        );
    }

    const videoSyncDelayRaw = readOwn(data, 'videoSyncDelayMs');
    let videoSyncDelayMs: number;

    if (videoSyncDelayRaw === undefined || videoSyncDelayRaw === null) {
        videoSyncDelayMs = 0;
    } else if (isValidVideoSyncDelayMs(videoSyncDelayRaw)) {
        videoSyncDelayMs = videoSyncDelayRaw;
    } else {
        return refuse(
            'videoSyncDelayMs must be an integer between 0 and 500',
            requestId
        );
    }

    return Object.freeze({
        command: Object.freeze({
            audio,
            audioRender,
            dcAudio,
            hintMs,
            mode,
            overlay,
            present,
            render,
            requestId,
            type: 'STREAM_START',
            unorderedVideo,
            videoSyncDelayMs
        }),
        ok: true
    });
}

/**
 * Parse and validate a STREAM_SYNC_DELAY command payload.
 * @param data - Plain command record.
 * @param requestId - Validated requestId.
 * @returns Frozen ParsedCommand.
 */
function parseStreamSyncDelay(
    data: Readonly<Record<string, unknown>>,
    requestId: string | null
): ParsedCommand {
    const videoSyncDelayRaw = readOwn(data, 'videoSyncDelayMs');

    if (!isValidVideoSyncDelayMs(videoSyncDelayRaw)) {
        return refuse(
            'videoSyncDelayMs must be an integer between 0 and 500',
            requestId
        );
    }

    return Object.freeze({
        command: Object.freeze({
            requestId,
            type: 'STREAM_SYNC_DELAY',
            videoSyncDelayMs: videoSyncDelayRaw
        }),
        ok: true
    });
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
        return refuse(
            'sessionId must be 1-64 letters, digits or _.:-',
            requestId
        );
    }

    const sdp = readOwn(data, 'sdp');

    if (
        typeof sdp !== 'string' ||
        sdp.length === 0 ||
        sdp.length > MAX_SDP_CHARS
    ) {
        return refuse('sdp must be a non-empty string', requestId);
    }

    return Object.freeze({
        command: Object.freeze({
            requestId,
            sdp,
            sessionId,
            type: 'STREAM_ANSWER'
        }),
        ok: true
    });
}

/**
 * Parse and validate a STREAM_ICE command payload.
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
        return refuse(
            'sessionId must be 1-64 letters, digits or _.:-',
            requestId
        );
    }

    const candidateRaw = readOwn(data, 'candidate');
    let candidate: string | null;

    if (candidateRaw === null || candidateRaw === '') {
        candidate = null;
    } else if (
        typeof candidateRaw === 'string' &&
        candidateRaw.length <= MAX_CANDIDATE_CHARS
    ) {
        candidate = candidateRaw;
    } else {
        return refuse('candidate must be a string or null', requestId);
    }

    const sdpMidRaw = readOwn(data, 'sdpMid');
    let sdpMid: string | null;

    if (sdpMidRaw === undefined || sdpMidRaw === null) {
        sdpMid = null;
    } else if (
        typeof sdpMidRaw === 'string' &&
        sdpMidRaw.length <= MAX_SDP_MID_CHARS
    ) {
        sdpMid = sdpMidRaw;
    } else {
        return refuse('sdpMid must be a string or null', requestId);
    }

    const sdpMLineIndexRaw = readOwn(data, 'sdpMLineIndex');
    let sdpMLineIndex: number | null;

    if (sdpMLineIndexRaw === undefined || sdpMLineIndexRaw === null) {
        sdpMLineIndex = null;
    } else if (
        typeof sdpMLineIndexRaw === 'number' &&
        Number.isInteger(sdpMLineIndexRaw) &&
        sdpMLineIndexRaw >= 0 &&
        sdpMLineIndexRaw <= MAX_SDP_MLINE_INDEX
    ) {
        sdpMLineIndex = sdpMLineIndexRaw;
    } else {
        return refuse(
            'sdpMLineIndex must be an integer between 0 and 65535',
            requestId
        );
    }

    return Object.freeze({
        command: Object.freeze({
            candidate,
            requestId,
            sdpMid,
            sdpMLineIndex,
            sessionId,
            type: 'STREAM_ICE'
        }),
        ok: true
    });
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
        return refuse('requestId must be 1-64 letters, digits or _.:-', null);
    }

    const type = readOwn(data, 'type');

    if (
        type === 'PING' ||
        type === 'PROBE' ||
        type === 'STOP' ||
        type === 'STREAM_STATS' ||
        type === 'STREAM_STOP'
    ) {
        return Object.freeze({
            command: Object.freeze({ requestId, type }),
            ok: true
        });
    }

    if (type === 'STREAM_START') {
        return parseStreamStart(data, requestId);
    }

    if (type === 'STREAM_ANSWER') {
        return parseStreamAnswer(data, requestId);
    }

    if (type === 'STREAM_ICE') {
        return parseStreamIce(data, requestId);
    }

    if (type === 'STREAM_SYNC_DELAY') {
        return parseStreamSyncDelay(data, requestId);
    }

    return refuse('unknown message type', requestId);
}
