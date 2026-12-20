import type { IOwnerCheckView, IOwnerPreviewView } from '@revamp/shared-types';

/** How long the dashboard keeps polling one state of a request before it shows "Still waiting?" (REV-259) */
export const OWNER_POLL_LIMIT_MS = 20 * 60 * 1000;

/** How long a browser remembers the last check it started; the same as the API's default `OWNER_REQUEST_REPEAT_DAYS` */
export const OWNER_CHECK_KEEP_DAYS = 30;

export type OwnerCheckScreen =
  | 'auditing'
  | 'auditFailed'
  | 'pickAddress'
  | 'waitingConfirmation'
  | 'confirmed'
  | 'consented'
  | 'withdrawn'
  | 'expired';

/** Which screen the request page draws, a pure function of the API view (the matrix of the REV-259 plan) */
export function ownerCheckScreen(view: Pick<IOwnerCheckView, 'status'>): OwnerCheckScreen {
  switch (view.status) {
    case 'AUDITING':
      return 'auditing';
    case 'FAILED':
      return 'auditFailed';
    case 'AUDITED':
      return 'pickAddress';
    case 'CONFIRMATION_SENT':
      return 'waitingConfirmation';
    case 'CONFIRMED':
      return 'confirmed';
    case 'CONSENTED':
      return 'consented';
    case 'WITHDRAWN':
      return 'withdrawn';
    case 'EXPIRED':
      return 'expired';
  }
}

/** http and https only: a `javascript:` or `data:` URL never reaches a frame or a link */
export function safePreviewUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export type OwnerPreviewScreen = 'making' | 'capped' | 'failed' | 'ready' | 'standards' | 'missing';

export function ownerPreviewScreen(preview: IOwnerPreviewView | undefined): OwnerPreviewScreen {
  if (!preview) return 'missing';
  switch (preview.status) {
    case 'QUEUED':
    case 'GENERATING':
      return 'making';
    case 'WAITING':
      return 'capped';
    case 'FAILED':
      return 'failed';
    case 'READY':
      // REV-302: a complex site gets the standards offer instead of a page, so the offer wins over any url
      if (preview.offer) return 'standards';
      return safePreviewUrl(preview.url) ? 'ready' : 'missing';
    case 'DELETED':
      return 'missing';
  }
}

/**
 * Polling interval of the request view, in ms, or false when nothing changes by itself. The view has a per-IP budget
 * (120 an hour), so the interval follows how fast a state can change: the audit is the quick one.
 */
export function ownerCheckPollMs(view: IOwnerCheckView): number | false {
  if (view.status === 'AUDITING') return 10_000;
  if (view.status === 'CONFIRMATION_SENT') return 60_000;
  if (view.status === 'CONFIRMED' || view.status === 'CONSENTED') {
    const preview = view.preview?.status;
    if (preview === 'QUEUED' || preview === 'GENERATING') return 15_000;
    if (preview === 'WAITING') return 300_000;
  }
  return false;
}

/** The part of a view that decides how the page looks; polling is bounded per key */
export const ownerStateKey = (view: IOwnerCheckView): string =>
  `${view.status}:${view.preview?.status ?? '-'}`;

/** A bare domain gets `https://`; the server checks the rest */
export function normalizeSiteInput(input: string): string {
  const text = input.trim();
  if (!text) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
}

/** The 43-character token of a URL fragment (`#<token>`), or null; a bad escape is an invalid link, never a throw */
export function readFragmentToken(hash: string): string | null {
  let raw: string;
  try {
    raw = decodeURIComponent(hash.replace(/^#/, ''));
  } catch {
    return null;
  }
  return /^[A-Za-z0-9_-]{43}$/.test(raw) ? raw : null;
}
