import { resolve } from 'node:path';
import {
    MAX_RECEIVER_COLD_BOOT_GZIP_BYTES,
    MAX_RECEIVER_HTML_GZIP_BYTES,
    MAX_RECEIVER_STREAM_GZIP_BYTES,
    MAX_TOTAL_ASSET_GZIP_BYTES,
    verifyBundleBudget
} from '../tools/build/bundleBudget.ts';

const distDir = resolve(import.meta.dirname, '..', 'dist');
const report = verifyBundleBudget(distDir);

if (report.errors.length > 0) {
    for (const error of report.errors) {
        process.stderr.write(`bundle budget error: ${error}\n`);
    }

    process.exit(1);
}

process.stdout.write(
    [
        `Bundle budgets OK:`,
        `  total JS+CSS: ${report.totalAssetGzipBytes} / ${MAX_TOTAL_ASSET_GZIP_BYTES} B gz`,
        `  stream+boot:  ${report.streamAndBootGzipBytes} / ${MAX_RECEIVER_STREAM_GZIP_BYTES} B gz`,
        `  cold boot:    ${report.coldBootGzipBytes} / ${MAX_RECEIVER_COLD_BOOT_GZIP_BYTES} B gz`,
        `  index.html:   ${report.htmlGzipBytes} / ${MAX_RECEIVER_HTML_GZIP_BYTES} B gz`,
        ''
    ].join('\n')
);
