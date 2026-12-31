import { expect, test } from '@playwright/test';
import { DEMO_OWNER, NEEDS_APPROVAL_LEAD, signIn, trackPageErrors } from '../sign-in.js';

const INVITED = 'rehearsal-viewer@revamp-demo.test';
/** Of the account this run creates in its throw-away database */
const INVITED_PASSWORD = 'rehearse-pw1';

test('act 7: team, roles and analytics', async ({ page, browser }) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);
  await page.getByRole('navigation').getByRole('link', { name: 'Team' }).click();
  const member = page.getByTestId('member-row').filter({ hasText: INVITED });

  const invitedContext = await browser.newContext();
  const invited = await invitedContext.newPage();
  const invitedErrors = trackPageErrors(invited);
  const addLead = invited.getByRole('button', { name: 'Add lead' });

  await test.step('invite a viewer', async () => {
    await page.getByRole('textbox', { name: 'Email' }).fill(INVITED);
    await page.getByRole('combobox', { name: 'Role' }).last().selectOption({ label: 'Viewer' });
    await page.getByRole('button', { name: 'Create invitation' }).click();
    const link = page.getByTestId('invitation-link').getByRole('textbox');
    await expect(link).toHaveValue(/\/invite\//);
    await expect(page.getByTestId('invitation-row').filter({ hasText: INVITED })).toBeVisible();

    await invited.goto(await link.inputValue());
    await invited.getByLabel('Password').fill(INVITED_PASSWORD);
    await invited.getByRole('button', { name: 'Create account' }).click();
    await expect(invited.getByRole('heading', { name: 'Review queue' })).toBeAttached();
  });

  await test.step('the viewer reads only', async () => {
    await expect(invited.getByTestId('read-only-notice')).toBeVisible();
    await expect(addLead).toBeHidden();
  });

  await test.step('the role changes, then the member is removed', async () => {
    await page.reload();
    await member.getByRole('combobox', { name: 'Role' }).selectOption({ label: 'Operator' });
    await expect(async () => {
      await invited.reload();
      await expect(addLead).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });

    await member.getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('button', { name: 'Remove member' }).click();
    await expect(member).toBeHidden();
    await invited.reload();
    await expect(invited.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(invited.getByText(NEEDS_APPROVAL_LEAD)).toBeHidden();
  });

  await test.step('the studio sender and analytics', async () => {
    await page.keyboard.press('3');
    await expect(page.getByRole('heading', { name: 'Studio sender' })).toBeVisible();
    await expect(page.getByText(/^Outreach goes out from/)).toBeVisible();
    await page.keyboard.press('5');
    // The seed has one of each, act 5 added one
    await expect(page.getByTestId('funnel-ENGAGED')).toHaveText('Engaged (30s+ / CTA)2');
    await expect(page.getByTestId('funnel-UNSUBSCRIBED')).toHaveText('Unsubscribed2');
  });

  await invitedContext.close();
  expect(pageErrors).toEqual([]);
  expect(invitedErrors).toEqual([]);
});
