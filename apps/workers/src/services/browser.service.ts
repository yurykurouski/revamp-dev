import { chromium, Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright';
import { axeService, AxeAuditResult } from './axe.service.js';
import { RawVitals, VitalsService, vitalsService, VitalsAuditResult } from './vitals.service.js';
import { RawBrandExtractionData } from './brand-extractor.service.js';
import { extractSiteContentInPage, RawSiteContent } from './site-content.extractor.js';
import { cookieConsentService, CookieConsentOutcome } from './cookie-consent.service.js';
import { collectComplexitySignalsInPage, RawComplexitySignals } from './site-complexity.service.js';
import { collectEraFactsInPage, RawEraFacts } from './site-era.page.js';
import { MAX_HTML_BYTES } from './site-assessment.service.js';
import { startEgressGuard, EGRESS_HEADER, type EgressGuard } from './egress-guard.js';
import { BLOCKED_ADDRESS_AUDIT_ERROR } from '@revamp/validation';
import { env } from '../config/env.js';

/** The phone the audit measures on; the published MVP is measured on the same one (REV-119) */
const MOBILE_CONTEXT: BrowserContextOptions = {
  viewport: { width: 375, height: 812 },
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

/**
 * REV-260: thrown when the site, a redirect hop or a client-side redirect points to an internal address. The message is
 * fixed and starts with BLOCKED_ADDRESS, which `isPermanentAuditError` treats as final (no retries).
 */
export class BlockedAddressError extends Error {
  constructor() {
    super(BLOCKED_ADDRESS_AUDIT_ERROR);
    this.name = 'BlockedAddressError';
  }
}

/** A context with the egress guard that is its proxy (REV-260); both close together */
export interface GuardedContext {
  context: BrowserContext;
  guard: EgressGuard;
}

/** Our own storage origin, the only one an audit page may load without the address check (never a third-party site's) */
export function storageOrigins(): string[] {
  try {
    return [new URL(env.S3_PUBLIC_URL ?? env.S3_ENDPOINT).origin];
  } catch {
    return [];
  }
}

export interface ScreenshotResult {
  /** Above-the-fold viewport screenshots (used for Vision LLM critique) */
  desktopBuffer: Buffer;
  mobileBuffer: Buffer;
  /** Full-page screenshots of the entire site (used for operator preview) */
  desktopFullBuffer: Buffer;
  mobileFullBuffer: Buffer;
}

/**
 * Maximum captured full-page height in CSS pixels. Keeps screenshots within
 * Playwright memory thresholds and below the WebP 16383px dimension limit
 * (mobile is rendered at deviceScaleFactor 2).
 */

export const FULL_PAGE_MAX_HEIGHT = {
  desktop: 12000,
  mobile: 8000,
} as const;

export interface FullAuditCrawlingResult extends ScreenshotResult {
  a11yResult: AxeAuditResult;
  vitalsResult: VitalsAuditResult;
  rawBrandData: RawBrandExtractionData;
  /** How each capture context handled the site's cookie consent UI (REV-33) */
  cookieConsent: { desktop: CookieConsentOutcome; mobile: CookieConsentOutcome };
  /** Raw DOM facts for the site complexity estimate; absent when collection failed (REV-38) */
  complexitySignals?: RawComplexitySignals;
  /** The dated-site check's page facts (REV-114, REV-141); absent with the reason when collection failed */
  eraFacts: { raw?: RawEraFacts; error?: string };
  /** The desktop page's HTML for the dated-site check (REV-114); absent when it could not be read */
  homeHtml?: string;
}

/**
 * Forces common scroll-reveal libraries (AOS, WOW.js, Animate.css, SAL, ScrollReveal-style
 * classes) into their final visible state and freezes transitions, so content that only
 * animates in while inside the viewport is not blank in full-page captures.
 */
export const REVEAL_ANIMATIONS_CSS = `
  [data-aos], .aos-init, .wow, .animate__animated, [data-sal], [data-scroll], [data-animate],
  .reveal, .fade-in, .fadeIn, .fade-up, .fadeInUp {
    opacity: 1 !important;
    visibility: visible !important;
    transform: none !important;
  }
  *, *::before, *::after {
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    animation-duration: 0s !important;
    animation-delay: 0s !important;
  }
`;

/**
 * Dev runners (tsx/esbuild with keepNames) wrap named inner functions in `__name(...)` calls.
 * Functions passed to page.evaluate() are serialized into the page, where that helper does not
 * exist, so the evaluation throws. This shim makes the helper a no-op inside every page.
 */
export const EVALUATE_NAME_SHIM = 'globalThis.__name = globalThis.__name || ((fn) => fn);';

/** How many freshly launched browsers a job may find disconnected before it fails instead of launching again */
const MAX_DEAD_LAUNCHES = 3;

/** One job's hold on the shared browser (REV-163): the browser is not closed while a lease on it is open */
interface BrowserLease {
  browser: Browser;
  release(): Promise<void>;
}

export class BrowserService {
  private browser: Browser | null = null;
  private jobCount: number = 0;
  private readonly maxJobsPerBrowser: number;
  private isLaunching: Promise<Browser> | null = null;
  /** Open leases per browser, the current one and any retired one still in use */
  private readonly leases = new Map<Browser, number>();
  /** Browsers past their job limit, closed when their last lease ends */
  private readonly retired = new Set<Browser>();

  constructor(maxJobsPerBrowser: number = 20) {
    this.maxJobsPerBrowser = maxJobsPerBrowser;
  }

  /**
   * Retrieves or initializes the shared Chromium instance. A browser past its job limit is retired, not closed:
   * the jobs still running in it finish there, and it closes when the last of them ends (REV-163).
   */
  async getBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      if (this.jobCount < this.maxJobsPerBrowser) return this.browser;
      this.retireCurrent();
    } else if (this.browser) {
      // Crashed or disconnected: its jobs fail on their own, and their releases only drop the count
      const dead = this.browser;
      this.browser = null;
      if (!this.leases.has(dead)) void this.closeQuietly(dead);
    }

    if (this.isLaunching) {
      return this.isLaunching;
    }

    this.isLaunching = (async () => {
      console.log('[BrowserService] Launching fresh Headless Chromium instance...');
      try {
        const launched = await chromium.launch({
          headless: true,
          // REV-270: Playwright closes the browser on SIGTERM/SIGINT/SIGHUP by default, which fails the running job before
          // the workers' own shutdown (index.ts) can drain it; that shutdown closes the browser itself, after the jobs
          handleSIGINT: false,
          handleSIGTERM: false,
          handleSIGHUP: false,
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            // REV-260: WebRTC may not send UDP around the egress guard proxy
            '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
          ],
        });
        this.browser = launched;
        this.jobCount = 0;
        return launched;
      } finally {
        this.isLaunching = null;
      }
    })();

    return this.isLaunching;
  }

  /**
   * Takes a lease on a browser under its job limit. The pick and the lease happen in one synchronous step, so no
   * other caller can retire and close the browser in between.
   */
  private async acquire(): Promise<BrowserLease> {
    let deadOnPick = 0;
    for (;;) {
      const current = this.browser;
      if (current && !current.isConnected() && ++deadOnPick >= MAX_DEAD_LAUNCHES) {
        this.browser = null;
        if (!this.leases.has(current)) void this.closeQuietly(current);
        throw new Error(`Chromium disconnected right after launch (${MAX_DEAD_LAUNCHES} attempts)`);
      }
      if (current && current.isConnected() && this.jobCount < this.maxJobsPerBrowser) {
        this.jobCount++;
        this.leases.set(current, (this.leases.get(current) ?? 0) + 1);
        let released = false;
        return {
          browser: current,
          release: async () => {
            if (released) return;
            released = true;
            await this.release(current);
          },
        };
      }
      await this.getBrowser();
    }
  }

  private async release(browser: Browser): Promise<void> {
    const open = (this.leases.get(browser) ?? 0) - 1;
    if (open > 0) {
      this.leases.set(browser, open);
      return;
    }
    this.leases.delete(browser);
    if (this.retired.delete(browser)) await this.closeQuietly(browser);
  }

  /** Stops leasing the current browser; it closes now when idle, else when its last lease ends */
  private retireCurrent(): void {
    const browser = this.browser;
    if (!browser) return;
    const open = this.leases.get(browser) ?? 0;
    console.log(
      `[BrowserService] Reached ${this.jobCount} jobs. Retiring browser (${open} jobs still running) and launching a fresh one...`,
    );
    this.browser = null;
    this.jobCount = 0;
    if (open > 0) this.retired.add(browser);
    else void this.closeQuietly(browser);
  }

  private async closeQuietly(browser: Browser): Promise<void> {
    try {
      await browser.close();
    } catch (err) {
      console.warn('[BrowserService] Error closing browser:', err);
    }
  }

  /**
   * Creates a browser context with the page-evaluation shim installed. Every context goes through the egress guard
   * (REV-260): a proxy of its own that refuses internal addresses, so a redirect, a subresource or a DNS answer that
   * changes cannot reach the internal network. Only `allowOrigins` (our own storage) are let through unchecked.
   */
  private async createContext(
    browser: Browser,
    options: BrowserContextOptions,
    guardOptions: { allowOrigins?: string[] } = {},
  ): Promise<GuardedContext> {
    const guard = await startEgressGuard(guardOptions);
    try {
      const context = await browser.newContext({ ...options, proxy: guard.proxy });
      if (typeof context.addInitScript === 'function') {
        await context.addInitScript({ content: EVALUATE_NAME_SHIM });
      }
      return { context, guard };
    } catch (error) {
      await guard.close().catch(() => {});
      throw error;
    }
  }

  /** Closes the context, then its guard; the guard closes even when the context does not */
  private async closeContext({ context, guard }: GuardedContext): Promise<void> {
    try {
      await context.close();
    } finally {
      await guard.close();
    }
  }

  /**
   * Safely navigates page to the target URL with 25s timeout and networkidle handling.
   * REV-260: a navigation the egress guard refused (an internal address in the site, a redirect hop or a client-side
   * redirect) throws BlockedAddressError; a host that does not resolve keeps the permanent ERR_NAME_NOT_RESOLVED.
   */
  private async navigateWithFallback(
    page: Page,
    url: string,
    timeoutMs: number,
    guard: EgressGuard,
  ): Promise<void> {
    try {
      const response = await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: timeoutMs,
      });
      // A plain-http main document or hop the guard refused comes back as a response with its header
      const egress = response?.headers()[EGRESS_HEADER];
      if (egress === 'blocked') throw new BlockedAddressError();
      if (egress === 'unresolved')
        throw new Error(`page.goto: net::ERR_NAME_NOT_RESOLVED at ${url}`);
      // Soft wait for networkidle up to 3.5s without crashing if tracking/analytics hang
      await page.waitForLoadState('networkidle', { timeout: 3500 }).catch(() => {});
    } catch (error: unknown) {
      if (error instanceof BlockedAddressError) throw error;
      if (error instanceof Error && error.message.includes('net::ERR_TUNNEL_CONNECTION_FAILED')) {
        // An https main document or a redirect hop the guard refused
        if (guard.blocked().some((b) => b.reason === 'blocked_address'))
          throw new BlockedAddressError();
        if (guard.blocked().some((b) => b.reason === 'unresolved'))
          throw new Error(`page.goto: net::ERR_NAME_NOT_RESOLVED at ${url}`);
      }
      const isTimeout =
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.message.includes('timeout'));
      if (isTimeout) {
        console.warn(
          `[BrowserService] Navigation timed out for ${url}. Falling back to domcontentloaded...`,
        );
        await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
      } else {
        throw error;
      }
    }

    // Detect Cloudflare / Bot challenge screens
    try {
      const pageTitle = typeof page.title === 'function' ? await page.title().catch(() => '') : '';
      const bodySnippet =
        typeof page.evaluate === 'function'
          ? await page.evaluate(() => document.body?.innerText?.slice(0, 500) || '').catch(() => '')
          : '';
      const isChallenge =
        pageTitle.includes('Just a moment...') ||
        pageTitle.includes('Attention Required!') ||
        bodySnippet.includes('Checking your browser') ||
        bodySnippet.includes('Cloudflare') ||
        bodySnippet.includes('Verify you are human');

      if (isChallenge) {
        console.warn(
          `[BrowserService] Cloudflare / Bot challenge detected on ${url}. Waiting up to 5s for auto-redirect/resolution...`,
        );
        await page.waitForTimeout(5000);
      }
    } catch {
      // ignore
    }

    // Short stabilization wait for web fonts and layout shifts
    await page.waitForTimeout(600);

    // A client-side redirect (meta refresh, location) to a refused address leaves the page on that address's error page
    // (Chromium keeps the refused URL, or shows chrome-error://)
    if (typeof page.url === 'function') {
      const current = page.url();
      const refusedHosts = guard
        .blocked()
        .filter((b) => b.reason === 'blocked_address')
        .map((b) => b.host);
      let currentHost = '';
      try {
        currentHost = new URL(current).hostname.replace(/^\[|\]$/g, '').toLowerCase();
      } catch {
        // not a URL
      }
      if (
        refusedHosts.length > 0 &&
        (current.startsWith('chrome-error://') || refusedHosts.includes(currentHost))
      )
        throw new BlockedAddressError();
    }
  }

  /**
   * Scrolls through the page in viewport-sized steps to trigger lazy-loaded
   * images and scroll-reveal content, then returns to the top.
   * Returns the resulting document height in CSS pixels.
   */
  async autoScroll(page: Page, maxHeight: number): Promise<number> {
    const height = await page
      .evaluate(async (limit: number) => {
        const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        const step = Math.max(window.innerHeight, 400);
        let y = 0;
        while (y < Math.min(document.documentElement.scrollHeight, limit)) {
          y += step;
          window.scrollTo(0, y);
          await sleep(120);
        }
        window.scrollTo(0, 0);
        await sleep(200);
        return Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
      }, maxHeight)
      .catch(() => 0);
    return typeof height === 'number' && Number.isFinite(height) ? height : 0;
  }

  /**
   * Captures a full-page screenshot, as wide as the viewport and capped at maxHeight CSS pixels. Always
   * clipped (Playwright trims the clip to the page): a page that overflows sideways, for example before its
   * carousels start, would otherwise be captured at its scroll width and shrink to a strip (REV-313).
   */
  async captureFullPageScreenshot(page: Page, maxHeight: number): Promise<Buffer> {
    await this.autoScroll(page, maxHeight);
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
    if (typeof page.addStyleTag === 'function') {
      await page.addStyleTag({ content: REVEAL_ANIMATIONS_CSS }).catch(() => {});
      await page.waitForTimeout(150);
    }

    const viewport = typeof page.viewportSize === 'function' ? page.viewportSize() : null;

    const buffer = await page.screenshot({
      type: 'png',
      fullPage: true,
      ...(viewport ? { clip: { x: 0, y: 0, width: viewport.width, height: maxHeight } } : {}),
    });
    return Buffer.from(buffer);
  }

  /**
   * Extracts the original site's own copy, structure and business data (REV-23).
   * Never throws: a failed extraction just means less grounding material.
   */
  async extractSiteContent(page: Page): Promise<RawSiteContent | undefined> {
    try {
      const content = await page.evaluate(extractSiteContentInPage);
      return content && typeof content === 'object' && Array.isArray(content.paragraphs)
        ? content
        : undefined;
    } catch (err) {
      console.warn('[BrowserService] Site content extraction failed:', err);
      return undefined;
    }
  }

  /**
   * Collects the DOM facts the site complexity class is derived from (REV-38).
   * Never throws: a failed collection just leaves the complexity unknown.
   */
  async extractComplexitySignals(page: Page): Promise<RawComplexitySignals | undefined> {
    try {
      const signals = await page.evaluate(collectComplexitySignalsInPage);
      return signals && typeof signals === 'object' && Array.isArray(signals.links)
        ? signals
        : undefined;
    } catch (err) {
      console.warn('[BrowserService] Site complexity signal collection failed:', err);
      return undefined;
    }
  }

  /**
   * Collects the dated-site check's facts from the page (REV-114, REV-141): content width and body font. Never
   * throws: a failed collection returns its reason, and the check goes on with the HTML signs alone.
   */
  async extractEraFacts(page: Page): Promise<{ raw?: RawEraFacts; error?: string }> {
    try {
      // Measured from the top of the page, as a visitor first sees it
      await page.evaluate(() => window.scrollTo(0, 0));
      const raw = await page.evaluate(collectEraFactsInPage);
      return raw && typeof raw === 'object' ? { raw } : { error: 'The page returned no era facts' };
    } catch (err) {
      console.warn('[BrowserService] Era facts collection failed:', err);
      return {
        error:
          `Era facts collection failed: ${err instanceof Error ? err.message : String(err)}`.slice(
            0,
            300,
          ),
      };
    }
  }

  /**
   * Extracts raw brand colors, fonts, logo candidates, and contacts directly from page DOM
   */
  async extractRawBrandData(page: Page): Promise<RawBrandExtractionData> {
    return page.evaluate(() => {
      const colors: string[] = [];
      const colorElements = document.querySelectorAll(
        'button, header, nav, a, h1, h2, h3, [class*="btn"], [class*="hero"], footer, body, input',
      );
      for (let i = 0; i < Math.min(colorElements.length, 200); i++) {
        const el = colorElements[i];
        if (!el) continue;
        try {
          const style = window.getComputedStyle(el);
          if (
            style.backgroundColor &&
            style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            style.backgroundColor !== 'transparent'
          ) {
            colors.push(style.backgroundColor);
          }
          if (style.color) {
            colors.push(style.color);
          }
          if (style.borderColor && style.borderColor !== 'rgba(0, 0, 0, 0)') {
            colors.push(style.borderColor);
          }
        } catch {
          // ignore styling access errors
        }
      }

      // Font families
      const fontFamilies: string[] = [];
      try {
        const bodyFont = window.getComputedStyle(document.body).fontFamily;
        if (bodyFont) fontFamilies.push(bodyFont);
        const heading = document.querySelector('h1, h2');
        if (heading) {
          const hFont = window.getComputedStyle(heading).fontFamily;
          if (hFont) fontFamilies.push(hFont);
        }
      } catch {
        // ignore
      }

      // Favicon
      let faviconUrl: string | undefined = undefined;
      const iconLink = document.querySelector(
        'link[rel*="icon"], link[rel*="apple-touch-icon"]',
      ) as HTMLLinkElement | null;
      if (iconLink && iconLink.href) {
        faviconUrl = iconLink.href;
      }

      // Logo candidate
      let logoUrl: string | undefined = undefined;
      // Selectors are tried in priority order (a comma list would return the first match in
      // document order, e.g. a partner badge that precedes the real logo)
      const logoSelectors = [
        'header img[class*="logo" i], header img[id*="logo" i], header img[alt*="logo" i], header img[src*="logo" i]',
        '[class*="logo" i] img, [id*="logo" i] img, img[src*="logo" i]',
        'nav img[class*="logo" i], nav img[id*="logo" i]',
        'a[href="/"] img, a[href="' +
          location.origin +
          '/"] img, a[href="' +
          location.origin +
          '"] img',
        'header img, nav img',
      ];
      let logoImg: HTMLImageElement | null = null;
      for (const selector of logoSelectors) {
        logoImg = document.querySelector(selector) as HTMLImageElement | null;
        if (logoImg) break;
      }
      if (logoImg && logoImg.src && !logoImg.src.startsWith('data:image/svg')) {
        logoUrl = logoImg.src;
      }

      // Contact phone: the tel: link, plus candidate texts that Node's rules read (REV-313).
      // Line breaks are kept, because one ends a number.
      const telLink = document.querySelector('a[href^="tel:"]') as HTMLAnchorElement | null;
      const phone = telLink?.getAttribute('href')?.replace(/^tel:/i, '').trim() || undefined;
      const textsOf = (selector: string): string[] =>
        Array.from(document.querySelectorAll(selector))
          .slice(0, 50)
          .map((el) => (el.textContent || '').slice(0, 5000));
      const phoneTexts = {
        marked: textsOf('[itemprop="telephone"], [class*="phone" i]'),
        general: [...textsOf('[class*="contact" i]'), ...textsOf('footer'), ...textsOf('header')],
      };

      // Contact email
      let email: string | undefined = undefined;
      const mailLink = document.querySelector('a[href^="mailto:"]') as HTMLAnchorElement | null;
      if (mailLink) {
        email = mailLink
          .getAttribute('href')
          ?.replace(/^mailto:/i, '')
          .split('?')[0]
          ?.trim();
      }
      if (!email) {
        const textBlocks = Array.from(
          document.querySelectorAll(
            'header, footer, [class*="contact"], [class*="footer"], address, body',
          ),
        )
          .map((el) => el.textContent || '')
          .join(' ');
        const emailMatch = textBlocks.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
        if (emailMatch && emailMatch[0]) {
          email = emailMatch[0].trim();
        }
      }

      // Physical address
      let address: string | undefined = undefined;
      const addressEl = document.querySelector('[itemprop="address"], address, [class*="address"]');
      if (addressEl && addressEl.textContent) {
        address = addressEl.textContent.trim().replace(/\s+/g, ' ');
      }

      // Working hours candidates; Node's rules pick the one that is opening hours (REV-313)
      const workingHoursTexts = Array.from(
        document.querySelectorAll(
          '[itemprop="openingHours"], [class*="hours"], [class*="schedule"]',
        ),
      )
        .slice(0, 20)
        .map((el) => (el.textContent || '').trim().replace(/\s+/g, ' '));

      // Social Links
      const socialLinks: Array<{ platform: string; url: string }> = [];
      const links = document.querySelectorAll('a[href]');
      const platforms = [
        { name: 'telegram', regex: /t\.me|telegram/i },
        { name: 'whatsapp', regex: /wa\.me|whatsapp/i },
        { name: 'vk', regex: /vk\.com/i },
        { name: 'instagram', regex: /instagram\.com/i },
        { name: 'facebook', regex: /facebook\.com/i },
        { name: 'linkedin', regex: /linkedin\.com/i },
        { name: 'youtube', regex: /youtube\.com/i },
      ];
      for (let i = 0; i < links.length; i++) {
        const href = links[i]?.getAttribute('href') || '';
        for (const p of platforms) {
          if (p.regex.test(href) && !socialLinks.some((s) => s.platform === p.name)) {
            socialLinks.push({ platform: p.name, url: href });
          }
        }
      }

      // Services
      const services: string[] = [];
      const serviceHeadings = document.querySelectorAll(
        '[class*="service"] h2, [class*="service"] h3, [class*="service"] h4, [class*="service"] li',
      );
      for (let i = 0; i < Math.min(serviceHeadings.length, 8); i++) {
        const txt = serviceHeadings[i]?.textContent?.trim();
        if (txt && txt.length > 2 && txt.length < 80) {
          services.push(txt);
        }
      }

      return {
        colors,
        fontFamilies,
        faviconUrl,
        logoUrl,
        phone,
        phoneTexts,
        email,
        address,
        workingHoursTexts,
        socialLinks,
        services,
      };
    });
  }

  /**
   * Captures Desktop (1440px) and Mobile (375px) screenshots: above-the-fold and full-page
   */
  async captureScreenshots(url: string): Promise<ScreenshotResult> {
    const full = await this.captureFullAudit(url);
    return {
      desktopBuffer: full.desktopBuffer,
      mobileBuffer: full.mobileBuffer,
      desktopFullBuffer: full.desktopFullBuffer,
      mobileFullBuffer: full.mobileFullBuffer,
    };
  }

  /**
   * Executes complete crawler pass: Desktop & Mobile screenshots, Axe-core WCAG audit, Core Web Vitals, and Brand DNA
   */
  async captureFullAudit(url: string): Promise<FullAuditCrawlingResult> {
    const lease = await this.acquire();
    try {
      return await this.runFullAudit(lease.browser, url);
    } finally {
      await lease.release();
    }
  }

  private async runFullAudit(browser: Browser, url: string): Promise<FullAuditCrawlingResult> {
    let desktopBuffer: Buffer;
    let mobileBuffer: Buffer;
    let desktopFullBuffer: Buffer;
    let mobileFullBuffer: Buffer;
    let a11yResult: AxeAuditResult;
    let vitalsResult: VitalsAuditResult;
    let rawBrandData: RawBrandExtractionData;
    let desktopConsent: CookieConsentOutcome;
    let mobileConsent: CookieConsentOutcome;
    let complexitySignals: RawComplexitySignals | undefined;
    let eraFacts: { raw?: RawEraFacts; error?: string };
    let homeHtml: string | undefined;

    // 1. Desktop Screenshot (1440x900)
    const desktopOptions: BrowserContextOptions = {
      viewport: { width: 1440, height: 900 },
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      deviceScaleFactor: 1,
    };

    const desktop = await this.createContext(browser, desktopOptions);
    try {
      const page = await desktop.context.newPage();
      await this.navigateWithFallback(page, url, 25000, desktop.guard);
      // Dismiss the cookie banner so screenshots, brand colours and content come from the site itself
      desktopConsent = await cookieConsentService.dismiss(page);
      desktopBuffer = await page.screenshot({
        type: 'png',
        fullPage: false,
      });
      // Full-page desktop screenshot (auto-scroll also loads lazy content for extraction below)
      desktopFullBuffer = await this.captureFullPageScreenshot(page, FULL_PAGE_MAX_HEIGHT.desktop);

      // Extract brand data and the site's own content on Desktop where the full layout is present
      rawBrandData = await this.extractRawBrandData(page);
      const content = await this.extractSiteContent(page);
      if (content) rawBrandData.content = content;
      complexitySignals = await this.extractComplexitySignals(page);
      eraFacts = await this.extractEraFacts(page);
      try {
        homeHtml = (await page.content()).slice(0, MAX_HTML_BYTES);
      } catch (htmlErr) {
        console.warn(
          '[BrowserService] Could not read the page HTML for the dated-site check:',
          htmlErr,
        );
      }
    } finally {
      await this.closeContext(desktop);
    }

    // 2. Mobile Screenshot (375x812), A11y WCAG scan, and Core Web Vitals
    const mobile = await this.createContext(browser, MOBILE_CONTEXT);
    try {
      const page = await mobile.context.newPage();
      await this.navigateWithFallback(page, url, 25000, mobile.guard);

      // Deterministic Core Web Vitals & Web Standards. Collected before the cookie banner is dismissed,
      // so the dismissal clicks and the layout changes they cause never count towards CLS.
      vitalsResult = await vitalsService.collectVitals(page, url);

      mobileConsent = await cookieConsentService.dismiss(page);

      // Screenshot first screen
      mobileBuffer = await page.screenshot({
        type: 'png',
        fullPage: false,
      });

      // Deterministic WCAG 2.1 AA Axe-core audit. Runs after dismissal, so it covers the site's own
      // markup; the (usually third-party) consent widget is intentionally not part of the scan.
      a11yResult = await axeService.scanPage(page);

      // Full-page mobile screenshot last, so scrolling does not skew vitals collection
      mobileFullBuffer = await this.captureFullPageScreenshot(page, FULL_PAGE_MAX_HEIGHT.mobile);
    } finally {
      await this.closeContext(mobile);
    }

    return {
      desktopBuffer,
      mobileBuffer,
      desktopFullBuffer,
      mobileFullBuffer,
      a11yResult,
      vitalsResult,
      rawBrandData,
      cookieConsent: { desktop: desktopConsent, mobile: mobileConsent },
      complexitySignals,
      eraFacts,
      homeHtml,
    };
  }

  /**
   * A published page's LCP and layout shifts (REV-119), loaded on the audit's phone and read by the audit's own reader
   */
  async measurePageVitals(url: string): Promise<RawVitals> {
    const lease = await this.acquire();
    try {
      // The published page is on our own storage origin, which is let through unchecked (REV-260)
      const guarded = await this.createContext(lease.browser, MOBILE_CONTEXT, {
        allowOrigins: storageOrigins(),
      });
      try {
        const page = await guarded.context.newPage();
        await this.navigateWithFallback(page, url, 25000, guarded.guard);
        return await VitalsService.readVitalsInPage(page);
      } finally {
        await this.closeContext(guarded);
      }
    } finally {
      await lease.release();
    }
  }

  /**
   * Renders static HTML and captures a screenshot (defaults to mobile 375x812 Retina, the viewport only)
   */
  async captureHtmlScreenshot(
    html: string,
    options: {
      width?: number;
      height?: number;
      deviceScaleFactor?: number;
      fullPage?: boolean;
    } = {},
  ): Promise<Buffer> {
    const width = options.width ?? 375;
    const height = options.height ?? 812;
    const deviceScaleFactor = options.deviceScaleFactor ?? 2;

    const lease = await this.acquire();
    try {
      // Model-written HTML refers to stored assets: our storage origin is let through, everything else is checked (REV-260)
      const guarded = await this.createContext(
        lease.browser,
        { viewport: { width, height }, deviceScaleFactor, isMobile: width < 768 },
        { allowOrigins: storageOrigins() },
      );

      try {
        const page = await guarded.context.newPage();
        await page.setContent(html, { waitUntil: 'load', timeout: 15000 });
        await page.waitForTimeout(300);
        const buffer = await page.screenshot({ fullPage: options.fullPage ?? false });
        return Buffer.from(buffer);
      } finally {
        await this.closeContext(guarded);
      }
    } finally {
      await lease.release();
    }
  }

  /**
   * Graceful cleanup at shutdown: closes the current browser and every retired one still open
   */
  async close(): Promise<void> {
    const browsers = [...(this.browser ? [this.browser] : []), ...this.retired];
    this.browser = null;
    this.jobCount = 0;
    this.retired.clear();
    this.leases.clear();
    if (browsers.length > 0) console.log('[BrowserService] Closing Chromium browser...');
    await Promise.all(browsers.map((browser) => this.closeQuietly(browser)));
  }
}

export const browserService = new BrowserService();
