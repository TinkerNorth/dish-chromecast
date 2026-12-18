import { describe, expect, test } from 'vitest';
import {
    SECTION_NAMES,
    type SectionName,
    type SectionOutcome
} from '../../domain/report';
import { createFakeScope } from '../../test/fakeScope';
import { runProbe, type ProbeOptions } from '../runProbe';

/**
 * Build probe options that run fast and record progress.
 * @param seen - Receives every finished section.
 * @param overrides - Options to replace.
 * @returns The options.
 */
function fastOptions(
    seen: [SectionName, SectionOutcome][],
    overrides: Partial<ProbeOptions> = {}
): ProbeOptions {
    let tick = 0;

    return {
        audioResumeWaitMs: 20,
        audioSettleMs: 0,
        frameRateMs: 32,
        now: (): string => {
            tick += 1;

            return `t${String(tick)}`;
        },
        onSection: (name, outcome): void => {
            seen.push([name, outcome]);
        },
        receiverVersion: '1.2.3',
        sectionTimeoutMs: 1000,
        ...overrides
    };
}

describe('runProbe', () => {
    test('runs every section in order and freezes the report', async () => {
        const seen: [SectionName, SectionOutcome][] = [];
        const report = await runProbe(createFakeScope(), fastOptions(seen));

        expect(seen.map(([name]) => name)).toEqual([...SECTION_NAMES]);
        expect(Object.keys(report.sections)).toEqual([...SECTION_NAMES]);
        expect(report).toMatchObject({
            finishedAt: 't2',
            receiverVersion: '1.2.3',
            schema: 1,
            startedAt: 't1'
        });
        expect(
            Object.values(report.sections).every((outcome) => outcome.ok)
        ).toBe(true);
        expect(Object.isFrozen(report)).toBe(true);
        expect(Object.isFrozen(report.sections)).toBe(true);
    });

    test('records a section that throws and carries on', async () => {
        const seen: [SectionName, SectionOutcome][] = [];
        const scope = createFakeScope({
            document: {
                createElement: (): never => {
                    throw new Error('no elements here');
                }
            }
        });
        const report = await runProbe(scope, fastOptions(seen));

        expect(report.sections['webGl']).toEqual({
            error: 'no elements here',
            ok: false
        });
        expect(report.sections['apis']?.ok).toBe(false);
        expect(report.sections['webRtc']?.ok).toBe(true);
    });

    test('gives up on a section that does not answer in time', async () => {
        const seen: [SectionName, SectionOutcome][] = [];
        const scope = createFakeScope({
            VideoDecoder: {
                isConfigSupported: () => new Promise(() => undefined)
            }
        });
        const report = await runProbe(
            scope,
            fastOptions(seen, { sectionTimeoutMs: 50 })
        );

        expect(report.sections['webCodecs']).toEqual({
            error: 'no answer within 50 ms',
            ok: false
        });
        expect(report.sections['mediaSource']?.ok).toBe(true);
    });
});
