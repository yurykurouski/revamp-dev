import { expect, test } from '@playwright/test';
import { DEMO_OWNER, NEEDS_APPROVAL_LEAD, signIn, trackPageErrors } from '../sign-in.js';
import { openFromQueue } from './steps.js';

const NEW_COLOR = '#7a1f5c';

test('act 4: review a lead', async ({ page, request }) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);
  const lead = await openFromQueue(page, 'Needs you', NEEDS_APPROVAL_LEAD);

  await test.step('audit', async () => {
    await expect(lead.getByText('LCP (speed)')).toBeVisible();
    await expect(lead.getByText('a11y issues')).toBeVisible();
    await expect(lead.getByRole('heading', { name: 'SEO & web standards' })).toBeVisible();
  });

  await test.step('prototype', async () => {
    await lead.getByRole('button', { name: 'Next: Prototype' }).click();
    const hex = lead.getByTestId('mvp-color-hex').getByRole('textbox');
    const apply = lead.getByTestId('mvp-colors-apply');

    // Text in the background color is refused
    await lead.getByTestId('mvp-color-role-bg').click();
    const background = await hex.inputValue();
    await lead.getByTestId('mvp-color-role-text').click();
    await hex.fill(background);
    await expect(apply).toBeDisabled();
    await expect(lead.getByText(/^Text needs at least/)).toBeVisible();

    await hex.fill(NEW_COLOR);
    await apply.click();
    const outcome = lead.getByTestId('mvp-page-outcome');
    await expect(outcome).toContainText('Colors and fonts published.', { timeout: 30_000 });
    await expect(outcome).toBeInViewport({ ratio: 1 });
    const address = await lead.getByTitle('MVP interactive sandbox preview').getAttribute('src');
    const published = await request.get(address!);
    expect(await published.text()).toContain(NEW_COLOR);

    await lead.getByTestId('mvp-version-restore-1').click();
    await expect(outcome).toContainText('Restored and published as version 3.', {
      timeout: 30_000,
    });
    await expect(outcome).toBeInViewport({ ratio: 1 });
  });

  await test.step('data check after the design changes', async () => {
    await lead.getByRole('tab', { name: 'Audit' }).click();
    await expect(
      lead.getByText('All critical business data from the original site is in the MVP'),
    ).toBeVisible();
    await expect(lead.getByText(/^Critical business data is missing/)).toBeHidden();
  });

  await test.step('email', async () => {
    await lead.getByRole('tab', { name: 'Email' }).click();
    const subject = lead.getByRole('textbox', { name: 'Subject' });
    await subject.fill(`${await subject.inputValue()} (rehearsal)`);
    await expect(lead.getByTestId('draft-save-status')).toHaveText('Draft saved');

    await lead.getByRole('button', { name: 'Send a test to myself' }).click();
    const dialog = page.getByRole('dialog', { name: 'Send test email' });
    await dialog.getByRole('textbox', { name: 'Recipient email' }).fill(DEMO_OWNER);
    await dialog.getByTestId('send-test-submit').click();
    await expect(
      lead.getByText(`Test email to ${DEMO_OWNER} simulated – not delivered.`),
    ).toBeVisible({ timeout: 30_000 });
  });

  expect(pageErrors).toEqual([]);
});
