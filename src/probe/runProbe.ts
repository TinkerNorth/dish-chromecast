import {
    deepFreeze,
    describeError,
    expectDefined,
    REPORT_SCHEMA,
    type CapabilityReport,
    type JsonValue,
    type SectionName,
    type SectionOutcome
} from '../domain/report';
import { createProbeCancelController } from './cancel';
import { isCancelled } from './guards';
import {
    collectDecodingInfo,
    collectMediaSource,
    collectVideo,
    collectWebCodecs
} from './media';
import {
    collectApis,
    collectAudio,
    collectIdentity,
    collectScreen,
    collectWebGl,
    measureFrameRate
} from './platform';
import type {
    ProbeCancelController,
    ProbeCancelSignal,
    ProbeScope
} from './types';
import { collectWebRtc } from './webrtc';

export { createProbeCancelController };
export type { ProbeCancelController, ProbeCancelSignal };

export interface ProbeTiming {
    readonly audioResumeWaitMs: number;
    readonly audioSettleMs: number;
    readonly frameRateMs: number;
    readonly sectionTimeoutMs: number;
}

export const DEFAULT_PROBE_TIMING: ProbeTiming = Object.freeze({
    audioResumeWaitMs: 1000,
    audioSettleMs: 500,
    frameRateMs: 3000,
    sectionTimeoutMs: 10_000
});

export interface ProbeOptions extends ProbeTiming {
    readonly now: () => string;
    readonly onSection: (name: SectionName, outcome: SectionOutcome) => void;
    readonly receiverVersion: string;
    readonly signal?: ProbeCancelSignal;
}

export type ProbeRunner = (
    onSection: (name: SectionName, outcome: SectionOutcome) => void,
    signal?: ProbeCancelSignal
) => Promise<CapabilityReport>;

type Collector = (signal: ProbeCancelSignal) => JsonValue | Promise<JsonValue>;

type PhaseEntry = readonly [SectionName, Collector];

/**
 * Build the three deterministic probe phases pairing each section name with
 * its collector once.
 * @param scope - Browser scope.
 * @param options - Probe timing.
 * @returns Ordered probe phases.
 */
function phasesFor(
    scope: ProbeScope,
    options: ProbeOptions
): readonly (readonly PhaseEntry[])[] {
    return [
        [
            [
                'identity',
                async (): Promise<JsonValue> => collectIdentity(scope)
            ],
            ['screen', (): JsonValue => collectScreen(scope)]
        ],
        [
            [
                'frameRate',
                async (signal): Promise<JsonValue> =>
                    measureFrameRate(scope, options.frameRateMs, signal)
            ]
        ],
        [
            [
                'webCodecs',
                async (signal): Promise<JsonValue> =>
                    collectWebCodecs(scope, signal)
            ],
            ['mediaSource', (): JsonValue => collectMediaSource(scope)],
            [
                'decodingInfo',
                async (signal): Promise<JsonValue> =>
                    collectDecodingInfo(scope, signal)
            ],
            ['webRtc', (): JsonValue => collectWebRtc(scope)],
            ['webGl', (): JsonValue => collectWebGl(scope)],
            [
                'audio',
                async (signal): Promise<JsonValue> =>
                    collectAudio(
                        scope,
                        {
                            resumeWaitMs: options.audioResumeWaitMs,
                            settleMs: options.audioSettleMs
                        },
                        signal
                    )
            ],
            ['video', (): JsonValue => collectVideo(scope)],
            ['apis', (): JsonValue => collectApis(scope)]
        ]
    ];
}

/**
 * Build the exhaustive section record from collected outcomes without casts.
 * @param outcomes - Completed outcome map covering every section name.
 * @returns Exhaustive record keyed by section name.
 */
function buildSectionsRecord(
    outcomes: ReadonlyMap<SectionName, SectionOutcome>
): Record<SectionName, SectionOutcome> {
    const readOutcome = (name: SectionName): SectionOutcome =>
        expectDefined(outcomes.get(name));

    return {
        apis: readOutcome('apis'),
        audio: readOutcome('audio'),
        decodingInfo: readOutcome('decodingInfo'),
        frameRate: readOutcome('frameRate'),
        identity: readOutcome('identity'),
        mediaSource: readOutcome('mediaSource'),
        screen: readOutcome('screen'),
        video: readOutcome('video'),
        webCodecs: readOutcome('webCodecs'),
        webGl: readOutcome('webGl'),
        webRtc: readOutcome('webRtc')
    };
}

