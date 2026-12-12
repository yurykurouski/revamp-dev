import { defineConfig } from 'vitest/config';
import path from 'path';
import { BROWSER_SPECS } from './vitest.browser-specs';

// REV-179: every metric needs at least 70 %, for the whole repository and for each workspace on its own
const FLOOR = { lines: 70, branches: 70, functions: 70, statements: 70 };
const WORKSPACES = [
  'apps/api',
  'apps/dashboard',
  'apps/workers',
  'packages/db',
  'packages/shared-types',
  'packages/validation',
];

export default defineConfig({
  test: {
    globals: true,
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      // Text summary in the log, HTML report for people, JSON summary for scripts/coverage-summary.mjs
      reporter: ['text-summary', 'html', 'json-summary'],
      // Every source file counts, also one no test imports (it shows as 0 %); CLI scripts and entry points stay in
      include: ['apps/*/src/**', 'packages/*/src/**'],
      // Only test files, type declarations and test-only helpers (an in-memory MongoDB harness) are left out
      exclude: [
        '**/__tests__/**',
        '**/*.spec.ts',
        '**/*.test.ts',
        '**/*.d.ts',
        'packages/db/src/testing/**',
      ],
      thresholds: {
        ...FLOOR,
        ...Object.fromEntries(WORKSPACES.map((w) => [`${w}/src/**`, FLOOR])),
      },
    },
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    // Keep tests off the operator's local LLM provider (e.g. claude-cli in .env); dotenv won't override it.
    // The design critique picks the CLI whenever the binary is found, so tests point it nowhere (REV-51).
    env: {
      JWT_SECRET: 'test-only-jwt-secret-0123456789abcdef',
      MVP_LLM_PROVIDER: '',
      VISION_LLM_PROVIDER: '',
      CLAUDE_CLI_PATH: '/nonexistent/claude-disabled-in-tests',
      // REV-234: tests never use the operator's Stripe test keys from .env (dotenv won't override these); specs that need a gateway set their own dummy keys
      STRIPE_SECRET_KEY: '',
      STRIPE_PUBLISHABLE_KEY: '',
      STRIPE_WEBHOOK_SECRET: '',
    },
    alias: {
      '@revamp/shared-types': path.resolve(__dirname, 'packages/shared-types/src/index.ts'),
      '@revamp/validation': path.resolve(__dirname, 'packages/validation/src/index.ts'),
      '@revamp/db': path.resolve(__dirname, 'packages/db/src/index.ts'),
    },
    projects: [
      // Unit tests: Vitest's default timeouts and file parallelism
      {
        extends: true,
        test: {
          name: 'unit',
          // REV-262: happy-dom 21 no longer loads iframe pages unless asked; the about:blank#... previews of the dashboard specs need it
          environmentOptions: { happyDOM: { settings: { enableIframePageLoading: true } } },
          include: ['**/*.spec.ts', '**/*.test.ts'],
          // Nested git worktrees (.claude/worktrees) hold whole copies of the repo: their tests are not this tree's tests
          exclude: ['**/node_modules/**', '**/dist/**', '.claude/**', ...BROWSER_SPECS],
          sequence: { groupOrder: 0 },
        },
      },
      // Real-Chromium specs (REV-230): run after the unit group, one file at a time, with timeouts sized for a browser launch
      {
        extends: true,
        test: {
          name: 'browser',
          include: [...BROWSER_SPECS],
          exclude: ['**/node_modules/**', '**/dist/**', '.claude/**'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
