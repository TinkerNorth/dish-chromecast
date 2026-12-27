import { bytesEqual } from '../domain/bytes';
import {
    deriveDhwcCodecCandidates,
    DHWC_FLAG,
    isSdrDhwcDescription,
    lookupDhwcCodec,
    type DhwcCodecSpec,
    type DhwcFrame
} from '../domain/dhwc';
import { isOvertaken } from '../domain/serialNumber';
import { breakChain, followsChain, mendChain } from './webcodecsDcChain';
import type { DcContext, DcState } from './webcodecsDcContext';
import { decodeChunk, resetVideoPipeline } from './webcodecsDcDecoder';
import type { StreamVideoDecoderConfigLike } from './types';

/*
 * Decode-driven low-latency pacing: healthy hardware decoders commonly hold a
 * flat 2-3 frame pipeline (decodeQueueSize <= 3) with zero backlog growth.
 * Shed stale non-keyframe queues once >= LAG_FRAMES wait continuously for
 * LAG_AFTER_MS or MAX_WAITING_FRAMES pile up at once.
 */
const LAG_AFTER_MS = 350;
const LAG_FRAMES = 4;
const MAX_WAITING_FRAMES = 28;

const HDR10_COLOR_SPACE = {
    fullRange: false,
    matrix: 'bt2020-ncl',
    primaries: 'bt2020',
    transfer: 'pq'
} as const;

const HARDWARE_PREFERENCES = [
    'prefer-hardware',
    'no-preference',
    'prefer-software'
] as const;

/** After so many in a row the decoder is taken for one that does not work. */
const MAX_CONFIG_FAILURES = 3;

type ConfigOutcome =
    'configured' | 'failed' | 'stale' | 'undescribed' | 'unsupported';

interface ConfigCandidate {
    readonly config: StreamVideoDecoderConfigLike;
    readonly key: string;
}

/**
 * Resolve the ordered candidate decoder configs with precomputed per-session
 * cache keys for a DHWC codec, or null when an AVC/HEVC stream has not
 * received its description yet.
 * @param ctx - Session context.
 * @param spec - DHWC codec.
 * @returns Candidate configs, or null when undescribed.
 */
function resolveCandidateConfigs(
    ctx: DcContext,
    spec: DhwcCodecSpec
): readonly ConfigCandidate[] | null {
    const needsDescription = spec.format === 'avc' || spec.format === 'hevc';
    const description = ctx.state.decoderDescription;

    if (needsDescription && description === null) {
        return null;
    }

    const { hdr10 } = ctx.state;
    const candidates = deriveDhwcCodecCandidates(spec, description, hdr10);
    const descField =
        needsDescription && description !== null ? { description } : {};
    const colorField = hdr10 ? { colorSpace: HDR10_COLOR_SPACE } : {};

    return HARDWARE_PREFERENCES.flatMap((hardwareAcceleration) =>
        candidates.map((codec): ConfigCandidate => ({
            config: {
                codec,
                ...colorField,
                ...descField,
                hardwareAcceleration,
                optimizeForLatency: true
            },
            key: `${codec}|${hardwareAcceleration}|${hdr10 ? 1 : 0}`
        }))
    );
}

/**
 * Tell whether the active decoder config's HDR10 colorSpace matches state.hdr10.
 * @param state - Mutable DC session state.
 * @returns True when colorSpace presence matches state.hdr10.
 */
function hasMatchingHdr(state: DcState): boolean {
    return (state.decoderConfig?.colorSpace !== undefined) === state.hdr10;
}

/**
 * Configure the active decoder directly from a supported config.
 * @param ctx - Session context.
 * @param config - Supported decoder config.
 * @param codecId - DHWC codec id being configured.
 */
function configureDecoder(
    ctx: DcContext,
    config: StreamVideoDecoderConfigLike,
    codecId: number
): void {
    ctx.state.decoderConfig = config;
    ctx.state.decoder.configure(config);
    ctx.state.decoderConfiguredCodec = codecId;
    ctx.state.configFailures = 0;
    ctx.state.waitingSinceMs = null;
}

