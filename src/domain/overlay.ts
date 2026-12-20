import type {
    ResolvedAudioRenderMode,
    StreamMode,
    StreamOverlayMode,
    StreamState,
    WebCodecsDcMetrics,
    WebRtcMediaMetrics
} from './protocol';

interface DcAudioMetricsFields {
    readonly audioArrivalE2eP50Ms: number | null;
    readonly audioChannels: number | null;
    readonly audioCodec: string | null;
    readonly audioDecodeP50Ms: number | null;
    readonly audioError: string | null;
    readonly audioFramesDecoded: number;
    readonly audioFramesDropped: number;
    readonly audioOutputLatencyMs: number | null;
    readonly audioRender: ResolvedAudioRenderMode | null;
}

export const OVERLAY_INTRO_HOLD_MS = 8000;
export const OVERLAY_INTRO_FADE_MS = 1200;
export const OVERLAY_REFRESH_MS = 500;

const HIDDEN_OVERLAY_MODEL: OverlayViewModel = Object.freeze({
    badges: Object.freeze([]),
    lines: Object.freeze([]),
    phase: 'hidden',
    title: 'Dish'
});

export type OverlayPhase = 'fading' | 'hidden' | 'visible';

export interface OverlayMetricsSnapshot {
    readonly metrics: WebCodecsDcMetrics | WebRtcMediaMetrics | null;
    readonly mode: StreamMode | null;
    readonly state: StreamState;
}

export interface OverlayViewModel {
    readonly badges: readonly string[];
    readonly lines: readonly string[];
    readonly phase: OverlayPhase;
    readonly title: string;
}

/**
 * Narrow a stream metrics union to WebCodecs DataChannel metrics.
 * @param metrics - Active stream metrics object.
 * @returns True when the metrics belong to a webcodecs-dc session.
 */
function isWebCodecsDcMetrics(
    metrics: WebCodecsDcMetrics | WebRtcMediaMetrics
): metrics is WebCodecsDcMetrics {
    return 'render' in metrics;
}

/**
 * Format a nullable millisecond value to one decimal place or '--'.
 * @param value - Millisecond reading or null.
 * @returns Compact millisecond string.
 */
function formatMs(value: number | null): string {
    return value === null ? '--' : `${value.toFixed(1)}ms`;
}

/**
 * Format a nullable frame rate reading to one decimal place or '--'.
 * @param value - Frames per second or null.
 * @returns Compact frame rate string.
 */
function formatFps(value: number | null): string {
    return value === null ? '--' : value.toFixed(1);
}

/**
 * Normalize a WebCodecs or WebRTC video codec name into a concise badge label.
 * @param codec - Wire codec or MIME name.
 * @returns Concise uppercase codec badge.
 */
function formatVideoCodecBadge(codec: string): string {
    if (codec.startsWith('h264')) {
        return 'H264';
    }

    if (codec.startsWith('hevc')) {
        return 'HEVC';
    }

    if (codec.startsWith('video/')) {
        return codec.slice('video/'.length).toUpperCase();
    }

    return codec.toUpperCase();
}

/**
 * Build a concise audio badge summarizing codec, channel layout and sink.
 * @param metrics - Active WebCodecs or hybrid DataChannel audio metrics.
 * @returns Audio summary badge or null when DataChannel audio is inactive.
 */
function formatAudioBadge(metrics: DcAudioMetricsFields): string | null {
    if (metrics.audioCodec === null) {
        return null;
    }

    const codec = metrics.audioCodec.toUpperCase();
    const layout = metrics.audioChannels === 6 ? '5.1' : '2.0';
    const sink =
        metrics.audioRender === 'mstg'
            ? 'MSTG'
            : metrics.audioRender === 'webaudio'
              ? 'WA'
              : null;

    return sink === null
        ? `${codec} ${layout}`
        : `${codec} ${layout} \u00b7 ${sink}`;
}

/**
 * Format the WebCodecs DataChannel audio HUD telemetry line when active.
 * @param metrics - Active WebCodecs or hybrid DataChannel audio metrics.
 * @returns Formatted audio status line, or null when DataChannel audio is inactive.
 */
function formatDcAudioLine(metrics: DcAudioMetricsFields): string | null {
    if (metrics.audioError !== null) {
        return `AUD ERR ${metrics.audioError}`;
    }

    if (
        metrics.audioCodec === null &&
        metrics.audioRender === null &&
        metrics.audioFramesDecoded === 0 &&
        metrics.audioFramesDropped === 0
    ) {
        return null;
    }

    const outPart =
        metrics.audioOutputLatencyMs === null
            ? ''
            : `  OUT ${formatMs(metrics.audioOutputLatencyMs)}`;

    return `AUD DEC ${formatMs(metrics.audioDecodeP50Ms)}  E2E ${formatMs(metrics.audioArrivalE2eP50Ms)}  DROP ${metrics.audioFramesDropped}${outPart}`;
}

/**
 * Compute the display visibility phase of the on-screen HUD for a given mode
 * and elapsed milliseconds since the first frame rendered.
 * @param mode - Configured overlay mode (off, intro or pinned).
 * @param elapsedSinceRenderMs - Elapsed milliseconds since rendering began, or null.
 * @returns Current OverlayPhase (hidden, visible or fading).
 */
