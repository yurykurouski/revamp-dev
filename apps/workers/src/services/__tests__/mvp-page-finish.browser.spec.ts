import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finishMvpPage } from '../mvp-page-finish.js';
import { VALID } from './fixtures/page-gen/page.js';

// A finished model-designed page in real Chromium (REV-138): it runs only the scripts code adds (booking, tracker)
// without errors, and every request goes to Google Fonts, the site's own images or the tracker's API.

const API = 'https://api.revamp.test/api/v1';
const ALLOWED_ORIGINS = new Set([
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
  'https://falco-dent.pl',
  'https://api.revamp.test',
]);

const context: Parameters<typeof finishMvpPage>[1] = {
  businessName: 'Falco-Dent',
  language: 'pl',
  services: ['Implanty'],
  contacts: { phone: '+48 600 100 200', address: 'ul. Długa 5, Kraków' },
  seo: { description: 'Gabinet stomatologiczny w Krakowie' },
  logoUrl: 'https://falco-dent.pl/logo.png',
  theme: {
    primary: '#0a5c8a',
    accent: '#f2a900',
    bg: '#ffffff',
    surface: '#f5f7fa',
    text: '#111111',
    fontHeading: 'serif',
    fontBody: 'sans-serif',
  },
  publicApiUrl: API,
};
const html = finishMvpPage(VALID, context);

describe('a finished page in Chromium (REV-138)', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('runs without errors or dialogs and loads only allowed hosts', async () => {
    const page = await browser.newPage();
    const requested: string[] = [];
    const errors: string[] = [];
    let dialogs = 0;
    await page.route('**/*', (route) => {
      requested.push(route.request().url());
      return route.abort();
    });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => {
      dialogs++;
      void dialog.dismiss();
    });

    await page.setContent(html, { waitUntil: 'load' });
    await page.waitForTimeout(200);

    expect(errors).toEqual([]);
    expect(dialogs).toBe(0);
    const outside = requested.filter(
      (url) => !url.startsWith('data:') && !ALLOWED_ORIGINS.has(new URL(url).origin),
    );
    expect(outside).toEqual([]);
    // The booking form and its script are live
    expect(await page.locator('#booking form').count()).toBe(1);
    await page.close();
  }, 30_000);

  it('sends a booking only after the visitor ticks the consent box (REV-313)', async () => {
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.abort());
    await page.setContent(finishMvpPage(VALID, { ...context, trackingToken: 'tok-1' }), {
      waitUntil: 'load',
    });
    // Records what the page reports, in place of the network
    await page.evaluate(() => {
      const events: string[] = [];
      Object.assign(window, { events });
      navigator.sendBeacon = (_url, data) => {
        void (data as Blob).text().then((body) => events.push(body));
        return true;
      };
    });
    const bookings = () =>
      page.evaluate(() =>
        (window as unknown as { events: string[] }).events.filter((e) =>
          e.includes('booking_intent'),
        ),
      );

    expect(await page.locator('#policy-consent').isChecked()).toBe(false);
    await page.fill('#lead-name', 'Anna');
    await page.fill('#lead-phone', '+48 600 100 200');
    await page.click('#booking-submit-btn');
    // Longer than the script's 300 ms delay before the confirmation
    await page.waitForTimeout(600);
    expect(await page.locator('#lead-booking-form').isVisible()).toBe(true);
    expect(await page.locator('#booking-success-message').isVisible()).toBe(false);
    expect(await bookings()).toEqual([]);

    await page.check('#policy-consent');
    await page.click('#booking-submit-btn');
    await page.locator('#booking-success-message').waitFor({ state: 'visible' });
    expect(await bookings()).toHaveLength(1);
    await page.close();
  }, 30_000);
});
