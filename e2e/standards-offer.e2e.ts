import { expect, test } from '@playwright/test';
import { COMPLEX_LEAD, DEMO_OWNER, signIn, trackPageErrors } from './sign-in.js';

// REV-124: a complex site waits for review with the SEO and web-standards offer instead of a prototype. The spec only
// reads: "Generate redesign anyway" is shown but never clicked.
test('the seeded complex site shows the standards offer in the second step', async ({ page }) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);

  const queue = page.getByRole('list', { name: 'Needs you' });
  await expect(queue.getByText(COMPLEX_LEAD)).toBeVisible();
  await queue.getByText(COMPLEX_LEAD).click();

  const review = page.getByRole('region', { name: 'Selected lead' });
  await expect(review.getByRole('heading', { name: COMPLEX_LEAD })).toBeVisible();

  await review.getByRole('button', { name: 'Next: SEO & standards' }).click();
  await expect(review.getByRole('tab', { name: /SEO & standards/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(review.getByTestId('standards-offer')).toBeVisible();
  await expect(review.getByRole('heading', { name: 'SEO & web-standards offer' })).toBeVisible();
  // A fix with its code to copy, and one that is advice only
  const fix = review.getByTestId('standards-fix-viewport');
  await expect(fix.getByText('Mobile viewport')).toBeVisible();
  await expect(fix.getByRole('button', { name: /Copy the fix for/ })).toBeVisible();
  await expect(review.getByTestId('standards-fix-singleH1').getByText(/Advice:/)).toBeVisible();
  await expect(review.getByRole('button', { name: 'Generate redesign anyway' })).toBeEnabled();

  expect(pageErrors).toEqual([]);
});
