import { bytesEqual } from '../domain/bytes';
import {
    deriveDhwcCodecCandidates,
    DHWC_FLAG,
    lookupDhwcCodec,
    type DhwcCodecSpec,
    type DhwcFrame
} from '../domain/dhwc';
import { breakChain, followsChain, mendChain } from './webcodecsDcChain';
import type { DcContext, DcVideoChunk } from './webcodecsDcContext';
import { decodeChunk, resetVideoPipeline } from './webcodecsDcDecoder';
import type { StreamVideoDecoderConfigLike } from './types';

/**
 * Most frames that may wait for the decoder, in its own queue or for its
 * configuration. More would only make it start behind: the frame after them
 * would find its queue full and break the chain all the same.
 */
const MAX_DECODER_QUEUE_SIZE = 3;

const HARDWARE_PREFERENCES = Object.freeze([
    'prefer-hardware',
    'no-preference',
    'prefer-software'
] as const);

type ConfigOutcome = 'configured' | 'failed' | 'stale' | 'unsupported';

/**
 * Expand codec string candidates into the ordered decoder config probe list
 * (each codec tried with every hardware preference in turn).
 * @param candidates - Codec strings in preference order.
 * @param description - avcC/hvcC description, or null when not required.
 * @returns Ordered decoder configs to probe.
 */
function buildDecoderConfigs(
    candidates: readonly string[],
    description: Uint8Array | null
): readonly StreamVideoDecoderConfigLike[] {
    return candidates.flatMap((codec) =>
        HARDWARE_PREFERENCES.map(
            (preference): StreamVideoDecoderConfigLike => ({
                codec,
                hardwareAcceleration: preference,
                optimizeForLatency: true,
                ...(description === null ? {} : { description })
            })
        )
    );
}

/**
 * Probe one decoder config and configure the active decoder when supported.
 * @param ctx - Session context.
 * @param config - Candidate decoder config.
 * @param codecId - DHWC codec id being configured.
 * @param generation - Configuration generation that started this probe.
 * @returns Probe outcome; 'failed' when the browser could not say.
 */
async function probeDecoderConfig(
    ctx: DcContext,
    config: StreamVideoDecoderConfigLike,
    codecId: number,
    generation: number
): Promise<ConfigOutcome> {
    try {
        const support = await ctx.VideoDecoderCtor.isConfigSupported(config);

        if (ctx.state.stopped || generation !== ctx.state.configGeneration) {
            return 'stale';
        }

        if (support.supported !== true) {
            return 'unsupported';
        }

        ctx.state.decoder.configure(support.config ?? config);
        ctx.state.decoderConfiguredCodec = codecId;

        return 'configured';
    } catch {
        return 'failed';
    }
}

/**
 * Configure the decoder for a DHWC codec, trying every codec string candidate
 * with every hardware preference until one is supported.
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
    const needsDescription = spec.format === 'avc' || spec.format === 'hevc';
    const description = ctx.state.decoderDescription;

    if (needsDescription && description === null) {
        return 'failed';
    }

    const configs = buildDecoderConfigs(
        deriveDhwcCodecCandidates(spec, description),
        needsDescription ? description : null
    );
    let refusal: ConfigOutcome = 'unsupported';

    for (const config of configs) {
        const outcome = await probeDecoderConfig(
            ctx,
            config,
            spec.id,
            generation
        );

        if (outcome === 'configured' || outcome === 'stale') {
            return outcome;
        }

        if (outcome === 'failed') {
            refusal = outcome;
        }
    }

    return refusal;
}

/**
 * Report that this device cannot play what the sender sends: the stream ends.
 * @param ctx - Session context.
 */
function failUnsupported(ctx: DcContext): void {
    ctx.state.videoFailed = true;
    ctx.health.reportFailed('unsupported');
}

/**
 * Configure the decoder for a keyframe, then decode the frames queued
 * meanwhile. Whether they follow each other was settled when they were queued.
 * @param ctx - Session context.
 * @param spec - DHWC codec.
 * @param key - The keyframe.
 */
