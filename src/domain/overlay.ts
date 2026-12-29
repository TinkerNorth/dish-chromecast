import type {
    CaptureStrategy,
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

const OVERLAY_TITLE = 'Dish';

/**
 * Construct a frozen OverlayViewModel carrying the shared Dish HUD title.
 * @param phase - Current HUD display phase.
 * @param badges - Frozen badge list.
 * @param lines - Frozen telemetry line list.
 * @returns Frozen OverlayViewModel.
 */
function createOverlayModel(
    phase: OverlayPhase,
    badges: readonly string[],
    lines: readonly string[]
): OverlayViewModel {
    return Object.freeze({ badges, lines, phase, title: OVERLAY_TITLE });
}

const HIDDEN_OVERLAY_MODEL: OverlayViewModel = createOverlayModel(
    'hidden',
    Object.freeze([]),
    Object.freeze([])
);

const PENDING_MODE_BADGES: Readonly<Record<StreamMode, string>> = {
    'webcodecs-dc': 'WC-DC',
    'webrtc-media': 'WEBRTC'
};

const AUDIO_SINK_BADGES: Readonly<Record<ResolvedAudioRenderMode, string>> = {
    mstg: 'MSTG',
    webaudio: 'WA'
};

const CAPTURE_STRATEGY_LABELS: Readonly<Record<CaptureStrategy, string>> = {
    mirror: 'Mirror',
    virtual: 'Virtual'
};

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
 * Format a nullable numeric reading to one decimal place with an optional suffix, or '--'.
 * @param value - Reading or null.
 * @param suffix - Unit suffix such as 'ms' or ''.
 * @returns Compact formatted reading.
 */
function formatFixed(value: number | null, suffix = ''): string {
    return value === null ? '--' : `${value.toFixed(1)}${suffix}`;
}

/**
 * Format a nullable millisecond value to one decimal place or '--'.
 * @param value - Millisecond reading or null.
 * @returns Compact millisecond string.
 */
function formatMs(value: number | null): string {
    return formatFixed(value, 'ms');
}

/**
 * Format a nullable video bitrate in kbps as Mbps or kbps, or '--'.
 * @param kbps - Bitrate in kilobits per second, or null.
 * @returns Compact bitrate string.
 */
function formatBitrate(kbps: number | null): string {
    if (kbps === null || !Number.isFinite(kbps) || kbps < 0) {
        return '--';
    }

    return kbps >= 1000
        ? `${(kbps / 1000).toFixed(1)}Mbps`
        : `${Math.round(kbps)}kbps`;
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
 * Join two optional badge segments with a middle dot when both are present.
 * @param first - Leading badge segment, or null.
 * @param second - Trailing badge segment, or null.
 * @returns Joined badge string, whichever segment is non-null, or null.
 */
function joinBadge(first: string | null, second: string | null): string | null {
    return first !== null && second !== null
        ? `${first} \u00b7 ${second}`
        : (first ?? second);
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

    let layout = '2.0';

    if (metrics.audioChannels === 8) {
        layout = '7.1';
    } else if (metrics.audioChannels === 6) {
        layout = '5.1';
    }

    return joinBadge(
        `${metrics.audioCodec.toUpperCase()} ${layout}`,
        metrics.audioRender === null
            ? null
            : AUDIO_SINK_BADGES[metrics.audioRender]
    );
}

/**
 * Format an optional audio output latency suffix for HUD lines.
 * @param ms - Output or playout latency in milliseconds, or null.
 * @returns Formatted suffix or empty string.
 */
function formatOutPart(ms: number | null): string {
    return ms === null ? '' : `  OUT ${formatMs(ms)}`;
}

/**
 * Format the shared primary video performance line.
 * @param fps - Measured video frame rate, or null.
 * @param bitrateKbps - Video bitrate in kbps, or null.
 * @param e2eMs - End-to-end latency in milliseconds, or null.
 * @param rttMs - Round-trip time in milliseconds, or null.
 * @returns Compact primary HUD telemetry line.
 */
function formatPerfLine(
    fps: number | null,
    bitrateKbps: number | null,
    e2eMs: number | null,
    rttMs: number | null
): string {
    return `FPS ${formatFixed(fps)}  BIT ${formatBitrate(bitrateKbps)}  E2E ${formatMs(e2eMs)}  RTT ${formatMs(rttMs)}`;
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

    return `AUD DEC ${formatMs(metrics.audioDecodeP50Ms)}  E2E ${formatMs(metrics.audioArrivalE2eP50Ms)}  DROP ${metrics.audioFramesDropped}${formatOutPart(metrics.audioOutputLatencyMs)}`;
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

const RESOLUTION_TIERS: Readonly<Record<string, string>> = {
    '1280x720': '720p',
    '1920x1080': '1080p',
    '2560x1440': '1440p',
    '3840x2160': '4K'
};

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

    const key = `${Math.round(width)}x${Math.round(height)}`;

    return RESOLUTION_TIERS[key] ?? key;
}

/**
 * Drop null entries from a candidate string list and freeze the result.
 * @param items - Candidate strings with optional nulls.
 * @returns Frozen array of non-null strings.
 */
function compactStrings(items: readonly (string | null)[]): readonly string[] {
    return Object.freeze(items.filter((item): item is string => item !== null));
}

/**
 * Format the combined video codec and optional capture strategy badge.
 * @param codec - Wire codec or MIME name, or null.
 * @param captureStrategy - Optional capture strategy from Satellite.
 * @returns Formatted codec/strategy badge, or null when both are absent.
 */
function formatCodecStrategyBadge(
    codec: string | null,
    captureStrategy: CaptureStrategy | null
): string | null {
    return joinBadge(
        codec === null ? null : formatVideoCodecBadge(codec),
        captureStrategy === null
            ? null
            : CAPTURE_STRATEGY_LABELS[captureStrategy]
    );
}

/**
 * Format the multi-viewer count badge when more than one viewer shares the screen.
 * @param viewerCount - Active viewer count.
 * @returns Multi-viewer badge text, or null for a single viewer.
 */
function viewerBadge(viewerCount: number): string | null {
    return viewerCount > 1 ? `${viewerCount} VIEWERS` : null;
}

/**
 * Build the visible view model shown before the first metrics arrive.
 * @param snapshot - Latest stream metrics snapshot without metrics.
 * @param phase - Visible or fading HUD phase.
 * @param captureStrategy - Optional capture strategy from Satellite.
 * @param hdr10 - Whether HDR10 was requested on STREAM_START.
 * @param viewerCount - Active viewer count on the shared screen.
 * @returns Frozen OverlayViewModel with the mode badge and stream state.
 */
function buildPendingViewModel(
    snapshot: OverlayMetricsSnapshot,
    phase: OverlayPhase,
    captureStrategy: CaptureStrategy | null,
    hdr10: boolean,
    viewerCount: number
): OverlayViewModel {
    return createOverlayModel(
        phase,
        compactStrings([
            snapshot.mode === null ? null : PENDING_MODE_BADGES[snapshot.mode],
            formatCodecStrategyBadge(null, captureStrategy),
            hdr10 ? 'HDR10' : null,
            viewerBadge(viewerCount)
        ]),
        Object.freeze([`STATE ${snapshot.state.toUpperCase()}`])
    );
}

/**
 * Append the codec, resolution, accurate HDR badge and audio badges shared by
 * both stream modes. Uses live metrics.hdr10 rather than latching the initial
 * STREAM_START flag, and only labels HDR10 when the active renderer preserves
 * 10-bit PQ output (MSTG or WebRTC <video>), reporting HDR->SDR on 8-bit SDR
 * canvas renderers.
 * @param leading - Mode-specific leading badges.
 * @param metrics - Active stream metrics.
 * @param captureStrategy - Optional capture strategy from Satellite.
 * @param preservesHdr10 - Whether the active renderer preserves 10-bit PQ HDR10.
 * @param viewerCount - Active viewer count on the shared screen.
 * @returns Frozen badge list.
 */
function withMediaBadges(
    leading: readonly string[],
    metrics: WebCodecsDcMetrics | WebRtcMediaMetrics,
    captureStrategy: CaptureStrategy | null,
    preservesHdr10: boolean,
    viewerCount: number
): readonly string[] {
    let hdrBadge: string | null = null;

    if (metrics.hdr10) {
        hdrBadge = preservesHdr10 ? 'HDR10' : 'HDR->SDR';
    }

    return compactStrings([
        ...leading,
        formatCodecStrategyBadge(metrics.codec, captureStrategy),
        joinBadge(
            formatOverlayResolution(metrics.frameWidth, metrics.frameHeight),
            hdrBadge
        ),
        formatAudioBadge(metrics),
        viewerBadge(viewerCount)
    ]);
}

/**
 * Format the WebRTC receiver-side audio jitter buffer line used when no
 * DataChannel audio is active.
 * @param metrics - Active WebRTC media metrics.
 * @returns Formatted audio jitter buffer line, or null when unavailable.
 */
function formatWebRtcAudioLine(metrics: WebRtcMediaMetrics): string | null {
    if (
        metrics.audioJbDelayMs === null &&
        metrics.audioPlayoutDelayMs === null
    ) {
        return null;
    }

    return `AUD JB ${formatMs(metrics.audioJbDelayMs)}${formatOutPart(metrics.audioPlayoutDelayMs)}`;
}

/**
 * Build the visible view model for a WebCodecs DataChannel session.
 * @param metrics - Active WebCodecs DataChannel metrics.
 * @param phase - Visible or fading HUD phase.
 * @param captureStrategy - Optional capture strategy from Satellite.
 * @param viewerCount - Active viewer count on the shared screen.
 * @returns Frozen OverlayViewModel.
 */
function buildDcViewModel(
    metrics: WebCodecsDcMetrics,
    phase: OverlayPhase,
    captureStrategy: CaptureStrategy | null,
    viewerCount: number
): OverlayViewModel {
    return createOverlayModel(
        phase,
        withMediaBadges(
            [
                metrics.unorderedVideo ? 'WC-DC U' : 'WC-DC',
                metrics.render.toUpperCase()
            ],
            metrics,
            captureStrategy,
            metrics.render === 'mstg',
            viewerCount
        ),
        compactStrings([
            formatPerfLine(
                metrics.fps,
                metrics.bitrateKbps,
                metrics.presentE2eP50Ms ?? metrics.arrivalE2eP50Ms,
                metrics.rttMs
            ),
            `DEC ${formatMs(metrics.decodeP50Ms)}  DRAW ${formatMs(metrics.drawP50Ms)}  DROP ${metrics.framesDropped}  Q ${metrics.qMax}  IDR ${metrics.keyframeRequests}`,
            formatDcAudioLine(metrics)
        ])
    );
}

/**
 * Build the visible view model for a WebRTC media session.
 * @param metrics - Active WebRTC media metrics.
 * @param phase - Visible or fading HUD phase.
 * @param captureStrategy - Optional capture strategy from Satellite.
 * @param viewerCount - Active viewer count on the shared screen.
 * @returns Frozen OverlayViewModel.
 */
function buildWebRtcViewModel(
    metrics: WebRtcMediaMetrics,
    phase: OverlayPhase,
    captureStrategy: CaptureStrategy | null,
    viewerCount: number
): OverlayViewModel {
    return createOverlayModel(
        phase,
        withMediaBadges(
            ['WEBRTC', 'VIDEO'],
            metrics,
            captureStrategy,
            true,
            viewerCount
        ),
        compactStrings([
            formatPerfLine(
                metrics.fps ?? metrics.rvfcFps,
                metrics.bitrateKbps,
                metrics.e2eP50Ms,
                metrics.rttMs
            ),
            `DEC ${formatMs(metrics.decodeMs)}  JB ${formatMs(metrics.jbDelayMs)}  DROP ${metrics.framesDropped ?? 0}`,
            formatDcAudioLine(metrics) ?? formatWebRtcAudioLine(metrics)
        ])
    );
}

/**
 * Build a deeply frozen view model for the on-screen stream stats HUD.
 * @param mode - Requested overlay display mode.
 * @param snapshot - Latest stream metrics snapshot.
 * @param elapsedSinceRenderMs - Milliseconds since first frame rendered, or null.
 * @param captureStrategy - Optional capture strategy from Satellite.
 * @param hdr10 - Whether 10-bit HDR10 was negotiated on STREAM_START.
 * @param viewerCount - Active viewer count on the shared screen.
 * @returns Deeply frozen OverlayViewModel.
 */
export function buildOverlayViewModel(
    mode: StreamOverlayMode,
    snapshot: OverlayMetricsSnapshot,
    elapsedSinceRenderMs: number | null,
    captureStrategy: CaptureStrategy | null = null,
    hdr10 = false,
    viewerCount = 1
): OverlayViewModel {
    const phase = computeOverlayPhase(mode, elapsedSinceRenderMs);
    const { metrics } = snapshot;

    if (phase === 'hidden') {
        return HIDDEN_OVERLAY_MODEL;
    }

    if (metrics === null) {
        return buildPendingViewModel(
            snapshot,
            phase,
            captureStrategy,
            hdr10,
            viewerCount
        );
    }

    return isWebCodecsDcMetrics(metrics)
        ? buildDcViewModel(metrics, phase, captureStrategy, viewerCount)
        : buildWebRtcViewModel(metrics, phase, captureStrategy, viewerCount);
}
