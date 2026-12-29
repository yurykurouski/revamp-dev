import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrandExtractorService } from '../brand-extractor.service.js';
import { browserService, EVALUATE_NAME_SHIM } from '../browser.service.js';

// What the audit reads from and captures of a real page (REV-313)

describe('the audit in real Chromium (REV-313)', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('takes the real phone past a date and no countdown as opening hours', async () => {
    const context = await browser.newContext();
    await context.addInitScript({ content: EVALUATE_NAME_SHIM });
    const page = await context.newPage();
    await page.setContent(`
      <header>EHU</header>
      <div class="hourse time_left">14</div>
      <div class="contact-news">23-12-2026 News</div>
      <footer>
        <div class="footer-contacts__phone">
          +370 5 263 9650 </div>
      </footer>`);

    const raw = await browserService.extractRawBrandData(page);
    const { contacts } = BrandExtractorService.processBrandData(raw, 'EHU');

    expect(contacts.phone).toBe('+370 5 263 9650');
    expect(contacts.workingHours).toBeUndefined();
    await context.close();
  }, 30_000);
});
