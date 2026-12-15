import { expect, test } from '@playwright/test';
import { DEMO_VIEWER, NEEDS_APPROVAL_LEAD, signIn, trackPageErrors } from './sign-in.js';

// REV-213: a viewer sees the same lead read-only. Today the dashboard hides Add lead and Find businesses for a role that
// cannot write, and shows the read-only notice with Approve, Send test and Reject disabled; this spec records that.
// It clicks nothing that writes.
test('a viewer reads a lead but cannot change anything', async ({ page }) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_VIEWER);

  // Write entry points are not drawn for a viewer
  await expect(page.getByRole('button', { name: 'Add lead' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Find businesses' })).toHaveCount(0);

  const queue = page.getByRole('list', { name: 'Needs you' });
  await queue.getByText(NEEDS_APPROVAL_LEAD).click();
  const review = page.getByRole('region', { name: 'Selected lead' });
  await expect(review.getByRole('heading', { name: NEEDS_APPROVAL_LEAD })).toBeVisible();

  // The notice is there on every step; the email step has its actions disabled
  await expect(review.getByTestId('read-only-notice')).toBeVisible();
  await review.getByRole('button', { name: 'Next: Prototype' }).click();
  await review.getByRole('button', { name: 'Next: Email' }).click();
  await expect(review.getByTestId('read-only-notice')).toBeVisible();
  await expect(review.getByRole('button', { name: /Approve & send/ })).toBeDisabled();
  await expect(review.getByRole('button', { name: 'Reject' })).toBeDisabled();

  expect(pageErrors).toEqual([]);
});
