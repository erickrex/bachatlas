// Browser smoke test (plan §5.1, §14; task 20; R9.1, R9.2).
//
// Runs against the built site, served by `vite preview` under the same
// /bachatlas/ base path that GitHub Pages uses. The build goes to dist-e2e/
// so it never replaces a `npm run build` in dist/.
//
// Projects use mobile emulation: Pixel 7 (Chromium) and iPhone 15 (WebKit).
// `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome` runs the Chromium project in the
// installed Google Chrome when Playwright's own browser cannot be downloaded.
import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;
const BASE_PATH = '/bachatlas/';
const channel = process.env.PLAYWRIGHT_CHROMIUM_CHANNEL;

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? 2 : undefined,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}${BASE_PATH}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'pixel-7-chromium',
      use: {
        ...devices['Pixel 7'],
        ...(channel ? { channel } : {}),
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
      },
    },
    {
      name: 'iphone-15-webkit',
      use: { ...devices['iPhone 15'] },
    },
  ],
  webServer: {
    command: `npm run build -- --outDir dist-e2e --emptyOutDir && npm run preview -- --outDir dist-e2e --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}${BASE_PATH}`,
    env: { BASE_PATH },
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
