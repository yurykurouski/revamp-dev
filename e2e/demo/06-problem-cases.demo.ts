import { expect, test } from '@playwright/test';
import { COMPLEX_LEAD, DEMO_OWNER, signIn, trackPageErrors } from '../sign-in.js';
import { openFromQueue } from './steps.js';

const FAILED_LEAD = 'Demo Auto Repair';

test('act 6: when things do not fit', async ({ page }) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);

  await test.step('a failed audit is retried', async () => {
    const lead = await openFromQueue(page, 'Needs you', FAILED_LEAD);
    await expect(lead.getByRole('alert').first()).toContainText('(demo data)');
    await expect(lead.getByRole('button', { name: 'Reject lead' }).first()).toBeVisible();
    const retry = lead.getByRole('button', { name: 'Retry audit' });
    // The lead can be Audit failed again before the page refetches, so the accepted request is the proof, not the button
    const retried = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/audits/trigger'),
    );
    await retry.click();
    expect((await retried).ok()).toBe(true);
    // The domain does not exist, a permanent error: it fails again at once, with the crawler's own reason
    await expect(async () => {
      const again = await openFromQueue(page, 'Needs you', FAILED_LEAD);
      await expect(again.getByRole('button', { name: 'Retry audit' })).toBeVisible({
        timeout: 2_000,
      });
      await expect(again.getByRole('alert').first()).not.toContainText('(demo data)', {
        timeout: 2_000,
      });
    }).toPass({ timeout: 60_000 });
  });

  await test.step('a value that was not measured', async () => {
    const lead = await openFromQueue(page, 'In progress', 'Demo Law Office');
    await expect(lead.getByText(/^Not measured\./)).toBeVisible();
  });

  await test.step('a lead with no contact email', async () => {
    const lead = await openFromQueue(page, 'In progress', 'Demo Beauty Salon');
    await lead.getByRole('tab', { name: 'Email' }).click();
    await expect(lead.getByText('No contact email. Add one before approval')).toBeVisible();
  });

  await test.step('a complex site and the country rule', async () => {
    const lead = await openFromQueue(page, 'Needs you', COMPLEX_LEAD);
    await lead.getByRole('tab', { name: 'SEO & standards' }).click();
    await expect(lead.getByTestId('standards-offer')).toBeVisible();
    // Never clicked: it asks the model
    await expect(lead.getByRole('button', { name: 'Generate redesign anyway' })).toBeEnabled();
    await lead.getByRole('tab', { name: 'Email' }).click();
    await expect(lead.getByTestId('marketing-consent-notice')).toBeVisible();
    await expect(lead.getByRole('button', { name: 'Approve & send (HITL)' })).toBeDisabled();
  });

  expect(pageErrors).toEqual([]);
});
