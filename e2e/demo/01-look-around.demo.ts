import { expect, test } from '@playwright/test';
import { DEMO_OWNER, signIn, trackPageErrors } from '../sign-in.js';

test('act 1: sign in and look around', async ({ page }) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);
  const needsYou = page.getByRole('tab', { name: /^Needs you/ });
  await expect(needsYou).toHaveAttribute('aria-selected', 'true');
  for (const bucket of ['In progress', 'Outreach', 'Closed']) {
    await expect(page.getByRole('tab', { name: new RegExp(`^${bucket}`) })).toBeVisible();
  }

  // The list must be loaded before the shortcuts have something to move over
  const selected = page.getByRole('list', { name: 'Needs you' }).getByRole('button', {
    disabled: false,
  });
  await expect(selected.first()).toBeVisible();
  await page.keyboard.press('j');
  await page.keyboard.press('k');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/leads\/[0-9a-f]{24}$/);

  await page.keyboard.press('1');
  const caption = page.getByTestId('queue-caption');
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('button', { name: /^40–69 \(/ }).click();
  await expect(caption).toContainText(/\d+ of \d+$/);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(caption).not.toContainText(/\d+ of \d+$/);

  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(help).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();

  await page.keyboard.press('2');
  await expect(page.getByRole('heading', { name: 'All leads' })).toBeVisible();
  for (const view of ['Table', 'Board']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await expect(page.getByText('Demo Bistro', { exact: true })).toBeVisible();
  }

  await page.keyboard.press('/');
  await page.keyboard.type('clinic');
  await expect(page.getByText('Demo Clinic', { exact: true })).toBeVisible();
  await expect(page.getByText('Demo Bistro', { exact: true })).toBeHidden();
  const search = page.getByRole('searchbox', { name: 'Search leads' });
  await search.fill('');
  await search.blur();

  await page.keyboard.press('3');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Settings');
  const light = page.getByRole('button', { name: 'Light' });
  await light.click();
  await expect(light).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('combobox').filter({ hasText: 'English' }).click();
  await page.getByRole('option', { name: 'Polski' }).click();
  await expect(heading).toHaveText('Ustawienia');
  await page.getByRole('combobox').filter({ hasText: 'Polski' }).click();
  await page.getByRole('option', { name: 'English' }).click();
  await expect(heading).toHaveText('Settings');

  expect(pageErrors).toEqual([]);
});
