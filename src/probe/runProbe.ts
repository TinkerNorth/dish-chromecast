import {
    deepFreeze,
    describeError,
    expectDefined,
    REPORT_SCHEMA,
    SECTION_NAMES,
    type CapabilityReport,
    type JsonValue,
    type SectionName,
    type SectionOutcome
} from '../domain/report';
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

/**
 * Create a lightweight cancellation controller that works on every ES2021 /
 * Chrome 90 runtime without relying on DOM AbortController listeners.
 * @returns Frozen controller with cancel() and a subscribable signal.
 */
export function createProbeCancelController(): ProbeCancelController {
    let cancelled = false;
    const listeners = new Set<() => void>();
    const signal: ProbeCancelSignal = Object.freeze({
        isCancelled: (): boolean => cancelled,
        onCancel: (listener: () => void): (() => void) => {
            if (cancelled) {
                listener();
            } else {
                listeners.add(listener);
            }

            return (): void => {
                listeners.delete(listener);
            };
        }
    });

    return Object.freeze({
        cancel: (): void => {
            if (cancelled) {
                return;
            }

            cancelled = true;

            const pending = [...listeners];

            listeners.clear();

            for (const listener of pending) {
                listener();
            }
        },
        signal
    });
}

/**
 * Map every section name to its collector so TypeScript enforces exhaustiveness
 * against SECTION_NAMES at compile time.
 * @param scope - Browser scope.
 * @param options - Probe timing.
 * @returns Exhaustive collector map keyed by section name.
 */
function collectorsFor(
    scope: ProbeScope,
    options: ProbeOptions
): Record<SectionName, Collector> {
    return {
        apis: (): JsonValue => collectApis(scope),
        audio: (signal): Promise<JsonValue> =>
            collectAudio(
                scope,
                {
                    resumeWaitMs: options.audioResumeWaitMs,
                    settleMs: options.audioSettleMs
                },
                signal
            ),
        decodingInfo: (signal): Promise<JsonValue> =>
            collectDecodingInfo(scope, signal),
        frameRate: (signal): Promise<JsonValue> =>
            measureFrameRate(scope, options.frameRateMs, signal),
        identity: (): Promise<JsonValue> => collectIdentity(scope),
        mediaSource: (): JsonValue => collectMediaSource(scope),
        screen: (): JsonValue => collectScreen(scope),
        video: (): JsonValue => collectVideo(scope),
        webCodecs: (signal): Promise<JsonValue> =>
            collectWebCodecs(scope, signal),
        webGl: (): JsonValue => collectWebGl(scope),
        webRtc: (): JsonValue => collectWebRtc(scope)
    };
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
        expectDefined(outcomes.get(name), `section ${name}`);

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
 * Run a collector, turning a synchronous throw into a rejection.
 * @param collect - Section collector.
 * @param signal - Per-section cancellation signal.
 * @returns The collector's value.
 */
async function settle(
    collect: Collector,
    signal: ProbeCancelSignal
): Promise<JsonValue> {
    return collect(signal);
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
    const unsubscribers: (() => void)[] = [];
    const aborted = new Promise<never>((_resolve, reject) => {
        timerId = scope.setTimeout(() => {
            sectionController.cancel();
            reject(new Error(`no answer within ${String(timeoutMs)} ms`));
        }, timeoutMs);

        if (parentSignal !== undefined) {
            unsubscribers.push(
                parentSignal.onCancel(() => {
                    sectionController.cancel();
                    reject(new Error('probe cancelled'));
                })
            );
        }
    });

    try {
        const value = await Promise.race([
            settle(collect, sectionController.signal),
            aborted
        ]);

        return { ok: true, value };
    } catch (error) {
        return { error: describeError(error), ok: false };
    } finally {
        for (const unsubscribe of unsubscribers) {
            unsubscribe();
        }

        scope.clearTimeout(timerId);
    }
}

/**
 * Probe what this Cast device can do, one section after another, deep-freezing
 * every outcome and the final report. Rejects when cancelled via options.signal.
 * @param scope - Browser scope.
 * @param options - Timing, clock, progress callback, version and optional cancel signal.
 * @returns The deeply frozen capability report.
 */
export async function runProbe(
    scope: ProbeScope,
    options: ProbeOptions
): Promise<CapabilityReport> {
    const startedAt = options.now();
    const collectors = collectorsFor(scope, options);
    const outcomes = new Map<SectionName, SectionOutcome>();

    for (const name of SECTION_NAMES) {
        if (options.signal?.isCancelled() === true) {
            throw new Error('probe cancelled');
        }

        const outcome = deepFreeze(
            await runSection(
                scope,
                collectors[name],
                options.sectionTimeoutMs,
                options.signal
            )
        );

        if (options.signal?.isCancelled() === true) {
            throw new Error('probe cancelled');
        }

        outcomes.set(name, outcome);
        options.onSection(name, outcome);
    }

    return deepFreeze({
        finishedAt: options.now(),
        receiverVersion: options.receiverVersion,
        schema: REPORT_SCHEMA,
        sections: buildSectionsRecord(outcomes),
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
    return (onSection, signal): Promise<CapabilityReport> =>
        runProbe(scope, {
            ...DEFAULT_PROBE_TIMING,
            now,
            onSection,
            receiverVersion,
            ...(signal === undefined ? {} : { signal })
        });
}