/**
 * Try configuring the active decoder from a cached support verdict, evicting
 * stale entries if configure() throws.
 * @param ctx - Session context.
 * @param candidate - Decoder config candidate and cache key.
 * @param codecId - DHWC codec id being configured.
 * @returns True when configured synchronously from cache, false otherwise.
 */
function configureFromCachedVerdict(
    ctx: DcContext,
    candidate: ConfigCandidate,
    codecId: number
): boolean {
    try {
        configureDecoder(ctx, candidate.config, codecId);

        return true;
    } catch {
        ctx.configSupportCache.delete(candidate.key);

        return false;
    }
}

/**
 * Try configuring the decoder synchronously from cached support results before
 * falling back to async VideoDecoder.isConfigSupported() probing. Stops at the
 * first unprobed candidate so higher-priority levels are never bypassed.
 * @param ctx - Session context.
 * @param spec - DHWC codec.
 * @returns True when configured synchronously from cache.
 */
function tryConfigureFromCache(ctx: DcContext, spec: DhwcCodecSpec): boolean {
    const configs = resolveCandidateConfigs(ctx, spec);

    if (configs === null) {
        return false;
    }

    for (const candidate of configs) {
        const cached = ctx.configSupportCache.get(candidate.key);

        if (cached === undefined) {
            return false;
        }

        if (cached) {
            return configureFromCachedVerdict(ctx, candidate, spec.id);
        }
    }

    return false;
}

/**
 * Configure the decoder for a DHWC codec, reusing per-session cached support
 * verdicts and probing every codec string candidate with every hardware
 * preference until one is supported.
 * @param ctx - Session context.
 * @param spec - DHWC codec.
 * @param generation - Configuration generation that started this attempt.
 * @returns 'unsupported' only when the browser refused every candidate.
 */
async function ensureDecoderConfigured(
    ctx: DcContext,
    spec: DhwcCodecSpec,
    generation: number
): Promise<ConfigOutcome> {
    const configs = resolveCandidateConfigs(ctx, spec);

    if (configs === null) {
        return 'undescribed';
    }

    let refusal: ConfigOutcome = 'unsupported';

    for (const candidate of configs) {
        const cached = ctx.configSupportCache.get(candidate.key);

        if (cached === false) {
            continue;
        }

        if (
            cached === true &&
            configureFromCachedVerdict(ctx, candidate, spec.id)
        ) {
            return 'configured';
        }

        try {
            const support = await ctx.VideoDecoderCtor.isConfigSupported(
                candidate.config
            );
            const supported = support.supported === true;

            ctx.configSupportCache.set(candidate.key, supported);

            if (
                ctx.state.stopped ||
                generation !== ctx.state.configGeneration
            ) {
                return 'stale';
            }

            if (supported) {
                configureDecoder(
                    ctx,
                    support.config ?? candidate.config,
                    spec.id
                );

                return 'configured';
            }
        } catch {
            refusal = 'failed';
        }
    }

    return refusal;
}

/**
 * Copy a frame's payload off the reassembler's reusable scratch ring before
 * parking it across an async VideoDecoder.isConfigSupported() boundary.
 * @param frame - Complete DHWC frame whose payload may alias scratch memory.
 * @returns Detached frame with an owned payload copy.
 */
function detachFrame(frame: DhwcFrame): DhwcFrame {
    return {
        ...frame,
        payload: new Uint8Array(frame.payload)
    };
}

/**
 * Configure the decoder for a keyframe, then decode the frames queued
 * meanwhile. Whether they follow each other was settled when they were queued.
 * @param ctx - Session context.
 * @param spec - DHWC codec.
 * @param key - The keyframe.
 * @param arrivalMs - Client time the keyframe arrived.
 */