async function configureAndDrain(
    ctx: DcContext,
    spec: DhwcCodecSpec,
    key: DcVideoChunk
): Promise<void> {
    const { pendingDuringConfig, state } = ctx;
    const generation = state.configGeneration;

    state.configuringCodec = spec.id;
    pendingDuringConfig.push(key);

    const outcome = await ensureDecoderConfigured(ctx, spec, generation);

    if (state.stopped || generation !== state.configGeneration) {
        return;
    }

    const queued = pendingDuringConfig.splice(0);

    state.configuringCodec = null;

    if (outcome === 'unsupported') {
        failUnsupported(ctx);
    } else if (outcome === 'configured') {
        const refused = queued.findIndex((chunk) => !decodeChunk(ctx, chunk));

        state.framesDropped += refused === -1 ? 0 : queued.length - refused - 1;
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
 * Apply an avcC/hvcC DESC frame: the description the decoder is configured
 * with, or about to be, is a zero-stall no-op, a changed one resets the
 * pipeline and decoder.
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
    const nextDescription = new Uint8Array(frame.payload);

    if (
        (isReady || state.configuringCodec === frame.codec) &&
        bytesEqual(state.decoderDescription, nextDescription)
    ) {
        return;
    }

    state.decoderDescription = nextDescription;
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
 * @param chunk - Complete keyframe.
 * @param spec - DHWC codec, or null for the one the decoder is configured for.
 */
function acceptKeyframe(
    ctx: DcContext,
    chunk: DcVideoChunk,
    spec: DhwcCodecSpec | null
): void {
    const { pendingDuringConfig, state } = ctx;

    mendChain(ctx, chunk.frameId);
    state.framesDropped += pendingDuringConfig.length;
    pendingDuringConfig.length = 0;

    if (spec === null) {
        decodeChunk(ctx, chunk);
    } else if (state.configuringCodec === spec.id) {
        pendingDuringConfig.push(chunk);
    } else {
        state.configGeneration += 1;
        void configureAndDrain(ctx, spec, chunk);
    }
}

/**
 * Take a delta that follows the chain: decode it, or queue it while the
 * decoder is configured. One that finds no room breaks the chain.
 * @param ctx - Session context.
 * @param chunk - Complete delta.
 * @param spec - DHWC codec, or null for the one the decoder is configured for.
 * @param isHeld - Whether it only waited for an older frame.
 */
function acceptDelta(
    ctx: DcContext,
    chunk: DcVideoChunk,
    spec: DhwcCodecSpec | null,
    isHeld: boolean
): void {
    const { pendingDuringConfig, state } = ctx;

    if (!followsChain(ctx, chunk.frameId, chunk.arrivalMs)) {
        return;
    }

    const isOtherCodec = spec !== null && state.configuringCodec !== spec.id;
    const waiting =
        spec === null
            ? state.decoder.decodeQueueSize
            : pendingDuringConfig.length;

    if (waiting < MAX_DECODER_QUEUE_SIZE) {
        state.decoderQueueLimit = MAX_DECODER_QUEUE_SIZE;
    }

    // Frames held back come all at once: the decoder does not lag for that.
    if (isHeld) {
        state.decoderQueueLimit = Math.max(
            state.decoderQueueLimit,
            waiting + 2
        );
    }

    if (isOtherCodec || waiting >= state.decoderQueueLimit) {
        state.framesDropped += 1;
        breakChain(
            ctx,
            isOtherCodec ? 'missing-keyframe' : 'decoder-backlog',
            chunk.frameId,
            chunk.arrivalMs
        );

        return;
    }

    state.lastFrameId = chunk.frameId;

    if (spec === null) {
        decodeChunk(ctx, chunk);
    } else {
        pendingDuringConfig.push(chunk);
    }
}

/**
 * Dispatch one complete DHWC frame: a description, a keyframe or a delta.
 * @param ctx - Session context.
 * @param frame - Complete DHWC frame.
 * @param arrivalMs - Client time the last chunk arrived.
 * @param isHeld - Whether it only waited for an older frame.
 */
export function onCompleteFrame(
    ctx: DcContext,
    frame: DhwcFrame,
    arrivalMs: number,
    isHeld: boolean
): void {
    const { state } = ctx;

    if (state.stopped || state.videoFailed) {
        return;
    }

    const isReady =
        state.decoderConfiguredCodec === frame.codec &&
        state.decoder.state === 'configured';
    const spec = isReady ? null : lookupDhwcCodec(frame.codec);

    if (!isReady && spec === null) {
        failUnsupported(ctx);

        return;
    }

    if ((frame.flags & DHWC_FLAG.DESC) !== 0) {
        applyDescription(ctx, frame, isReady);

        return;
    }

    const isKey = (frame.flags & DHWC_FLAG.KEY) !== 0;

    const chunk: DcVideoChunk = {
        arrivalMs,
        frameId: frame.frameId,
        hostDrawMs: frame.hostDrawMs,
        isKey,
        payload: frame.payload
    };

    if (isKey) {
        acceptKeyframe(ctx, chunk, spec);
    } else {
        acceptDelta(ctx, chunk, spec, isHeld);
    }
}
