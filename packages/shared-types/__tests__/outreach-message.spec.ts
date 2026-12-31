import { describe, expect, it } from 'vitest';
import { draftToHtml, formatFromHeader, renderOutreachMessage } from '../src/index.js';

const sender = { name: 'Studio A', address: 'a@studio-a.test' };
const base = {
  sender,
  to: 'director@listonosz.site',
  subject: 'Audit and a new website',
  html: '<p>Hello!</p>',
  text: 'Hello!',
  trackingToken: 'token-abc-123',
  publicApiUrl: 'http://localhost:4000/api/v1',
};

describe('formatFromHeader (REV-221)', () => {
  it('formats a From header with quotes and non-ASCII', () => {
    expect(formatFromHeader({ name: 'Studio "Kraków", Ltd', address: 'a@b.test' })).toBe(
      '"Studio \\"Kraków\\", Ltd" <a@b.test>',
    );
  });

  it('quotes a plain name too', () => {
    expect(formatFromHeader(sender)).toBe('"Studio A" <a@studio-a.test>');
  });
});

describe('renderOutreachMessage (REV-221)', () => {
  it('carries from, to and subject', () => {
    const m = renderOutreachMessage(base);
    expect(m.from).toBe('"Studio A" <a@studio-a.test>');
    expect(m.to).toBe(base.to);
    expect(m.subject).toBe(base.subject);
  });

  it('adds the unsubscribe footer link and the open pixel to the html', () => {
    const m = renderOutreachMessage(base);
    expect(m.html).toContain('http://localhost:4000/api/v1/track/unsubscribe/token-abc-123');
    expect(m.html).toContain('Unsubscribe in one click');
    expect(m.html).toContain('http://localhost:4000/api/v1/track/open/token-abc-123.gif');
    expect(m.html).toContain('width="1" height="1"');
  });

  it('leaves out the pixel but keeps the footer when trackOpens is false', () => {
    const m = renderOutreachMessage({ ...base, trackOpens: false });
    expect(m.html).not.toContain('/track/open/');
    expect(m.html).toContain('Unsubscribe in one click');
  });

  it('puts the footer before </body> when there is one', () => {
    const m = renderOutreachMessage({ ...base, html: '<html><body><p>Hi</p></body></html>' });
    expect(m.html.indexOf('Unsubscribe in one click')).toBeLessThan(m.html.indexOf('</body>'));
    expect(m.html.endsWith('</body></html>')).toBe(true);
  });

  it('ends the text with the unsubscribe line', () => {
    const m = renderOutreachMessage(base);
    expect(m.text.startsWith('Hello!')).toBe(true);
    expect(
      m.text.endsWith(
        'Unsubscribe in one click: http://localhost:4000/api/v1/track/unsubscribe/token-abc-123',
      ),
    ).toBe(true);
  });

  it('has the compliance headers and nothing else', () => {
    const m = renderOutreachMessage({ ...base, unsubscribeEmail: 'unsubscribe@studio-a.test' });
    expect(m.headers).toEqual({
      'List-Unsubscribe':
        '<mailto:unsubscribe@studio-a.test?subject=unsubscribe>, <http://localhost:4000/api/v1/track/unsubscribe/token-abc-123>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('defaults the unsubscribe mailbox to the sender domain, never a platform address', () => {
    const m = renderOutreachMessage(base);
    expect(m.headers['List-Unsubscribe']).toContain(
      'mailto:unsubscribe@studio-a.test?subject=unsubscribe',
    );
  });

  it('does not duplicate a footer or pixel already present', () => {
    const url = 'http://localhost:4000/api/v1/track/unsubscribe/token-xyz';
    const html = `<p>Hi</p><a href="${url}">Unsubscribe</a><img src="http://localhost:4000/api/v1/track/open/token-xyz.gif" width="1" height="1" alt="" />`;
    const text = `Hi. Unsubscribe: ${url}`;
    const m = renderOutreachMessage({ ...base, trackingToken: 'token-xyz', html, text });
    expect(m.html).toBe(html);
    expect(m.text).toBe(text);
  });

  it('tolerates a trailing slash on the public URL', () => {
    const m = renderOutreachMessage({ ...base, publicApiUrl: 'http://localhost:4000/api/v1/' });
    expect(m.html).toContain('http://localhost:4000/api/v1/track/open/token-abc-123.gif');
  });

  it('renders an empty text as only the footer', () => {
    const m = renderOutreachMessage({ ...base, text: undefined });
    expect(m.text.startsWith('---')).toBe(true);
  });

  it('without privacyUrl the footer has no privacy line (REV-176)', () => {
    const m = renderOutreachMessage(base);
    expect(m.html).not.toContain('privacy');
    expect(m.text).not.toContain('rivacy');
  });

  it('with privacyUrl both the html and the text footer name Revamp and link the notice, and the studio stays the sender (REV-176)', () => {
    const m = renderOutreachMessage({ ...base, privacyUrl: 'https://app.example.test/privacy' });
    expect(m.html).toContain('This message was prepared with Revamp.');
    expect(m.html).toContain('<a href="https://app.example.test/privacy"');
    expect(m.html).toContain('Revamp privacy notice</a>');
    expect(m.text).toContain(
      'This message was prepared with Revamp. Privacy notice: https://app.example.test/privacy',
    );
    // The unsubscribe line stays the last line of the text, and the sender is the studio
    expect(m.text.endsWith('/track/unsubscribe/token-abc-123')).toBe(true);
    expect(m.from).toBe('"Studio A" <a@studio-a.test>');
    // The footer is added once
    expect(m.html.split('Revamp privacy notice').length).toBe(2);
  });

  it('escapes the privacy URL in the html attribute (REV-176)', () => {
    const m = renderOutreachMessage({ ...base, privacyUrl: 'https://x.test/p?a=1&b="2"' });
    expect(m.html).toContain('href="https://x.test/p?a=1&amp;b=&quot;2&quot;"');
  });
});

describe('tracked prototype link (REV-314)', () => {
  const previewUrl = 'http://localhost:9000/revamp-demos/v/dr-smile/index.html';
  const click = 'http://localhost:4000/api/v1/track/click/token-abc-123';
  const link = `<a href="${click}">${click}</a>`;
  const render = (body: string, over = {}) =>
    renderOutreachMessage({ ...base, html: draftToHtml(body), text: body, previewUrl, ...over });

  it('replaces the link in the html and the text, and makes it pressable', () => {
    const m = render(`See it:\n👉 ${previewUrl}`);
    expect(m.html).toContain(`<p>See it:<br>👉 ${link}</p>`);
    expect(m.text.startsWith(`See it:\n👉 ${click}`)).toBe(true);
    expect(m.html + m.text).not.toContain(previewUrl);
  });

  it('keeps quotes, brackets and punctuation around the link', () => {
    const m = render(`"${previewUrl}" (${previewUrl}). ${previewUrl}?`);
    expect(m.html).toContain(`<p>&quot;${link}&quot; (${link}). ${link}?</p>`);
    expect(m.text.startsWith(`"${click}" (${click}). ${click}?`)).toBe(true);
  });

  it('tracks the address with a query or a fragment and leaves none of it behind', () => {
    const m = render(`${previewUrl}?v=12&b=1#top.`);
    expect(m.html).toContain(`<p>${link}.</p>`);
    expect(m.text.startsWith(`${click}.`)).toBe(true);
  });

  it('tracks every occurrence, the preheader included', () => {
    const html = draftToHtml(`${previewUrl} and ${previewUrl}`, `Look: ${previewUrl}`);
    const m = renderOutreachMessage({ ...base, html, previewUrl });
    expect(m.html.split(`href="${click}"`)).toHaveLength(4);
    expect(m.html).not.toContain(previewUrl);
  });

  it('changes only the href of an existing link and never nests links', () => {
    const named = renderOutreachMessage({
      ...base,
      previewUrl,
      html: `<a href="${previewUrl}">See the preview</a>`,
    });
    expect(named.html).toContain(`<a href="${click}">See the preview</a>`);
    const bare = renderOutreachMessage({
      ...base,
      previewUrl,
      html: `<a href="${previewUrl}">${previewUrl}</a>`,
    });
    expect(bare.html.startsWith(`${link}\n`)).toBe(true);
  });

  it.each([`${previewUrl}.bak`, `${previewUrl}/more`, `${previewUrl}x`, 'https://dr-smile.lt'])(
    'leaves another address alone: %s',
    (other) => {
      const m = render(other);
      expect(m.html).toContain(`<p>${other}</p>`);
      expect(m.html + m.text).not.toContain('/track/click/');
    },
  );

  it('adds no link when the draft has none', () => {
    const m = render('Hello!');
    expect(m.html + m.text).not.toContain('/track/click/');
  });

  it('keeps the direct link without previewUrl', () => {
    const m = render(previewUrl, { previewUrl: undefined });
    expect(m.html).toContain(`<p>${previewUrl}</p>`);
    expect(m.html + m.text).not.toContain('/track/click/');
  });
});
