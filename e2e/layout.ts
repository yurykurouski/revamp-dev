import fs from 'node:fs';
import type { CDPSession, Page } from '@playwright/test';

// REV-214: the measurements of the mobile layout guard (e2e/mobile-layout.e2e.ts). Each helper returns one short
// message per problem (what, where, how big); an empty list means the page state is fine.

/** The boxes that scroll sideways by design: scrollable tabs, the leads table and the Kanban board */
const SIDEWAYS_SCROLLERS = '.MuiTabs-scrollableX, .MuiDataGrid-root, [data-testid="kanban-board"]';

/** Smallest touch target in px (WCAG 2.5.5 and the platform guidelines) */
export const MIN_TOUCH_TARGET = 44;

/** Measures the horizontal scroll of the document itself: the page must never scroll sideways */
export async function documentOverflow(page: Page): Promise<string[]> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  return overflow > 0 ? [`the page scrolls sideways by ${overflow}px`] : [];
}

/**
 * The outermost visible elements whose right edge passes the viewport, unless an ancestor scrolls horizontally
 * (the Kanban board, the leads table, scrollable tabs). Otherwise the nearest ancestor that clips sideways
 * (`overflow-x` not visible) is the limit: content cut off by it is the bug this guard exists for.
 */
export async function clippedElements(page: Page): Promise<string[]> {
  return page.evaluate((sel) => {
    const vw = document.documentElement.clientWidth;
    const describe = (el: Element) => {
      const h = el as HTMLElement;
      const text = (h.getAttribute('aria-label') || h.innerText || '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 40);
      const mui =
        typeof h.className === 'string'
          ? h.className
              .split(' ')
              .filter((c) => c.startsWith('Mui'))
              .slice(0, 2)
              .join('.')
          : '';
      return `<${h.tagName.toLowerCase()}${mui ? '.' + mui : ''}> "${text}"`;
    };
    const visible = (el: Element, r: DOMRect): boolean => {
      if (r.width === 0 || r.height === 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    // The right edge an element is cut at: the nearest ancestor that clips sideways (overflow-x not visible), or
    // the viewport. A box that scrolls sideways on purpose (Kanban, table, scrollable tabs) is by design and
    // excuses its content; the page's own scrolling `main` has overflow-x auto too but excuses nothing.
    const SIDEWAYS_SCROLLERS = sel;
    const limitOf = (el: Element): { right: number; by: string } | null => {
      // Anything inside a box that scrolls sideways on purpose is excused. They are listed, because a box that
      // scrolls vertically has `overflow-x: auto` too (the computed value) and must excuse nothing.
      if (el.closest(SIDEWAYS_SCROLLERS)) return null;
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        if (getComputedStyle(node).overflowX === 'visible') continue;
        return { right: Math.min(node.getBoundingClientRect().right, vw), by: describe(node) };
      }
      return { right: vw, by: 'the viewport' };
    };
    const found: string[] = [];
    const overflowing = (el: Element | null): boolean => {
      if (!el || el === document.body) return false;
      // Icon paths and ripples are not content
      if (el.closest('svg') || el.closest('.MuiTouchRipple-root')) return false;
      const r = el.getBoundingClientRect();
      if (!visible(el, r)) return false;
      const limit = limitOf(el);
      return limit !== null && r.right > limit.right + 1;
    };
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      if (!overflowing(el)) continue;
      // Only the outermost offender of a chain
      if (overflowing(el.parentElement)) continue;
      const limit = limitOf(el)!;
      const r = el.getBoundingClientRect();
      found.push(
        `${describe(el)} ends at ${Math.round(r.right)}px, past ${limit.by} (${Math.round(limit.right)}px)`,
      );
    }
    // Text squeezed into a box narrower than its words: the box clips or scrolls it (an alert's message column
    // left a few pixels wide by its buttons), and no child element ends past it, so it is found by the sizes
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      if (el.closest(sel) || el.closest('svg') || el.closest('.MuiTouchRipple-root')) continue;
      const r = el.getBoundingClientRect();
      if (!visible(el, r) || el.matches('input, textarea')) continue;
      const style = getComputedStyle(el);
      if (style.overflowX === 'visible') continue;
      // Not text squeezed by accident: an ellipsis is a chosen truncation, a 1px box is visually hidden (the page
      // title) and a switch draws its thumb outside its track
      if (style.textOverflow === 'ellipsis' || el.clientWidth <= 1) continue;
      if (el.classList.contains('MuiSwitch-root')) continue;
      if (el.scrollWidth > el.clientWidth + 1) {
        found.push(
          `${describe(el)} holds content ${el.scrollWidth}px wide in a ${el.clientWidth}px box that clips or scrolls it`,
        );
      }
    }
    return found.slice(0, 12);
  }, SIDEWAYS_SCROLLERS);
}

