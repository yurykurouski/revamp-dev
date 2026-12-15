import { expect, test } from '@playwright/test';
import { DEMO_OWNER, NEEDS_APPROVAL_LEAD, signIn, trackPageErrors } from './sign-in.js';

// REV-213: the owner signs in and reads a lead through the three review steps. The spec only reads: it never clicks
// Approve, Send test, Regenerate, Reject, Retry or Add lead, so it can never write.
test('an owner signs in and moves through the audit, prototype and email steps of a lead', async ({
  page,
}) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);

  // The seeded NEEDS_APPROVAL lead waits in "Needs you"
  await expect(page.getByRole('tab', { name: /^Needs you/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const queue = page.getByRole('list', { name: 'Needs you' });
  await expect(queue.getByText(NEEDS_APPROVAL_LEAD)).toBeVisible();
  await queue.getByText(NEEDS_APPROVAL_LEAD).click();

  const review = page.getByRole('region', { name: 'Selected lead' });
  await expect(review.getByRole('heading', { name: NEEDS_APPROVAL_LEAD })).toBeVisible();

  // Step 1, Audit: the measured values of the seeded audit
  await expect(review.getByText('Step 1 of 3')).toBeVisible();
  await expect(review.getByText('LCP (speed)')).toBeVisible();
  await expect(review.getByText('a11y issues')).toBeVisible();
  await expect(review.getByRole('tab', { name: /Audit/ })).toHaveAttribute('aria-selected', 'true');

  // Step 2, Prototype
  await review.getByRole('button', { name: 'Next: Prototype' }).click();
  await expect(review.getByText('Step 2 of 3')).toBeVisible();
  await expect(review.getByRole('tab', { name: /Prototype/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(review.getByTestId('prototype-card')).toBeVisible();

  // Step 3, Email: the seeded lead's default draft; Approve is shown but never clicked
  await review.getByRole('button', { name: 'Next: Email' }).click();
  await expect(review.getByText('Step 3 of 3')).toBeVisible();
  await expect(review.getByRole('textbox', { name: /Subject/ })).toHaveValue(
    `A prototype of an updated website for ${NEEDS_APPROVAL_LEAD}`,
  );
  await expect(review.getByRole('button', { name: /Approve & send/ })).toBeVisible();

  expect(pageErrors).toEqual([]);
});
