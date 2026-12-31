import { expect, test } from '@playwright/test';
import { DEMO_OWNER, signIn, trackPageErrors } from '../sign-in.js';

test('act 1: sign in and look around', async ({ page }) => {
  const pageErrors = trackPageErrors(page);
  await signIn(page, DEMO_OWNER);
  expect(pageErrors).toEqual([]);
});
