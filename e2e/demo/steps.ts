import { expect, type Locator, type Page } from '@playwright/test';
import { QUEUE_NAMES } from '@revamp/shared-types';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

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

/**
 * Checks a lead's status on its item in a bucket, reloading the queue until it shows: a worker or a tracking hit moves a
 * lead without telling an open page.
 */
export async function expectStatus(
  page: Page,
  bucket: Bucket,
  name: string,
  status: string,
  timeout = 20_000,
): Promise<void> {
  await expect(async () => {
    await page.goto('/');
    await page.getByRole('tab', { name: new RegExp(`^${bucket}`) }).click();
    const item = page
      .getByRole('list', { name: bucket })
      .getByRole('button')
      .filter({ has: page.getByText(name, { exact: true }) });
    await expect(item).toContainText(status, { timeout: 2_000 });
  }).toPass({ timeout });
}

/**
 * Sends the approved email at once: the API delays it by a random 15 to 45 s to pace a sender. Only the delay is
 * skipped; the email worker still does all its checks.
 */
export async function sendNow(): Promise<void> {
  const url = process.env['E2E_REDIS_URL'];
  if (!url) throw new Error('E2E_REDIS_URL is not set: run the acts with `npm run demo:rehearse`.');
  const connection = new Redis(url, { maxRetriesPerRequest: null });
  const queue = new Queue(QUEUE_NAMES.EMAIL_DISPATCH, { connection });
  try {
    await expect
      .poll(async () => (await queue.getDelayed()).length, { timeout: 10_000 })
      .toBeGreaterThan(0);
    for (const job of await queue.getDelayed()) await job.promote();
  } finally {
    await queue.close();
    connection.disconnect();
  }
}
