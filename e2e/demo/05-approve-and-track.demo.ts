import { expect, test } from '@playwright/test';
import { DEMO_OWNER, NEEDS_APPROVAL_LEAD, signIn, trackPageErrors } from '../sign-in.js';
import { expectStatus, openFromQueue, sendNow } from './steps.js';

const BISTRO = 'Demo Bistro';
const BUILDERS = 'Demo Builders';

test('act 5: approve and track', async ({ page, browser, request }) => {
  const api = process.env['E2E_API_URL']!;
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);

  await test.step('approve', async () => {
    const lead = await openFromQueue(page, 'Needs you', NEEDS_APPROVAL_LEAD);
    await lead.getByRole('tab', { name: 'Email' }).click();
    await expect(lead.getByTestId('marketing-country-note')).toContainText(
      'the owner consented to be contacted',
    );
    const approve = lead.getByRole('button', { name: 'Approve & send (HITL)' });
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(
      page.getByRole('dialog', { name: 'Approve with missing business data?' }),
    ).toBeHidden();
    await expect(page.getByText(`${NEEDS_APPROVAL_LEAD}: outreach approved.`)).toBeVisible();
    await expectStatus(page, 'Outreach', NEEDS_APPROVAL_LEAD, 'Scheduled');
  });

  // The recipient: signed out, in a browser of their own
  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();

  await test.step('the email, the click and the visit', async () => {
    await sendNow();
    await expectStatus(page, 'Outreach', NEEDS_APPROVAL_LEAD, 'Sent');
    const lead = await openFromQueue(page, 'Outreach', NEEDS_APPROVAL_LEAD);
    await lead.getByRole('tab', { name: 'Email' }).click();
    await lead.getByRole('button', { name: 'View sent email' }).click();
    const outbox = page.getByRole('dialog', { name: 'Outbox' });
    await expect(outbox.getByText('Simulated – not delivered')).toBeVisible();
    const links = page.frameLocator('[title="Simulated email preview"]').getByRole('link');
    await expect(links.first()).toBeVisible();
    const addresses = await Promise.all(
      (await links.all()).map((link) => link.getAttribute('href')),
    );
    const tracked = addresses.find((address) => address?.includes('/track/click/'));
    expect(tracked, `links of the email: ${addresses.join(', ')}`).toBeTruthy();

    await visitor.goto(tracked!);
    await expect(visitor).toHaveURL(/[?&]token=/);
    await expectStatus(page, 'Outreach', NEEDS_APPROVAL_LEAD, 'Link clicked');
    // The page stays open: its tracker reports the visit after 30 s
    await expectStatus(page, 'Closed', NEEDS_APPROVAL_LEAD, 'Engaged (30s+ / CTA)', 45_000);
  });

  await test.step('tracking pixel and link of a seeded lead', async () => {
    expect((await request.get(`${api}/track/open/demo-token-bistro.gif`)).ok()).toBe(true);
    await expectStatus(page, 'Outreach', BISTRO, 'Opened');
    expect((await request.get(`${api}/track/click/demo-token-bistro`)).ok()).toBe(true);
    await expectStatus(page, 'Outreach', BISTRO, 'Link clicked');
  });

  await test.step('unsubscribe', async () => {
    await visitor.goto(`${api}/track/unsubscribe/demo-token-builders`);
    await expectStatus(page, 'Outreach', BUILDERS, 'Opened');
    await visitor.getByRole('button', { name: 'Unsubscribe' }).click();
    await expectStatus(page, 'Closed', BUILDERS, 'Unsubscribed');
  });

  await visitorContext.close();
  expect(pageErrors).toEqual([]);
});
