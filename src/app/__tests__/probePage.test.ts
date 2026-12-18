import { describe, expect, test } from 'vitest';
import type { CapabilityReport } from '../../domain/report';
import type { EncodedReport } from '../../domain/reportTarget';
import { createFakeRenderer } from '../../test/fakes';
import { runProbePage } from '../probePage';

const REPORT: CapabilityReport = {
    finishedAt: 't2',
    receiverVersion: '0.1.0',
    schema: 1,
    sections: { apis: { ok: true, value: { webGpu: false } } },
    startedAt: 't1'
};

/**
 * Run the probe page against fakes.
 * @param search - The page's query string.
 * @param encode - The report encoder.
 * @returns What the page showed and where it navigated.
 */
async function run(
    search: string,
    encode: (report: CapabilityReport) => Promise<EncodedReport> = () =>
        Promise.resolve({ data: 'abc', format: 'zlib' })
): Promise<{
    readonly navigations: string[];
    readonly screen: ReturnType<typeof createFakeRenderer>;
}> {
    const navigations: string[] = [];
    const screen = createFakeRenderer();

    await runProbePage({
        encode,
        location: {
            replace: (url: string): void => {
                navigations.push(url);
            },
            search
        },
        renderer: screen.renderer,
        runProbe: (onSection) => {
            onSection('apis', { ok: true, value: { webGpu: false } });

            return Promise.resolve(REPORT);
        },
        version: '0.1.0'
    });

    return { navigations, screen };
}

describe('runProbePage', () => {
    test('shows each section and sends the report to the LAN address', async () => {
        const { navigations, screen } = await run(
            '?device=office-tv&report=http%3A%2F%2F192.168.1.20%3A8765%2Fresult'
        );

        expect(screen.versions).toEqual(['Satellite Cast probe 0.1.0']);
        expect(screen.rows).toEqual([['apis', '{webGpu:false}']]);
        expect(screen.statuses).toEqual([
            'Probing this device (office-tv)',
            'Done. Sending the report to 192.168.1.20:8765.'
        ]);
        expect(navigations).toEqual([
            'http://192.168.1.20:8765/result?d=abc&device=office-tv&f=zlib'
        ]);
    });

    test('keeps the results on screen without a report address', async () => {
        const { navigations, screen } = await run('');

        expect(screen.statuses).toEqual([
            'Probing this device (unnamed)',
            'Done. No report address was given, so the results stay on this screen.'
        ]);
        expect(navigations).toEqual([]);
    });

    test('refuses a report address outside the LAN', async () => {
        const { navigations, screen } = await run(
            '?report=http%3A%2F%2Fexample.com%2Fresult'
        );

        expect(screen.statuses.slice(-1)).toEqual([
            'Done. The report address was refused: it must be a private IPv4 address.'
        ]);
        expect(navigations).toEqual([]);
    });

    test('says so when the report could not be encoded', async () => {
        const { navigations, screen } = await run(
            '?report=http%3A%2F%2F10.0.0.2%2Fresult',
            () => Promise.reject(new Error('compression failed'))
        );

        expect(screen.statuses.slice(-1)).toEqual([
            'Done, but the report could not be sent: compression failed'
        ]);
        expect(navigations).toEqual([]);
    });
});
