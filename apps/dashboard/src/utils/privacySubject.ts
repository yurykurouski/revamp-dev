import { PrivacySubjectSchema } from '@revamp/validation';
import type { PrivacySubjectBody } from '../api/client.js';

/**
 * REV-295: what an admin types in the privacy panel becomes the request body: text with an `@` is an email address,
 * anything else a domain (a scheme, `www.` and a path are dropped). Parsed by the same schema as the API, so the value
 * shown in the confirmation is the value the API will search for. `null` when it is neither.
 */
export function privacySubjectBody(input: string): PrivacySubjectBody | null {
  const text = input.trim();
  if (!text) return null;
  const parsed = PrivacySubjectSchema.safeParse(
    text.includes('@') ? { email: text } : { domain: text },
  );
  if (!parsed.success) return null;
  const { email, domain } = parsed.data;
  return email !== undefined ? { email } : { domain: domain! };
}

/** The normalised value of a subject, for display and for the confirmation to match */
export const privacySubjectText = (body: PrivacySubjectBody): string =>
  body.email !== undefined ? body.email : body.domain;

/** Saves `data` as a pretty-printed JSON file through a temporary link */
export function downloadJson(filename: string, data: unknown): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
