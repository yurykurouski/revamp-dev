import { describe, expect, it } from 'vitest';
import {
  ownerConfirmationSubject,
  renderOwnerConfirmationEmail,
} from '../owner-confirmation-email.js';

describe('renderOwnerConfirmationEmail (REV-255)', () => {
  const input = {
    link: 'https://app.test/check/confirm#tok',
    withdrawLink: 'https://app.test/check/withdraw#wtok',
    privacyLink: 'https://app.test/privacy',
    domain: 'example.com',
    expiresAt: new Date('2026-12-01T10:00:00.000Z'),
  };

  it('has the exact subject', () => {
    expect(renderOwnerConfirmationEmail(input).subject).toBe(
      'Confirm your address for example.com',
    );
  });

  it('exposes the subject on its own, the one the render uses', () => {
    expect(ownerConfirmationSubject('example.com')).toBe('Confirm your address for example.com');
    expect(renderOwnerConfirmationEmail(input).subject).toBe(
      ownerConfirmationSubject(input.domain),
    );
  });

  it('names the platform, the domain, the link and the expiry in the text, and says nothing is shared yet', () => {
    const { text } = renderOwnerConfirmationEmail(input);
    expect(text).toContain('Revamp');
    expect(text).toContain('example.com');
    expect(text).toContain('https://app.test/check/confirm#tok');
    expect(text).toContain('2026-12-01 10:00 UTC');
    expect(text).toMatch(/nothing is shared with any studio/i);
    expect(text).toMatch(/ignore this email/i);
  });

  it('has the same link in the html, once', () => {
    const { html } = renderOwnerConfirmationEmail(input);
    expect(html.split('https://app.test/check/confirm#tok')).toHaveLength(3); // in href and in the visible text
    // the confirmation link, the withdrawal link (REV-258) and the privacy notice (REV-176)
    expect(html.match(/<a /g)).toHaveLength(3);
  });

  it('escapes the domain and the link in the html', () => {
    const { html } = renderOwnerConfirmationEmail({
      ...input,
      domain: '<script>alert(1)</script>',
      link: 'https://a.test/"x#t',
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('"x#t');
  });

  it('never says the message was delivered or sent to an inbox', () => {
    const { subject, text, html } = renderOwnerConfirmationEmail(input);
    for (const part of [subject, text, html])
      expect(part).not.toMatch(/delivered|sent to your inbox/i);
  });

  it('carries the withdrawal link /check/withdraw#<token> in text and html, escaped (REV-258)', () => {
    const { text, html } = renderOwnerConfirmationEmail(input);
    expect(text).toContain('https://app.test/check/withdraw#wtok');
    expect(html).toContain('href="https://app.test/check/withdraw#wtok"');
    const escaped = renderOwnerConfirmationEmail({ ...input, withdrawLink: 'https://a.test/"x#t' });
    expect(escaped.html).not.toContain('"x#t');
    expect(escaped.html.match(/<a /g)).toHaveLength(3);
  });

  it('says the withdrawal link keeps working and never says delivered (REV-258)', () => {
    const { text, html } = renderOwnerConfirmationEmail(input);
    for (const part of [text, html]) {
      expect(part).toMatch(/change your mind/i);
      expect(part).toMatch(/keeps working/i);
      expect(part).not.toMatch(/delivered|sent to your inbox/i);
    }
  });

  it('ends with the privacy notice link, with its exact URL, in text and html (REV-176)', () => {
    const { text, html } = renderOwnerConfirmationEmail(input);
    expect(text.endsWith('How Revamp handles your data: https://app.test/privacy')).toBe(true);
    expect(html).toContain(
      '<p>How Revamp handles your data: <a href="https://app.test/privacy">https://app.test/privacy</a></p>',
    );
    const escaped = renderOwnerConfirmationEmail({ ...input, privacyLink: 'https://a.test/"p' });
    expect(escaped.html).not.toContain('"p"');
    expect(escaped.html).toContain('&quot;');
  });
});
