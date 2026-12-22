import { defineConfig, devices } from '@playwright/test';

/**
 * The Local Companion, end to end: the real binary, spoken to by the official
 * MCP client, with the engine page in a real headless browser. Needs a debug
 * build (`cargo build --manifest-path companion/Cargo.toml`), ffmpeg, and a
 * Chromium that `SELFCUT_BROWSER` may name.
 *
 * The engine loads the editor from the dev server, so that a change to it is
 * tested without rebuilding the binary. `COMPANION_E2E_EMBEDDED=1` uses the copy
 * inside the binary instead, which is what people run: do that after
 * `npm run companion:web` and a build.
 *
 * `COMPANION_E2E_ORIGIN` names another dev server than the default one. A dev
 * server reloads its pages when a source file changes, the engine's included, so
 * do not edit `src/` under a running test.
 */
const ORIGIN = process.env.COMPANION_E2E_ORIGIN ?? 'http://localhost:5173';

export default defineConfig({
  testDir: 'e2e',
  testMatch: /companion-.*\.spec\.ts/,
  timeout: 240_000,
  expect: { timeout: 20_000 },
  // Every spec renders video, on machines that may have no GPU.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: ORIGIN,
    locale: 'en-US',
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
    channel: 'chromium',
    // The tab of the live specs, in the same browser as the engine.
    launchOptions: { executablePath: process.env.SELFCUT_BROWSER },
  },
  webServer: {
    command: `npm run dev -- --port ${new URL(ORIGIN).port}`,
    url: `${ORIGIN}/app/`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
