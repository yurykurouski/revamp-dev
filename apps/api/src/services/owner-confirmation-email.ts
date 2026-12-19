// REV-255: the text of the owner's confirmation email. It is recorded in the platform outbox (delivery is simulated),
// so no text here may say it was delivered. English only; a localized version can follow with the public page (REV-259).

export interface OwnerConfirmationEmailInput {
  link: string;
  /** REV-258: the private link that withdraws a consent given later; it does not expire */
  withdrawLink: string;
  /** REV-176: the public privacy notice, `<PUBLIC_APP_URL>/privacy` */
  privacyLink: string;
  domain: string;
  expiresAt: Date;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** `2026-12-01 10:00 UTC` */
const utc = (date: Date): string =>
  `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;

export const ownerConfirmationSubject = (domain: string): string =>
  `Confirm your address for ${domain}`;

export function renderOwnerConfirmationEmail(input: OwnerConfirmationEmailInput): {
  subject: string;
  text: string;
  html: string;
} {
  const { link, withdrawLink, privacyLink, domain, expiresAt } = input;
  const subject = ownerConfirmationSubject(domain);
  const lines = [
    `Revamp checked the website of ${domain}.`,
    `Open the link below to confirm that you speak for ${domain}. It opens your prototype.`,
    link,
    'Nothing is shared with any studio until you agree on the next page.',
    `The link works once and expires on ${utc(expiresAt)}.`,
    'If you did not ask for this, ignore this email.',
    'If you give consent and later change your mind, open this link to withdraw it. It keeps working.',
    withdrawLink,
    `How Revamp handles your data: ${privacyLink}`,
  ];
  const text = lines.join('\n\n');
  const safeLink = escapeHtml(link);
  const safeWithdrawLink = escapeHtml(withdrawLink);
  const safePrivacyLink = escapeHtml(privacyLink);
  const html = [
    `<p>Revamp checked the website of ${escapeHtml(domain)}.</p>`,
    `<p>Open the link below to confirm that you speak for ${escapeHtml(domain)}. It opens your prototype.</p>`,
    `<p><a href="${safeLink}">${safeLink}</a></p>`,
    '<p>Nothing is shared with any studio until you agree on the next page.</p>',
    `<p>The link works once and expires on ${utc(expiresAt)}.</p>`,
    '<p>If you did not ask for this, ignore this email.</p>',
    '<p>If you give consent and later change your mind, open this link to withdraw it. It keeps working.</p>',
    `<p><a href="${safeWithdrawLink}">${safeWithdrawLink}</a></p>`,
    `<p>How Revamp handles your data: <a href="${safePrivacyLink}">${safePrivacyLink}</a></p>`,
  ].join('\n');
  return { subject, text, html };
}