async function configureAndDrain(
    ctx: DcContext,
    spec: DhwcCodecSpec,
    key: DhwcFrame,
    arrivalMs: number
): Promise<void> {
    const { pendingDuringConfig, state } = ctx;
    const generation = state.configGeneration;

    state.configuringCodec = spec.id;
    pendingDuringConfig.push({ arrivalMs, frame: detachFrame(key) });

    const outcome = await ensureDecoderConfigured(ctx, spec, generation);

    if (state.stopped || generation !== state.configGeneration) {
        return;
    }

    const queued = pendingDuringConfig.splice(0);

    state.configuringCodec = null;
    state.configFailures += outcome === 'failed' ? 1 : 0;

    if (outcome === 'unsupported') {
        ctx.health.reportFailed('unsupported');
    } else if (outcome === 'configured') {
        const refused = queued.findIndex(
            (item) => !decodeChunk(ctx, item.frame, item.arrivalMs)
        );

        state.framesDropped += refused === -1 ? 0 : queued.length - refused - 1;
    } else if (state.configFailures === MAX_CONFIG_FAILURES) {
        ctx.health.reportFailed('decoder-failed');
    } else {
        state.framesDropped += queued.length;
        breakChain(
            ctx,
            'missing-keyframe',
            state.lastFrameId,
            ctx.scope.performance.now()
        );
    }
}

/**
 * Update HDR10 state from explicit DHWC_FLAG.HDR10 signaling without latching
 * one-way: once a sender signals HDR10 via flags, clearing the flag cleanly
 * reverts back to SDR.
 * @param state - Mutable DC session state.
 * @param frame - Incoming DESC or KEY frame.
 */
function syncHdr10FromFrame(state: DcState, frame: DhwcFrame): void {
    if ((frame.flags & DHWC_FLAG.HDR10) !== 0) {
        state.hdr10Signaled = true;
        state.hdr10 = true;
    } else if (state.hdr10Signaled) {
        state.hdr10 = false;
    }
}

/**
 * Apply an avcC/hvcC DESC frame: the description the decoder is configured
 * with, or about to be, is a zero-stall no-op when HDR10 state also matches;
 * a changed description or HDR10 <-> SDR transition resets the pipeline.
 * @param ctx - Session context.
 * @param frame - Complete DESC frame.
 * @param isReady - Whether the decoder is configured for its codec.
 */
function applyDescription(
    ctx: DcContext,
    frame: DhwcFrame,
    isReady: boolean
): void {
    const { state } = ctx;
    const prevHdr10 = state.hdr10;

    syncHdr10FromFrame(state, frame);

    if (
        !state.hdr10Signaled &&
        state.hdr10 &&
        isSdrDhwcDescription(frame.codec, frame.payload)
    ) {
        state.hdr10 = false;
    }

    const sameHdr =
        prevHdr10 === state.hdr10 && (!isReady || hasMatchingHdr(state));

    if (
        (isReady || state.configuringCodec === frame.codec) &&
        sameHdr &&
        bytesEqual(state.decoderDescription, frame.payload)
    ) {
        return;
    }

    state.decoderDescription = new Uint8Array(frame.payload);
    resetVideoPipeline(ctx);

    if (state.decoder.state === 'configured') {
        try {
            state.decoder.reset();
        } catch {
            // Ignore reset races before reconfiguration.
        }
    }
}

/**
 * Take a keyframe: it replaces whatever waits for the decoder, and starts a
 * configuration when none for its codec is done or under way.
 * @param ctx - Session context.
 * @param frame - Complete keyframe.
 * @param arrivalMs - Client time the keyframe arrived.
 * @param spec - DHWC codec, or null for the one the decoder is configured for.
 */
function acceptKeyframe(
    ctx: DcContext,
    frame: DhwcFrame,
    arrivalMs: number,
    spec: DhwcCodecSpec | null
): void {
    const { pendingDuringConfig, state } = ctx;

    mendChain(ctx, frame.frameId);
    state.framesDropped += pendingDuringConfig.length;
    pendingDuringConfig.length = 0;

    if (state.configuringCodec === spec?.id) {
        pendingDuringConfig.push({ arrivalMs, frame: detachFrame(frame) });

        return;
    }

    // One that is under way is for another codec, which nobody sends any more.
    state.configGeneration += 1;
    state.configuringCodec = null;

    if (spec === null || tryConfigureFromCache(ctx, spec)) {
        decodeChunk(ctx, frame, arrivalMs);
    } else {
        void configureAndDrain(ctx, spec, frame, arrivalMs);
    }
}

