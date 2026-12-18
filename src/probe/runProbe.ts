import {
    describeError,
    REPORT_SCHEMA,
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
import type { ProbeScope } from './types';
import { collectWebRtc } from './webrtc';

export interface ProbeOptions {
    readonly audioResumeWaitMs: number;
    readonly audioSettleMs: number;
    readonly frameRateMs: number;
    readonly now: () => string;
    readonly onSection: (name: SectionName, outcome: SectionOutcome) => void;
    readonly receiverVersion: string;
    readonly sectionTimeoutMs: number;
}

type Collector = () => JsonValue | Promise<JsonValue>;

/**
 * List the probe's sections in the order they run.
 * @param scope - Browser scope.
 * @param options - Probe timing.
 * @returns Section names with their collectors.
 */
function sectionsFor(
    scope: ProbeScope,
    options: ProbeOptions
): readonly (readonly [SectionName, Collector])[] {
    return [
        ['identity', (): Promise<JsonValue> => collectIdentity(scope)],
        ['screen', (): JsonValue => collectScreen(scope)],
        [
            'frameRate',
            (): Promise<JsonValue> =>
                measureFrameRate(scope, options.frameRateMs)
        ],
        ['webCodecs', (): Promise<JsonValue> => collectWebCodecs(scope)],
        ['mediaSource', (): JsonValue => collectMediaSource(scope)],
        ['decodingInfo', (): Promise<JsonValue> => collectDecodingInfo(scope)],
        ['webRtc', (): JsonValue => collectWebRtc(scope)],
        ['webGl', (): JsonValue => collectWebGl(scope)],
        [
            'audio',
            (): Promise<JsonValue> =>
                collectAudio(scope, {
                    resumeWaitMs: options.audioResumeWaitMs,
                    settleMs: options.audioSettleMs
                })
        ],
        ['video', (): JsonValue => collectVideo(scope)],
        ['apis', (): JsonValue => collectApis(scope)]
    ];
}

/**
 * Run a collector, turning a synchronous throw into a rejection.
 * @param collect - Section collector.
 * @returns The collector's value.
 */
async function settle(collect: Collector): Promise<JsonValue> {
    return collect();
}

/**
 * Run one section, giving up when it does not answer in time.
 * @param scope - Browser scope, for its timer.
 * @param collect - Section collector.
 * @param timeoutMs - Longest wait.
 * @returns The value, or the error that ended the section.
 */
async function runSection(
    scope: ProbeScope,
    collect: Collector,
    timeoutMs: number
): Promise<SectionOutcome> {
    const timeout = new Promise<never>((_resolve, reject) => {
        scope.setTimeout(() => {
            reject(new Error(`no answer within ${String(timeoutMs)} ms`));
        }, timeoutMs);
    });

    try {
        return {
            ok: true,
            value: await Promise.race([settle(collect), timeout])
        };
    } catch (error) {
        return { error: describeError(error), ok: false };
    }
}

/**
 * Probe what this Cast device can do, one section after another.
 * @param scope - Browser scope.
 * @param options - Timing, clock, progress callback and version.
 * @returns The frozen capability report.
 */
export async function runProbe(
    scope: ProbeScope,
    options: ProbeOptions
): Promise<CapabilityReport> {
    const startedAt = options.now();
    const sections: [SectionName, SectionOutcome][] = [];

    for (const [name, collect] of sectionsFor(scope, options)) {
        const outcome = await runSection(
            scope,
            collect,
            options.sectionTimeoutMs
        );

        sections.push([name, outcome]);
        options.onSection(name, outcome);
    }

    return Object.freeze({
        finishedAt: options.now(),
        receiverVersion: options.receiverVersion,
        schema: REPORT_SCHEMA,
        sections: Object.freeze(Object.fromEntries(sections)),
        startedAt
    });
}