/**
 * Run one section, cancelling its collector and clearing its timer if it does
 * not answer in time or if the parent probe is cancelled.
 * @param scope - Browser scope, for its timer.
 * @param collect - Section collector.
 * @param timeoutMs - Longest wait.
 * @param parentSignal - Optional probe-wide cancellation signal.
 * @returns The value, or the error that ended the section.
 */
async function runSection(
    scope: ProbeScope,
    collect: Collector,
    timeoutMs: number,
    parentSignal?: ProbeCancelSignal
): Promise<SectionOutcome> {
    const sectionController = createProbeCancelController();
    let timerId = 0;
    let unsubscribe: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
        const abort = (message: string): void => {
            sectionController.cancel();
            reject(new Error(message));
        };

        timerId = scope.setTimeout(() => {
            abort(`timeout ${timeoutMs} ms`);
        }, timeoutMs);

        if (parentSignal !== undefined) {
            unsubscribe = parentSignal.onCancel(() => {
                abort('probe cancelled');
            });
        }
    });

    try {
        const value = await Promise.race([
            (async (): Promise<JsonValue> =>
                collect(sectionController.signal))(),
            aborted
        ]);

        return { ok: true, value };
    } catch (error) {
        return { error: describeError(error), ok: false };
    } finally {
        if (unsubscribe !== undefined) {
            unsubscribe();
        }

        scope.clearTimeout(timerId);
    }
}

/**
 * Probe what this Cast device can do in three deterministic phases: fast
 * pre-rAF metadata, strictly isolated frameRate measurement, and concurrent
 * post-rAF codec/hardware/audio sections so audio settling overlaps IPC work
 * without polluting frame-gap metrics. Deep-freezes every outcome and freezes
 * the outer report without re-walking frozen section subtrees; rejects when
 * cancelled via options.signal.
 * @param scope - Browser scope.
 * @param options - Timing, clock, progress callback, version and optional cancel signal.
 * @returns The deeply frozen capability report.
 */
export async function runProbe(
    scope: ProbeScope,
    options: ProbeOptions
): Promise<CapabilityReport> {
    const startedAt = options.now();
    const outcomes = new Map<SectionName, SectionOutcome>();

    for (const phase of phasesFor(scope, options)) {
        if (isCancelled(options.signal)) {
            throw new Error('probe cancelled');
        }

        const tasks: Promise<readonly [SectionName, SectionOutcome]>[] = [];

        for (const [name, collect] of phase) {
            if (isCancelled(options.signal)) {
                break;
            }

            tasks.push(
                (async (): Promise<readonly [SectionName, SectionOutcome]> => [
                    name,
                    deepFreeze(
                        await runSection(
                            scope,
                            collect,
                            options.sectionTimeoutMs,
                            options.signal
                        )
                    )
                ])()
            );
        }

        const settled = await Promise.all(tasks);

        if (isCancelled(options.signal)) {
            throw new Error('probe cancelled');
        }

        for (const [name, outcome] of settled) {
            outcomes.set(name, outcome);
            options.onSection(name, outcome);
        }
    }

    return Object.freeze({
        finishedAt: options.now(),
        receiverVersion: options.receiverVersion,
        schema: REPORT_SCHEMA,
        sections: Object.freeze(buildSectionsRecord(outcomes)),
        startedAt
    });
}

/**
 * Create a browser probe runner bound to a scope, version and clock using the
 * default probe timings.
 * @param scope - Browser scope (typically window).
 * @param receiverVersion - Receiver or probe version string.
 * @param now - Optional ISO timestamp generator.
 * @returns A ProbeRunner ready for createReceiver or runProbePage.
 */
export function createBrowserProbeRunner(
    scope: ProbeScope,
    receiverVersion: string,
    now: () => string = (): string => new Date().toISOString()
): ProbeRunner {
    return async (onSection, signal): Promise<CapabilityReport> =>
        runProbe(scope, {
            ...DEFAULT_PROBE_TIMING,
            now,
            onSection,
            receiverVersion,
            ...(signal === undefined ? {} : { signal })
        });
}
