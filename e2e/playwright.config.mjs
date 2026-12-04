// Playwright config for the Electron smoke test (lane Q). Run via
// `npm run test:e2e`. Single worker: the test boots a real Electron app and
// a loopback mock server; parallel Electron instances buy nothing here.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.mjs',
  // Electron cold start + a full convert round-trip with generous margins.
  timeout: 120_000,
  expect: { timeout: 30_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: '../test-results',
  use: {
    actionTimeout: 15_000,
    screenshot: 'only-on-failure',
    video: 'off',
    trace: 'off',
  },
  globalSetup: './global-setup.mjs',
});