/**
 * Visible, enabled controls smaller than `min` x `min`: buttons, tabs, links that are not part of a sentence,
 * inputs and selects (measured on their box), and checkbox, radio and switch hit areas.
 */
export async function smallControls(page: Page, min = MIN_TOUCH_TARGET): Promise<string[]> {
  return page.evaluate((limit) => {
    const describe = (el: Element) => {
      const h = el as HTMLElement;
      const text = (
        h.getAttribute('aria-label') ||
        h.innerText ||
        h.getAttribute('placeholder') ||
        ''
      )
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 40);
      return `<${h.tagName.toLowerCase()}${h.getAttribute('role') ? ' role=' + h.getAttribute('role') : ''}> "${text}"`;
    };
    const inSentence = (a: Element): boolean => {
      if (getComputedStyle(a).display !== 'inline') return false;
      const parent = a.parentElement;
      if (!parent) return false;
      const around = (parent.textContent ?? '').replace(a.textContent ?? '', '').trim();
      return around.length > 0;
    };
    const targetOf = (el: Element): Element | null => {
      if (el instanceof HTMLTextAreaElement) return el.closest('.MuiInputBase-root') ?? el;
      if (el instanceof HTMLInputElement) {
        if (el.type === 'hidden') return null;
        if (el.type === 'checkbox' || el.type === 'radio') {
          // Inside a label the whole label is the hit area (a switch is only 20px tall on its own)
          return el.closest('label') ?? el.parentElement;
        }
        return el.closest('.MuiInputBase-root') ?? el;
      }
      if (el.getAttribute('role') === 'combobox') return el.closest('.MuiInputBase-root') ?? el;
      return el;
    };
    const seen = new Set<Element>();
    const found: string[] = [];
    const selector =
      'button, a[href], [role="button"], [role="tab"], [role="checkbox"], [role="switch"], [role="menuitem"], input, textarea, [role="combobox"]';
    for (const raw of Array.from(document.querySelectorAll(selector))) {
      if (raw.closest('[aria-hidden="true"]')) continue;
      if ((raw as HTMLButtonElement).disabled || raw.getAttribute('aria-disabled') === 'true')
        continue;
      if (raw instanceof HTMLAnchorElement && inSentence(raw)) continue;
      const el = targetOf(raw);
      if (!el || seen.has(el)) continue;
      seen.add(el);
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || style.visibility === 'hidden') continue;
      if (r.width < limit - 0.5 || r.height < limit - 0.5) {
        found.push(`${describe(el)} is ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
    }
    return found.slice(0, 25);
  }, min);
}

const sessions = new WeakMap<Page, CDPSession>();

/**
 * Saves a screenshot of the whole page. Playwright's `fullPage` screenshot (and a protocol capture beyond the
 * viewport) drops the touch emulation of a phone afterwards, so every later state would be measured with a mouse
 * (`pointer: fine`); this captures through the protocol, switches touch emulation back on when `touch`, and keeps
 * the session open (detaching it would reset the emulation again). Without a phone it is a plain full-page shot.
 */
export async function savePageScreenshot(page: Page, file: string, touch: boolean): Promise<void> {
  if (!touch) {
    await page.screenshot({ path: file, fullPage: true });
    return;
  }
  const size = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
  }));
  let session = sessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    sessions.set(page, session);
  }
  const shot = await session.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 1 },
  });
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
}
