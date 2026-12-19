import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const configuredChromePath = process.env['PLAYWRIGHT_CHROME_PATH'];

if (
    configuredChromePath !== undefined &&
    configuredChromePath.length > 0 &&
    !existsSync(configuredChromePath)
) {
    throw new Error(
        `PLAYWRIGHT_CHROME_PATH does not exist: ${configuredChromePath}`
    );
}

const chromePath =
    configuredChromePath !== undefined && configuredChromePath.length > 0
        ? configuredChromePath
        : undefined;

export default defineConfig({
    fullyParallel: false,
    reporter: 'list',
    testDir: './e2e',
    timeout: 30000,
    use: {
        browserName: 'chromium',
        headless: true,
        ...(chromePath !== undefined
            ? { launchOptions: { executablePath: chromePath } }
            : {}),
        screenshot: 'only-on-failure',
        trace: 'on-first-retry',
        viewport: { height: 720, width: 1280 }
    }
});
