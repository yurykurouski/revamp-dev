import { describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { MVP_THEME_VARS } from '@revamp/shared-types';
import { checkMvpStandards } from '../mvp-standards.js';
import { finishMvpPage, MvpFinishContext } from '../mvp-page-finish.js';
import { withHtmlDocument } from '../html-document.js';
import { VALID } from './fixtures/page-gen/page.js';

const ctx = (over: Partial<MvpFinishContext> = {}): MvpFinishContext => ({
  businessName: 'Falco-Dent',
  language: 'pl',
  services: ['Implanty', 'Ortodoncja'],
  contacts: { phone: '+48 600 100 200', address: 'ul. Długa 5, Kraków', hours: 'Pn–Pt 9–18' },
  seo: { description: 'Gabinet stomatologiczny w Krakowie', image: 'https://falco-dent.pl/a.jpg' },
  logoUrl: 'https://falco-dent.pl/logo.png',
  theme: {
    primary: '#0a5c8a',
    accent: '#f2a900',
    bg: '#ffffff',
    surface: '#f5f7fa',
    text: '#111111',
    fontHeading: '"DM Serif Display", serif',
    fontBody: 'Inter, sans-serif',
  },
  ...over,
});

const read = <T>(html: string, fn: (doc: Document) => T) => withHtmlDocument(html, fn);
const withSeoTags = VALID.replace(
  '<title>',
  '<meta name="Description" content="model text"><meta property="og:title" content="model"><link rel="icon" href="https://falco-dent.pl/logo.png"><title>',
);

describe('finishMvpPage (REV-136)', () => {
  it('fills contact placeholders in text and links', () => {
    const html = finishMvpPage(VALID, ctx());
    expect(html).not.toContain('{{');
    read(html, (doc) => {
      const phone = doc.querySelector('footer a');
      expect(phone?.getAttribute('href')).toBe('tel:+48600100200');
      expect(phone?.textContent).toBe('+48 600 100 200');
      expect(doc.querySelector('footer')?.textContent).toContain('ul. Długa 5, Kraków');
      expect(doc.querySelector('.hero a')?.getAttribute('href')).toBe('#booking');
    });
  });

  it('links an address placeholder to a map search and an email to mailto', () => {
    const page = VALID.replace(
      '<p>{{address}}</p>',
      '<p><a href="{{address}}">{{address}}</a> <a href="{{email}}">{{email}}</a></p>',
    );
    const html = finishMvpPage(
      page,
      ctx({ contacts: { address: 'ul. Długa 5, Kraków', email: 'kontakt@falco-dent.pl' } }),
    );
    read(html, (doc) => {
      const [map, mail] = Array.from(doc.querySelectorAll('footer p:last-child a'));
      expect(map?.getAttribute('href')).toBe(
        'https://www.google.com/maps/search/?api=1&query=ul.%20D%C5%82uga%205%2C%20Krak%C3%B3w',
      );
      expect(mail?.getAttribute('href')).toBe('mailto:kontakt@falco-dent.pl');
    });
  });

  it('shows no phone link and no telephone when no phone is known (REV-313)', () => {
    const html = finishMvpPage(VALID, ctx({ contacts: {} }));
    expect(html).not.toContain('{{');
    expect(html).not.toContain('tel:');
    expect(html).not.toContain('"telephone"');
  });

  it('escapes contact values', () => {
    const html = finishMvpPage(
      VALID,
      ctx({ contacts: { phone: '+48 600 100 200', address: '<b>Długa</b> 5' } }),
    );
    expect(html).not.toContain('<b>Długa</b>');
    expect(html).toContain('&lt;b&gt;Długa&lt;/b&gt; 5');
  });

  it("replaces the model's own search tags and icon with the verified ones", () => {
    const html = finishMvpPage(withSeoTags, ctx());
    expect(html).not.toContain('model text');
    expect(html).not.toContain('content="model"');
    read(html, (doc) => {
      expect(doc.querySelectorAll('meta[name="description"]')).toHaveLength(1);
      expect(doc.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(
        'Gabinet stomatologiczny w Krakowie',
      );
      expect(doc.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe(
        'https://falco-dent.pl/a.jpg',
      );
      expect(doc.querySelectorAll('link[rel="icon"]')).toHaveLength(1);
      expect(doc.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe(
        'https://falco-dent.pl/logo.png',
      );
    });
  });

  it('uses a monogram icon when there is no logo', () => {
    const html = finishMvpPage(VALID, ctx({ logoUrl: undefined }));
    read(html, (doc) =>
      expect(doc.querySelector('link[rel="icon"]')?.getAttribute('href')).toMatch(
        /^data:image\/svg\+xml/,
      ),
    );
  });

  it("applies the operator's controls over the model's theme and links a chosen font", () => {
    const html = finishMvpPage(
      VALID,
      ctx({ controls: { primary: '#0a0a0a', fontHeading: 'DM Serif Display' } }),
    );
    read(html, (doc) => {
      const controls = doc.querySelector('style#rv-controls')?.textContent ?? '';
      expect(controls).toContain('--rv-color-primary:#0a0a0a');
      expect(controls).toContain('--rv-font-heading:"DM Serif Display"');
      const fonts = Array.from(doc.querySelectorAll('link[rel="stylesheet"]')).map(
        (l) => l.getAttribute('href') ?? '',
      );
      expect(
        fonts.filter((href) => href.includes('family=DM+Serif+Display:wght@400;600;700')),
      ).toHaveLength(1);
      // After the model's own styles, so it wins
      const styles = Array.from(doc.querySelectorAll('head style')).map((s) => s.id);
      expect(styles.indexOf('rv-controls')).toBe(styles.length - 1);
    });
  });

  it('drops a control that is not a hex color or a plain font name, so nothing reaches the CSS (REV-139)', () => {
    const html = finishMvpPage(
      VALID,
      ctx({ controls: { primary: 'red;}body{display:none', fontBody: 'Comic"Sans' } }),
    );
    expect(html).not.toContain('rv-controls');
    expect(html).not.toContain('display:none');
    expect(html).not.toContain('Comic');
  });

  it("falls back to the pairing's generic family for a font control (REV-139)", () => {
    const html = finishMvpPage(
      VALID,
      ctx({ controls: { fontHeading: 'Lora', fontBody: 'Inter' } }),
    );
    const controls = read(html, (doc) => doc.querySelector('style#rv-controls')?.textContent ?? '');
    expect(controls).toContain('--rv-font-heading:"Lora",serif');
    expect(controls).toContain('--rv-font-body:"Inter",sans-serif');
  });

  it('adds no controls style when there are no controls', () => {
    expect(finishMvpPage(VALID, ctx())).not.toContain('rv-controls');
  });

  it('adds the booking form once, at the end of main, with the services as options', () => {
    const html = finishMvpPage(VALID, ctx());
    read(html, (doc) => {
      expect(doc.querySelectorAll('#booking')).toHaveLength(1);
      expect(doc.querySelector('main')?.lastElementChild?.id).toBe('booking');
      const options = Array.from(doc.querySelectorAll('#booking option')).map((o) => o.textContent);
      expect(options).toEqual(expect.arrayContaining(['Implanty', 'Ortodoncja']));
      expect(doc.querySelector('style#rv-booking')).not.toBeNull();
    });
  });

  it('puts the booking form before the footer when the page has no main', () => {
    const page = VALID.replace('<main>', '<div class="content">').replace('</main>', '</div>');
    read(finishMvpPage(page, ctx()), (doc) => {
      expect(doc.querySelector('footer')?.previousElementSibling?.id).toBe('booking');
    });
  });

  it('adds the tracker only when the API is configured', () => {
    expect(finishMvpPage(VALID, ctx())).not.toContain('revamp-tracker.js');
    const html = finishMvpPage(
      VALID,
      ctx({ publicApiUrl: 'https://api.revamp.test/api/v1', trackingToken: 'tok' }),
    );
    expect(html).toContain('https://api.revamp.test/api/v1/track/revamp-tracker.js');
    expect(html).toContain('data-token="tok"');
  });

  it('gives the booking button readable text on the primary color', () => {
    expect(finishMvpPage(VALID, ctx())).toContain('--rv-on-primary:#ffffff');
    expect(finishMvpPage(VALID, ctx({ controls: { primary: '#f2e600' } }))).toContain(
      '--rv-on-primary:#111111',
    );
  });

  it('adds the charset and viewport tags when the page has none, once (review, REV-137)', () => {
    const bare = VALID.replace('<meta charset="UTF-8">', '').replace(
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '',
    );
    read(finishMvpPage(bare, ctx()), (doc) => {
      expect(doc.querySelectorAll('meta[charset]')).toHaveLength(1);
      expect(doc.querySelectorAll('meta[name="viewport"]')).toHaveLength(1);
    });
    read(finishMvpPage(VALID, ctx()), (doc) =>
      expect(doc.querySelectorAll('meta[name="viewport"]')).toHaveLength(1),
    );
  });

  it('is deterministic and yields a page that passes the standards checks', () => {
    const html = finishMvpPage(VALID, ctx());
    expect(finishMvpPage(VALID, ctx())).toBe(html);
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    const { checks } = checkMvpStandards(html);
    expect(checks.singleH1).toBe(true);
    expect(checks.metaDescription).toBe(true);
    expect(checks.favicon).toBe(true);
    expect(checks.openGraph).toBe(true);
  });
});

describe('showing a flagged fact on request (REV-140)', () => {
  const page = VALID.replace(
    '</main>',
    '<section><p>Ponad  15 lat\ndoświadczenia</p></section></main>',
  );

  /** The finished page with its scripts running and a stubbed scroll; `maxTimeout` clamps the page's timers */
  async function load(maxTimeout?: number) {
    const window = new Window({
      url: 'https://demo.example/v/falco/',
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
        ...(maxTimeout !== undefined ? { timer: { maxTimeout } } : {}),
      },
    });
    const scroll = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scroll;
    window.document.write(finishMvpPage(page, ctx()));
    await window.happyDOM.waitUntilComplete();
    // Delivered at once, so the outline is read before its timer clears it
    const post = (data: unknown) =>
      window.dispatchEvent(new window.MessageEvent('message', { data }));
    return {
      window,
      scroll,
      post,
      shown: () => Array.from(window.document.querySelectorAll('[data-revamp-shown]')),
    };
  }

  it('outlines the smallest element holding the flagged text', async () => {
    const { scroll, post, shown, window } = await load();
    post({ type: 'REVAMP_SHOW_TEXT', text: '15 lat doświadczenia' });
    expect(shown().map((el) => el.tagName)).toEqual(['P']);
    // The page's own accent variable, with a fallback, so the outline is never an invalid declaration
    expect((shown()[0] as HTMLElement).style.outline).toContain(`var(${MVP_THEME_VARS.accent},`);
    expect(scroll).toHaveBeenCalledTimes(1);
    await window.happyDOM.close();
  });

  it('ignores text it cannot find, other messages and non-strings', async () => {
    const { scroll, post, shown, window } = await load();
    post({ type: 'REVAMP_SHOW_TEXT', text: 'a(b[c"' });
    post({ type: 'OTHER', text: 'Ponad' });
    post({ type: 'REVAMP_SHOW_TEXT', text: 42 });
    post({ type: 'REVAMP_SHOW_TEXT', text: 'P' });
    expect(shown()).toEqual([]);
    expect(scroll).not.toHaveBeenCalled();
    await window.happyDOM.close();
  });

  it('clears the outline after its timer', async () => {
    const { post, shown, window } = await load(1);
    post({ type: 'REVAMP_SHOW_TEXT', text: '15 lat' });
    expect(shown()).toHaveLength(1);
    await window.happyDOM.waitUntilComplete();
    expect(shown()).toEqual([]);
    await window.happyDOM.close();
  });
});
