import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// REV-315: started by scripts/e2e.ts --demo (`npm run demo:rehearse`). These specs write, so they are not `.e2e.ts`
const here = path.dirname(fileURLToPath(import.meta.url));
const baseURL = process.env['E2E_BASE_URL'];
if (!baseURL)
  throw new Error('E2E_BASE_URL is not set: run the acts with `npm run demo:rehearse`.');

export default defineConfig({
  testDir: here,
  testMatch: '**/*.demo.ts',
  outputDir: path.join(here, '..', '..', 'reports', 'demo', 'results'),
  reporter: [['list']],
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // The acts build on each other: the first failure ends the run
  maxFailures: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    locale: 'en-US',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], video: process.env['E2E_VIDEO'] ? 'on' : 'off' },
    },
  ],
});
