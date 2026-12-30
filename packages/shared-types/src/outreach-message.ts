import type { IOutboxMessage, IStudioSender } from './index.js';

/**
 * Renders an outreach email exactly as it would be sent (REV-221): the From header, the RFC 2369 / 8058
 * unsubscribe headers, the one-click footer, the open pixel and the tracked prototype link (REV-314). Pure and free of Node APIs, so the
 * workers and the demo seed share one function. Nothing is delivered; the result is the outbox record.
 */

const escapeAttribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The prototype's address with any query or fragment; one that goes on with a longer path is another page */
const addressPattern = (url: string, inHtml: boolean): string => {
  const queryChar = inHtml ? `&amp;|[^\\s"'<>&]` : `[^\\s"'<>]`;
  return `${escapeRegExp(inHtml ? escapeAttribute(url) : url)}(?:[?#](?:${queryChar})*\\w|(?![\\w/%-]|\\.\\w))`;
};

/**
 * REV-314: sends every link to the prototype through click tracking. The visible address is the tracked one, so the
 * link never shows one address and opens another. Replacer functions keep a `$` in an address literal.
 */
const trackPreviewLinks = (
  html: string,
  text: string,
  previewUrl: string,
  clickUrl: string,
): { html: string; text: string } => {
  const href = escapeAttribute(clickUrl);
  const inText = new RegExp(addressPattern(previewUrl, false), 'gi');
  const inHtml = addressPattern(previewUrl, true);
  const address = new RegExp(inHtml, 'gi');
  // An existing link first, so a bare address is never wrapped inside one; then any other tag, left as it is
  const tokens = new RegExp(`<a\\b[^>]*>[\\s\\S]*?</a>|<[^>]+>|${inHtml}`, 'gi');
  return {
    html: html.replace(tokens, (match) => {
      if (/^<a\b/i.test(match)) return match.replace(address, () => href);
      if (match.startsWith('<')) return match;
      return `<a href="${href}">${href}</a>`;
    }),
    text: text.replace(inText, () => clickUrl),
  };
};

/** `"Name" <address>`: the name quoted, backslashes and inner quotes escaped, so commas and non-ASCII stay valid */
export function formatFromHeader(sender: IStudioSender): string {
  const name = sender.name.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${name}" <${sender.address}>`;
}

export interface IRenderOutreachMessageInput {
  sender: IStudioSender;
  to: string;
  subject: string;
  html: string;
  text?: string;
  trackingToken: string;
  publicApiUrl: string;
  /** Adds the open-tracking pixel; off for test sends to the operator (REV-60) */
  trackOpens?: boolean;
  /**
   * REV-176: the platform's public privacy notice (`<PUBLIC_APP_URL>/privacy`). When given, the footer says the message
   * was prepared with Revamp and links it; the studio stays the sender.
   */
  privacyUrl?: string;
  /**
   * REV-314: the lead's prototype address. When given, its links in the message go through `/track/click/{token}`;
   * left out for test sends
   */
  previewUrl?: string;
  /** The mailbox of the mailto: part of List-Unsubscribe; defaults to `unsubscribe@` on the sender's domain */
  unsubscribeEmail?: string;
}

export function renderOutreachMessage(input: IRenderOutreachMessageInput): IOutboxMessage {
  const publicUrl = input.publicApiUrl.replace(/\/$/, '');
  const unsubscribeUrl = `${publicUrl}/track/unsubscribe/${input.trackingToken}`;
  const senderDomain = input.sender.address.split('@').pop() ?? '';
  const unsubscribeEmail = input.unsubscribeEmail || `unsubscribe@${senderDomain}`;

  const headers: Record<string, string> = {
    'List-Unsubscribe': `<mailto:${unsubscribeEmail}?subject=unsubscribe>, <${unsubscribeUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };

  const privacyUrl = input.privacyUrl;
  const privacyHtml = privacyUrl
    ? `\n  <p style="margin: 0 0 6px 0;">This message was prepared with Revamp. <a href="${escapeAttribute(privacyUrl)}" style="color: #64748b; text-decoration: underline;">Revamp privacy notice</a></p>`
    : '';
  const privacyText = privacyUrl
    ? `\nThis message was prepared with Revamp. Privacy notice: ${privacyUrl}`
    : '';

  // Before the footer and the pixel are added, so only the operator's own content is rewritten
  const body = { html: input.html, text: input.text || '' };
  const tracked = input.previewUrl
    ? trackPreviewLinks(
        body.html,
        body.text,
        input.previewUrl,
        `${publicUrl}/track/click/${input.trackingToken}`,
      )
    : body;

  let html = tracked.html;
  if (!html.includes(unsubscribeUrl)) {
    const footer = `
<div style="margin-top: 32px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-family: sans-serif; font-size: 12px; color: #64748b; text-align: center;">
  <p style="margin: 0 0 6px 0;">You are receiving this email because your business is listed in public directories.</p>${privacyHtml}
  <p style="margin: 0;"><a href="${unsubscribeUrl}" style="color: #64748b; text-decoration: underline;">Unsubscribe in one click</a></p>
</div>`;
    html = html.includes('</body>')
      ? html.replace('</body>', `${footer}</body>`)
      : `${html}\n${footer}`;
  }

  const pixelUrl = `${publicUrl}/track/open/${input.trackingToken}.gif`;
  if (input.trackOpens !== false && !html.includes(pixelUrl)) {
    const pixel = `\n<img src="${pixelUrl}" width="1" height="1" style="display:none;width:1px;height:1px;max-height:0px;max-width:0px;opacity:0;overflow:hidden;" alt="" />`;
    html = html.includes('</body>')
      ? html.replace('</body>', `${pixel}\n</body>`)
      : `${html}${pixel}`;
  }

  let text = tracked.text;
  if (!text.includes(unsubscribeUrl)) {
    text =
      `${text}\n\n---\nYou are receiving this email because your business is listed in public directories.${privacyText}\nUnsubscribe in one click: ${unsubscribeUrl}`.trim();
  }

  return {
    from: formatFromHeader(input.sender),
    to: input.to,
    subject: input.subject,
    headers,
    html,
    text,
  };
}
