import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// REV-213: started by scripts/e2e.ts (`npm run test:e2e`), which sets E2E_BASE_URL to the throw-away dashboard
const here = path.dirname(fileURLToPath(import.meta.url));
const baseURL = process.env['E2E_BASE_URL'];
if (!baseURL) throw new Error('E2E_BASE_URL is not set: run the specs with `npm run test:e2e`.');

export default defineConfig({
  testDir: here,
  testMatch: '**/*.e2e.ts',
  outputDir: path.join(here, '..', 'reports', 'playwright', 'test-results'),
  reporter: [
    ['list'],
    [
      'html',
      { outputFolder: path.join(here, '..', 'reports', 'playwright', 'html'), open: 'never' },
    ],
  ],
  workers: 1,
  fullyParallel: false,
  retries: process.env['CI'] ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    locale: 'en-US',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
