import { bytesEqual } from '../domain/bytes';
import {
    deriveDhwcCodecCandidates,
    DHWC_FLAG,
    lookupDhwcCodec,
    type DhwcFrame
} from '../domain/dhwc';
import {
    requestKeyframe,
    type DcContext,
    type DcVideoChunk
} from './webcodecsDcContext';
import { resetVideoPipeline, submitChunk } from './webcodecsDcDecoder';
import type { StreamVideoDecoderConfigLike } from './types';

const MAX_PENDING_DURING_CONFIG = 4;

const HARDWARE_PREFERENCES = Object.freeze([
    'prefer-hardware',
    'no-preference',
    'prefer-software'
] as const);

type ProbeOutcome = 'configured' | 'stale' | 'unsupported';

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
 * A rejected probe or a throwing configure() moves on to the next candidate.
 * @param ctx - Session context.
 * @param config - Candidate decoder config.
 * @param codecId - DHWC codec id being configured.
 * @param generation - Configuration generation that started this probe.
 * @returns Probe outcome.
 */
async function probeDecoderConfig(
    ctx: DcContext,
    config: StreamVideoDecoderConfigLike,
    codecId: number,
    generation: number
): Promise<ProbeOutcome> {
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
        return 'unsupported';
    }
}

/**
 * Configure the decoder for a DHWC codec, trying every codec string candidate
 * with every hardware preference until one is supported.
 * @param ctx - Session context.
 * @param codecId - DHWC codec id.
 * @param generation - Configuration generation that started this attempt.
 * @returns True when the decoder was configured for this generation.
 */
async function ensureDecoderConfigured(
    ctx: DcContext,
    codecId: number,
    generation: number
): Promise<boolean> {
    const spec = lookupDhwcCodec(codecId);

    if (spec === null) {
        return false;
    }

    const needsDescription = spec.format === 'avc' || spec.format === 'hevc';
    const description = ctx.state.decoderDescription;

    if (needsDescription && description === null) {
        return false;
    }

    const configs = buildDecoderConfigs(
        deriveDhwcCodecCandidates(spec, description),
        needsDescription ? description : null
    );

    for (const config of configs) {
        const outcome = await probeDecoderConfig(
            ctx,
            config,
            codecId,
            generation
        );

        if (outcome !== 'unsupported') {
            return outcome === 'configured';
        }
    }

    return false;
}

/**
 * Configure the decoder then submit the frames queued while configuring.
 * @param ctx - Session context.
 * @param codecId - DHWC codec id.
 * @param generation - Configuration generation that started this attempt.
 */
async function configureAndDrain(
    ctx: DcContext,
    codecId: number,
    generation: number
): Promise<void> {
    try {
        const ok = await ensureDecoderConfigured(ctx, codecId, generation);

        if (
            ok &&
            !ctx.state.stopped &&
            generation === ctx.state.configGeneration &&
            ctx.state.decoder.state === 'configured'
        ) {
            for (const item of ctx.pendingDuringConfig) {
                submitChunk(ctx, item);
            }
        }
    } finally {
        if (generation === ctx.state.configGeneration) {
            ctx.pendingDuringConfig.length = 0;
            ctx.state.configuring = false;
        }
    }
}

/**
 * Apply an avcC/hvcC DESC frame: identical descriptions on a configured
 * decoder are a zero-stall no-op, changed ones reset the pipeline and decoder.
 * @param ctx - Session context.
 * @param frame - Complete DESC frame.
 */
function applyDescription(ctx: DcContext, frame: DhwcFrame): void {
    const { state } = ctx;
    const nextDescription = new Uint8Array(frame.payload);

    if (
        state.decoderConfiguredCodec === frame.codec &&
        state.decoder.state === 'configured' &&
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
 * Handle a frame that arrives while the decoder is not configured for its
 * codec: start configuration on a keyframe, queue during configuration, or
 * drop and request a keyframe.
 * @param ctx - Session context.
 * @param chunk - Complete frame.
 * @param codecId - DHWC codec id of the frame.
 */
function routeUnconfiguredChunk(
    ctx: DcContext,
    chunk: DcVideoChunk,
    codecId: number
): void {
    const { pendingDuringConfig, state } = ctx;

    if (!state.configuring) {
        if (!chunk.isKey) {
            state.framesDropped += 1;
            requestKeyframe(
                ctx,
                'missing-keyframe',
                chunk.frameId,
                chunk.arrivalMs
            );

            return;
        }

        state.configuring = true;
        pendingDuringConfig.splice(0, pendingDuringConfig.length, chunk);
        void configureAndDrain(ctx, codecId, state.configGeneration);

        return;
    }

    if (chunk.isKey) {
        state.framesDropped += pendingDuringConfig.length;
        pendingDuringConfig.splice(0, pendingDuringConfig.length, chunk);

        return;
    }

    if (pendingDuringConfig.length < MAX_PENDING_DURING_CONFIG) {
        pendingDuringConfig.push(chunk);
    } else {
        state.framesDropped += 1;
    }
}

/**
 * Dispatch one fully reassembled DHWC frame: DESC updates, configuration
 * gating, or direct submission to the configured decoder.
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

    if (state.stopped || state.decoderFailed) {
        return;
    }

    if ((frame.flags & DHWC_FLAG.DESC) !== 0) {
        applyDescription(ctx, frame);

        return;
    }

    const chunk: DcVideoChunk = {
        arrivalMs,
        frameId: frame.frameId,
        hostDrawMs: frame.hostDrawMs,
        isKey: (frame.flags & DHWC_FLAG.KEY) !== 0,
        payload: frame.payload
    };

    if (
        state.decoderConfiguredCodec !== frame.codec ||
        state.decoder.state !== 'configured'
    ) {
        routeUnconfiguredChunk(ctx, chunk, frame.codec);

        return;
    }

    submitChunk(ctx, chunk);
}
