import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { clippedElements, documentOverflow, savePageScreenshot, smallControls } from './layout.js';
import { DEMO_OWNER, NEEDS_APPROVAL_LEAD, signIn, trackPageErrors } from './sign-in.js';

// REV-214: the layout guard. It walks every page state of the dashboard at 375x812 (a phone: touch, `pointer: coarse`)
// and at 1440x900, and checks that nothing scrolls sideways or is clipped by the viewport and, on the phone, that
// every control is at least 44x44. It only opens and closes dialogs and drawers: it never submits, approves,
// generates or sends. With E2E_SCREENSHOTS_DIR set (`npm run screenshots`) it also saves a full-page screenshot of
// every state, named `<state>-<width>.png`.

const SCREENSHOTS_DIR = process.env['E2E_SCREENSHOTS_DIR'];
if (SCREENSHOTS_DIR) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

/** Checks the current state; returns the problems, each with the state's name */
async function inspect(
  page: Page,
  state: string,
  width: number,
  touch: boolean,
): Promise<string[]> {
  // Let the layout settle (fonts, lazy chunks, transitions)
  await page.waitForTimeout(500);
  if (SCREENSHOTS_DIR) {
    await savePageScreenshot(page, path.join(SCREENSHOTS_DIR, `${state}-${width}.png`), touch);
  }
  const problems = [...(await documentOverflow(page)), ...(await clippedElements(page))];
  if (touch) problems.push(...(await smallControls(page)));
  return problems.map((problem) => `[${state} @${width}] ${problem}`);
}

async function walk(page: Page, width: number, touch: boolean): Promise<string[]> {
  const problems: string[] = [];
  const check = async (state: string) => {
    problems.push(...(await inspect(page, state, width, touch)));
  };

  // Public pages
  await page.goto('/login');
  await check('login');
  await page.goto('/register');
  await check('register');
  await page.goto('/invite/not-a-real-token');
  await check('invite-invalid');
  await page.goto('/check');
  await check('owner-check');
  await page.goto('/privacy');
  await check('privacy');

  // The queue and the open lead through its three steps
  await signIn(page, DEMO_OWNER);
  await check('queue');
  await page.getByText(NEEDS_APPROVAL_LEAD).first().click();
  await check('queue-lead-audit');
  const leadId = new URL(page.url()).searchParams.get('lead');
  expect(leadId, 'the queue puts the open lead in the URL').toBeTruthy();
  await page.getByRole('button', { name: 'Next: Prototype' }).click();
  await check('queue-lead-prototype');
  await page.getByRole('button', { name: 'Next: Email' }).click();
  await check('queue-lead-email');

  // A lead whose audit failed: its error alert with Retry and Reject (never clicked)
  await page.getByText('Demo Auto Repair').first().click();
  await check('queue-lead-failed');

  // All leads: the board and the table
  await page.goto('/leads');
  await check('leads-kanban');
  await page.getByRole('button', { name: /table/i }).first().click();
  await check('leads-table');

  // The lead page and the full-window preview with the Design tools
  await page.goto(`/leads/${leadId}`);
  await check('lead-detail');
  await page.goto(`/leads/${leadId}/preview`);
  await check('lead-preview');
  const tools = page.getByRole('button', { name: /design tools/i }).first();
  if (await tools.isVisible()) {
    await tools.click();
    await check('lead-preview-design-tools');
  }

  // The rest of the rail
  for (const [state, route] of [
    ['market', '/market'],
    ['settings', '/settings'],
    ['team', '/team'],
  ] as const) {
    await page.goto(route);
    await check(state);
  }

  // The top bar's two dialogs: opened and closed, never submitted
  await page.goto('/');
  await page.getByRole('button', { name: 'Find businesses' }).last().click();
  await check('discovery-drawer');
  await page.keyboard.press('Escape');
  await page
    .getByRole('button', { name: /Add lead/ })
    .last()
    .click();
  await check('add-lead-dialog');
  await page.keyboard.press('Escape');
  return problems;
}

test.describe('phone, 375x812 with touch', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });

  test('no page state scrolls sideways, clips content or has a control under 44px', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const pageErrors = trackPageErrors(page);
    expect(await walk(page, 375, true)).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe('desktop, 1440x900', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('no page state scrolls sideways or clips content', async ({ page }) => {
    test.setTimeout(240_000);
    const pageErrors = trackPageErrors(page);
    expect(await walk(page, 1440, false)).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
