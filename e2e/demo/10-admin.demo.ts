import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { DEMO_OWNER, signIn, trackPageErrors } from '../sign-in.js';

const SUBJECT = 'team@fitness-club.test';

test('act 10: platform admin and operations', async ({ page, request }) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);
  await page.getByRole('navigation').getByRole('link', { name: 'Admin' }).click();

  await test.step('the simulation gives the same result twice', async () => {
    await page.getByRole('tab', { name: 'Simulation' }).click();
    const scenario = page.getByTestId('simulation-scenario').first();
    const run = async () => {
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith('/admin/simulations'),
      );
      await page.getByRole('button', { name: 'Run simulation' }).click();
      const response = await answered;
      expect(response.ok()).toBe(true);
      await expect(scenario).toBeVisible();
      // The answers, not the screen: the first report is still shown while the second one renders. The whole report is
      // seeded, so no field of it may differ
      return ((await response.json()) as { data: { scenarios: unknown[] } }).data;
    };
    const first = await run();
    expect(first.scenarios.length).toBeGreaterThan(0);
    expect(await run()).toEqual(first);
  });

  await test.step('a data-subject request: look up, export, do not erase', async () => {
    await page.getByRole('tab', { name: 'Privacy' }).click();
    const lookUp = async () => {
      await page.getByRole('textbox', { name: 'Email address or domain' }).fill(SUBJECT);
      await page.getByRole('button', { name: 'Look up' }).click();
      await expect(
        page.getByTestId('privacy-matches').getByRole('row', { name: 'Leads 1', exact: true }),
      ).toBeVisible();
    };
    await lookUp();

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^privacy-export-.*\.json$/);
    JSON.parse(await readFile(await file.path(), 'utf8'));

    await page.getByRole('button', { name: 'Erase…' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Erase data' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await lookUp();
  });

  await test.step('the API reference and metrics', async () => {
    const { origin } = new URL(process.env['E2E_API_URL']!);
    expect((await request.get(`${origin}/api/v1/openapi.json`)).status()).toBe(200);
    expect((await request.get(`${origin}/metrics`)).status()).toBe(200);
  });

  expect(pageErrors).toEqual([]);
});
