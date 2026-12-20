import { expect, type Page } from '@playwright/test';

// REV-213: shared steps of the specs. They read the page through roles and visible English text (the specs run with
// locale en-US, so the dashboard starts in English).

/** The demo accounts of `@revamp/db` (packages/db/src/seed/demo-dataset.ts); scripts/e2e.ts seeds them */
export const DEMO_PASSWORD = 'demo-owner-password';
export const DEMO_OWNER = 'demo-owner@revamp-demo.test';
export const DEMO_VIEWER = 'demo-viewer@revamp-demo.test';

/** The seeded lead of status NEEDS_APPROVAL */
export const NEEDS_APPROVAL_LEAD = 'Demo Fitness Club';

/** The seeded complex site: it waits for review with the SEO and web-standards offer, not a prototype (REV-124) */
export const COMPLEX_LEAD = 'Demo Multi-service Clinic';

/** Collects uncaught exceptions of the page; a spec asserts that the list is empty at its end */
export function trackPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

/** Signs in through the form on the sign-in page and waits for the review queue */
export async function signIn(page: Page, email: string, password = DEMO_PASSWORD): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Review queue' })).toBeAttached();
}
