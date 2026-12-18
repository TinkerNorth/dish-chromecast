import { version } from '../package.json';
import { runProbePage } from './app/probePage';
import './css/screen.css';
import { encodeReport } from './probe/encodeReport';
import { runProbe } from './probe/runProbe';
import { createScreenRenderer } from './ui/screen';

const renderer = createScreenRenderer(document);

try {
    await runProbePage({
        encode: (report) => encodeReport(report, window.CompressionStream),
        location: window.location,
        renderer,
        runProbe: (onSection) =>
            runProbe(window, {
                audioResumeWaitMs: 1000,
                audioSettleMs: 500,
                frameRateMs: 3000,
                now: (): string => new Date().toISOString(),
                onSection,
                receiverVersion: version,
                sectionTimeoutMs: 10_000
            }),
        version
    });
} catch (error) {
    renderer.setStatus(`The probe stopped: ${String(error)}`);
}
