import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';
import path from 'node:path';

const root = path.resolve(__dirname, '../../../../..');

const noConsoleFor = async (file: string) => {
  const eslint = new ESLint({ cwd: root });
  const config = await eslint.calculateConfigForFile(path.join(root, file));
  const rule = config.rules?.['no-console'];
  return Array.isArray(rule) ? rule[0] : rule;
};

describe('no-console in the dashboard (REV-212)', () => {
  it('is an error in dashboard source', async () => {
    expect([2, 'error']).toContain(await noConsoleFor('apps/dashboard/src/pages/AuthPage.tsx'));
  });

  it('is off only in the logger', async () => {
    expect([0, 'off']).toContain(await noConsoleFor('apps/dashboard/src/utils/logger.ts'));
  });

  it('stays off in the other apps', async () => {
    expect([0, 'off']).toContain(await noConsoleFor('apps/api/src/index.ts'));
  });
});
