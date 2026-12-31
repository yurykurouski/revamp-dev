import { expect, type Locator, type Page } from '@playwright/test';

// REV-315: shared steps of the rehearsal's acts. Like the e2e specs they read the page through roles, visible English
// text and existing test ids.

export type Bucket = 'Needs you' | 'In progress' | 'Outreach' | 'Closed';

/** Opens the queue on a bucket's tab, selects the lead and returns the region with its review */
export async function openFromQueue(page: Page, bucket: Bucket, name: string): Promise<Locator> {
  await page.goto('/');
  await page.getByRole('tab', { name: new RegExp(`^${bucket}`) }).click();
  await page.getByRole('list', { name: bucket }).getByText(name, { exact: true }).click();
  const region = page.getByRole('region', { name: 'Selected lead' });
  await expect(region.getByRole('heading', { name, exact: true })).toBeVisible();
  return region;
}
