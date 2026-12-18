import { expect, test } from '@playwright/test';
import { DEMO_OWNER, signIn, trackPageErrors } from './sign-in.js';

// REV-196: the owner opens Analytics from the rail and reads the demo studio's funnel. The spec only reads: it clicks
// the rail entry and nothing that writes.
test('an owner opens Analytics from the rail and sees the tiles and the funnel', async ({
  page,
}) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);

  // REV-292: let the queue pin its lead in the URL first; a rail click while the list loads used to be replaced by it
  await expect(page).toHaveURL(/[?&]lead=/);
  await page.getByRole('link', { name: 'Analytics' }).click();
  await expect(page).toHaveURL(/\/analytics$/);
  await expect(page.getByRole('heading', { name: 'Analytics', level: 1 })).toBeVisible();

  for (const label of ['Total leads', 'Open rate', 'Click rate', 'Average audit score']) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }

  const funnel = page.getByRole('list', { name: 'Lead funnel' });
  await expect(funnel).toBeVisible();
  await expect(funnel.getByRole('listitem')).toHaveCount(13);
  await expect(funnel.getByText('Awaiting review', { exact: true })).toBeVisible();

  // Delivery is simulated, and the page says so
  await expect(page.getByText('Simulated – not delivered')).toBeVisible();

  expect(pageErrors).toEqual([]);
});
