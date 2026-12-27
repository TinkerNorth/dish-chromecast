import { describeError, type CapabilityReport } from '../domain/report';
import {
    buildReportUrl,
    parseDeviceLabel,
    parseReportTarget,
    type EncodedReport
} from '../domain/reportTarget';
import { encodeReport } from '../probe/encodeReport';
import { createBrowserProbeRunner, type ProbeRunner } from '../probe/runProbe';
import { summarizeOutcome } from '../probe/summary';
import type { ProbeScope } from '../probe/types';
import {
    createProbeScreenRenderer,
    type ProbeScreenRenderer
} from '../ui/probeScreen';

export interface PageLocation {
    readonly replace: (url: string) => void;
    readonly search: string;
}

export interface ProbePageDependencies {
    readonly encode: (report: CapabilityReport) => Promise<EncodedReport>;
    readonly location: PageLocation;
    readonly renderer: ProbeScreenRenderer;
    readonly runProbe: ProbeRunner;
    readonly version: string;
}

/**
 * Run the standalone probe page: probe, show each section, then deliver the
 * report by navigating to the PC's LAN address. A page served over HTTPS may
 * not fetch from plain HTTP, but it may navigate there.
 * @param deps - Location, screen, probe runner, encoder and version.
 * @returns A promise that settles once the report is on its way or on screen.
 */
export async function runProbePage(deps: ProbePageDependencies): Promise<void> {
    const params = new URLSearchParams(deps.location.search);
    const device = parseDeviceLabel(params.get('device'));
    const target = parseReportTarget(params.get('report'));

    deps.renderer.setVersion(`Dish Cast probe ${deps.version}`);
    deps.renderer.setStatus(`Probing this device (${device})`);

    const report = await deps.runProbe((name, outcome) => {
        deps.renderer.addRow(name, summarizeOutcome(outcome));
    });

    if (target === null) {
        deps.renderer.setStatus(
            'Done. No report address was given, so the results stay on this screen.'
        );

        return;
    }

    if (!target.ok) {
        deps.renderer.setStatus(
            `Done. The report address was refused: ${target.reason}.`
        );

        return;
    }

    deps.renderer.setStatus(`Done. Sending the report to ${target.host}.`);

    try {
        const reportUrl = buildReportUrl(
            target,
            device,
            await deps.encode(report)
        );

        deps.location.replace(reportUrl);
    } catch (error) {
        deps.renderer.setStatus(
            `Done, but the report could not be sent: ${describeError(error)}`
        );
    }
}

export interface ProbePageScope extends ProbeScope {
    readonly location: PageLocation;
}

/**
 * Boot the standalone probe page against the browser window and document,
 * reporting any fatal error on screen.
 * @param scope - Browser window scope.
 * @param doc - Page document.
 * @param version - Receiver version string.
 * @param encodeUtf8 - UTF-8 encoder function.
 * @returns A promise that settles once probing finishes or fails.
 */
export async function bootProbePage(
    scope: ProbePageScope,
    doc: Document,
    version: string,
    encodeUtf8: (text: string) => Uint8Array<ArrayBuffer>
): Promise<void> {
    const renderer = createProbeScreenRenderer(doc);

    try {
        await runProbePage({
            encode: async (report) =>
                encodeReport(report, {
                    CompressionStream: scope.CompressionStream,
                    encodeUtf8
                }),
            location: scope.location,
            renderer,
            runProbe: createBrowserProbeRunner(scope, version),
            version
        });
    } catch (error) {
        renderer.setStatus(`The probe stopped: ${describeError(error)}`);
    }
}
