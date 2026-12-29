import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrandExtractorService } from '../brand-extractor.service.js';
import { browserService, EVALUATE_NAME_SHIM, FULL_PAGE_MAX_HEIGHT } from '../browser.service.js';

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

  it.each([
    { width: 1440, height: 900, scale: 1, content: 500, png: [1440, 900] },
    { width: 1440, height: 900, scale: 1, content: 3000, png: [1440, 3000] },
    { width: 1440, height: 900, scale: 1, content: 20000, png: [1440, 12000] },
    { width: 375, height: 812, scale: 2, content: 3000, png: [750, 6000] },
  ])(
    'captures a $content px page that overflows sideways at the width of a $width px viewport',
    async ({ width, height, scale, content, png }) => {
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: scale,
      });
      await context.addInitScript({ content: EVALUATE_NAME_SHIM });
      const page = await context.newPage();
      await page.setContent(
        `<body style="margin:0"><div style="width:30000px;height:${content}px"></div></body>`,
      );
      const maxHeight = width > 1000 ? FULL_PAGE_MAX_HEIGHT.desktop : FULL_PAGE_MAX_HEIGHT.mobile;

      const buffer = await browserService.captureFullPageScreenshot(page, maxHeight);

      // The PNG header holds the width at byte 16 and the height at byte 20
      expect([buffer.readUInt32BE(16), buffer.readUInt32BE(20)]).toEqual(png);
      await context.close();
    },
    60_000,
  );
});