export function computeOverlayPhase(
    mode: StreamOverlayMode,
    elapsedSinceRenderMs: number | null
): OverlayPhase {
    if (mode === 'off') {
        return 'hidden';
    }

    if (mode === 'pinned') {
        return 'visible';
    }

    if (
        elapsedSinceRenderMs === null ||
        !Number.isFinite(elapsedSinceRenderMs)
    ) {
        return 'hidden';
    }

    if (elapsedSinceRenderMs < OVERLAY_INTRO_HOLD_MS) {
        return 'visible';
    }

    if (elapsedSinceRenderMs < OVERLAY_INTRO_HOLD_MS + OVERLAY_INTRO_FADE_MS) {
        return 'fading';
    }

    return 'hidden';
}

/**
 * Format frame dimensions into standard broadcast tier labels or WxH.
 * @param width - Frame display width in pixels, or null.
 * @param height - Frame display height in pixels, or null.
 * @returns Resolution tier label ('4K', '1440p', '1080p', '720p', 'WxH'), or null.
 */
export function formatOverlayResolution(
    width: number | null,
    height: number | null
): string | null {
    if (
        width === null ||
        height === null ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
    ) {
        return null;
    }

    const w = Math.round(width);
    const h = Math.round(height);

    if (w === 3840 && h === 2160) {
        return '4K';
    }

    if (w === 2560 && h === 1440) {
        return '1440p';
    }

    if (w === 1920 && h === 1080) {
        return '1080p';
    }

    if (w === 1280 && h === 720) {
        return '720p';
    }

    return `${w}x${h}`;
}

/**
 * Build a deeply frozen view model for the on-screen stream stats HUD.
 * @param mode - Requested overlay display mode.
 * @param snapshot - Latest stream metrics snapshot.
 * @param elapsedSinceRenderMs - Milliseconds since first frame rendered, or null.
 * @returns Deeply frozen OverlayViewModel.
 */
export function buildOverlayViewModel(
    mode: StreamOverlayMode,
    snapshot: OverlayMetricsSnapshot,
    elapsedSinceRenderMs: number | null
): OverlayViewModel {
    const phase = computeOverlayPhase(mode, elapsedSinceRenderMs);
    const title = 'Dish';

    if (phase === 'hidden') {
        return HIDDEN_OVERLAY_MODEL;
    }

    const { metrics } = snapshot;

    if (metrics === null) {
        const badges: string[] = [];

        if (snapshot.mode === 'webcodecs-dc') {
            badges.push('WC-DC');
        } else if (snapshot.mode === 'webrtc-media') {
            badges.push('WEBRTC');
        }

        return Object.freeze({
            badges: Object.freeze(badges),
            lines: Object.freeze([`STATE ${snapshot.state.toUpperCase()}`]),
            phase,
            title
        });
    }

    if (isWebCodecsDcMetrics(metrics)) {
        const badges: string[] = [
            metrics.unorderedVideo ? 'WC-DC U' : 'WC-DC',
            metrics.render.toUpperCase()
        ];

        if (metrics.codec !== null) {
            badges.push(formatVideoCodecBadge(metrics.codec));
        }

        const resolution = formatOverlayResolution(
            metrics.frameWidth,
            metrics.frameHeight
        );

        if (resolution !== null) {
            badges.push(resolution);
        }

        const audioBadge = formatAudioBadge(metrics);

        if (audioBadge !== null) {
            badges.push(audioBadge);
        }

        const lines: string[] = [
            `FPS ${formatFps(metrics.fps)}  E2E ${formatMs(metrics.presentE2eP50Ms ?? metrics.arrivalE2eP50Ms)}  RTT ${formatMs(metrics.rttMs)}`,
            `DEC ${formatMs(metrics.decodeP50Ms)}  DRAW ${formatMs(metrics.drawP50Ms)}  DROP ${metrics.framesDropped}  Q ${metrics.qMax}  IDR ${metrics.keyframeRequests}`
        ];

        const dcAudioLine = formatDcAudioLine(metrics);

        if (dcAudioLine !== null) {
            lines.push(dcAudioLine);
        }

        return Object.freeze({
            badges: Object.freeze(badges),
            lines: Object.freeze(lines),
            phase,
            title
        });
    }

    const badges: string[] = ['WEBRTC', 'VIDEO'];

    if (metrics.codec !== null) {
        badges.push(formatVideoCodecBadge(metrics.codec));
    }

    const resolution = formatOverlayResolution(
        metrics.frameWidth,
        metrics.frameHeight
    );

    if (resolution !== null) {
        badges.push(resolution);
    }

    const audioBadge = formatAudioBadge(metrics);

    if (audioBadge !== null) {
        badges.push(audioBadge);
    }

    const lines: string[] = [
        `FPS ${formatFps(metrics.fps ?? metrics.rvfcFps)}  E2E ${formatMs(metrics.e2eP50Ms)}  RTT ${formatMs(metrics.rttMs)}`,
        `DEC ${formatMs(metrics.decodeMs)}  JB ${formatMs(metrics.jbDelayMs)}  DROP ${metrics.framesDropped ?? 0}`
    ];
    const dcAudioLine = formatDcAudioLine(metrics);

    if (dcAudioLine !== null) {
        lines.push(dcAudioLine);
    } else if (
        metrics.audioJbDelayMs !== null ||
        metrics.audioPlayoutDelayMs !== null
    ) {
        const outPart =
            metrics.audioPlayoutDelayMs === null
                ? ''
                : `  OUT ${formatMs(metrics.audioPlayoutDelayMs)}`;

        lines.push(`AUD JB ${formatMs(metrics.audioJbDelayMs)}${outPart}`);
    }

    return Object.freeze({
        badges: Object.freeze(badges),
        lines: Object.freeze(lines),
        phase,
        title
    });
}