/**
 * Look at what waits before one more frame does, and tell whether that is more
 * than a burst.
 * @param ctx - Session context.
 * @param waiting - Frames that wait for the decoder or its configuration.
 * @param nowMs - Current client time.
 * @returns True when the decoder lags.
 */
function lags(ctx: DcContext, waiting: number, nowMs: number): boolean {
    const { state } = ctx;

    state.waitingSinceMs =
        waiting < LAG_FRAMES ? null : (state.waitingSinceMs ?? nowMs);

    return (
        waiting >= MAX_WAITING_FRAMES ||
        nowMs - (state.waitingSinceMs ?? nowMs) >= LAG_AFTER_MS
    );
}

/**
 * Take a delta that follows the chain: decode it, or queue it while the
 * decoder is configured. One that is too much for either breaks the chain.
 * Only a decoder that lags is the sender's business: a slow configuration ends.
 * @param ctx - Session context.
 * @param frame - Complete delta.
 * @param arrivalMs - Client time the delta arrived.
 * @param spec - DHWC codec, or null for the one the decoder is configured for.
 * @param isTooMuch - Whether more waits already than a burst explains.
 */
function acceptDelta(
    ctx: DcContext,
    frame: DhwcFrame,
    arrivalMs: number,
    spec: DhwcCodecSpec | null,
    isTooMuch: boolean
): void {
    const { pendingDuringConfig, state } = ctx;

    if (!followsChain(ctx, frame.frameId, arrivalMs)) {
        return;
    }

    if (isTooMuch || (spec !== null && state.configuringCodec !== spec.id)) {
        state.decoderLags = isTooMuch && spec === null;
        state.framesDropped += 1;
        breakChain(
            ctx,
            spec === null ? 'decoder-backlog' : 'missing-keyframe',
            frame.frameId,
            arrivalMs
        );

        return;
    }

    state.lastFrameId = frame.frameId;

    if (spec === null) {
        decodeChunk(ctx, frame, arrivalMs);
    } else {
        pendingDuringConfig.push({ arrivalMs, frame: detachFrame(frame) });
    }
}

/**
 * Dispatch one complete DHWC frame: a description, a keyframe or a delta.
 * @param ctx - Session context.
 * @param frame - Complete DHWC frame.
 * @param arrivalMs - Client time the last chunk arrived.
 */
export function onCompleteFrame(
    ctx: DcContext,
    frame: DhwcFrame,
    arrivalMs: number
): void {
    const { state } = ctx;

    if (state.stopped) {
        return;
    }

    const isDesc = (frame.flags & DHWC_FLAG.DESC) !== 0;
    const isKey = (frame.flags & DHWC_FLAG.KEY) !== 0;

    if (isKey) {
        syncHdr10FromFrame(state, frame);
    }

    const hdrMatches = !isKey || hasMatchingHdr(state);
    const isReady =
        state.decoderConfiguredCodec === frame.codec &&
        state.decoder.state === 'configured' &&
        hdrMatches;
    const spec = isReady ? null : lookupDhwcCodec(frame.codec);

    if (!isReady && spec === null) {
        ctx.health.reportFailed('unsupported');

        return;
    }

    // While the picture goes on, it never goes back.
    if (!state.chainBroken && isOvertaken(frame.frameId, state.lastFrameId)) {
        state.framesDropped += 1;

        return;
    }

    if (isDesc) {
        applyDescription(ctx, frame, isReady);

        return;
    }

    const isTooMuch = lags(
        ctx,
        isReady
            ? state.decoder.decodeQueueSize
            : ctx.pendingDuringConfig.length,
        arrivalMs
    );

    if (isKey) {
        acceptKeyframe(ctx, frame, arrivalMs, spec);
    } else {
        acceptDelta(ctx, frame, arrivalMs, spec, isTooMuch);
    }
}
