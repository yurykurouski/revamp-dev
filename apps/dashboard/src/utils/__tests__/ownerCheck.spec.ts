import { describe, it, expect } from 'vitest';
import {
  OWNER_REQUEST_STATUSES,
  type IOwnerCheckView,
  type IOwnerPreviewView,
  type OwnerRequestStatus,
} from '@revamp/shared-types';
import {
  OWNER_CHECK_KEEP_DAYS,
  OWNER_POLL_LIMIT_MS,
  normalizeSiteInput,
  ownerCheckPollMs,
  ownerCheckScreen,
  ownerPreviewScreen,
  ownerStateKey,
  readFragmentToken,
  safePreviewUrl,
} from '../ownerCheck.js';

const view = (over: Partial<IOwnerCheckView> = {}): IOwnerCheckView => ({
  status: 'AUDITING',
  domain: 'example.test',
  niche: 'dental',
  city: 'Vilnius',
  expiresAt: '2027-01-01T00:00:00.000Z',
  audit: { status: 'RUNNING', measurementErrors: [] } as unknown as IOwnerCheckView['audit'],
  ...over,
});
const preview = (over: Partial<IOwnerPreviewView> = {}): IOwnerPreviewView => ({
  status: 'QUEUED',
  attempts: 0,
  canRetry: false,
  ...over,
});

describe('ownerCheckScreen (REV-259)', () => {
  const cases: Array<[OwnerRequestStatus, string]> = [
    ['AUDITING', 'auditing'],
    ['FAILED', 'auditFailed'],
    ['AUDITED', 'pickAddress'],
    ['CONFIRMATION_SENT', 'waitingConfirmation'],
    ['CONFIRMED', 'confirmed'],
    ['CONSENTED', 'consented'],
    ['WITHDRAWN', 'withdrawn'],
    ['EXPIRED', 'expired'],
  ];

  it.each(cases)('%s is the %s screen', (status, screen) => {
    expect(ownerCheckScreen(view({ status }))).toBe(screen);
  });

  it('covers every request status', () => {
    expect(cases.map(([status]) => status).sort()).toEqual([...OWNER_REQUEST_STATUSES].sort());
  });
});

describe('ownerPreviewScreen (REV-259)', () => {
  it.each([
    [preview({ status: 'QUEUED' }), 'making'],
    [preview({ status: 'GENERATING' }), 'making'],
    [preview({ status: 'WAITING', waitingUntil: '2026-12-11T00:00:00.000Z' }), 'capped'],
    [preview({ status: 'FAILED', canRetry: true }), 'failed'],
    [preview({ status: 'READY', url: 'https://files.test/p.html' }), 'ready'],
    [preview({ status: 'READY', url: 'http://localhost:9000/p.html' }), 'ready'],
    [preview({ status: 'READY', url: 'javascript:alert(1)' }), 'missing'],
    [preview({ status: 'READY' }), 'missing'],
    [preview({ status: 'DELETED' }), 'missing'],
    [undefined, 'missing'],
  ])('%j is %s', (value, screen) => {
    expect(ownerPreviewScreen(value)).toBe(screen);
  });

  it('REV-302: a READY preview with an offer is the standards screen, with or without a url', () => {
    const offer = {
      reasons: ['complexity:internal_pages:32'],
      standards: { checks: {}, failed: [], fixes: [] },
    };
    expect(ownerPreviewScreen(preview({ status: 'READY', offer }))).toBe('standards');
    expect(
      ownerPreviewScreen(preview({ status: 'READY', offer, url: 'https://files.test/p.html' })),
    ).toBe('standards');
    expect(ownerPreviewScreen(preview({ status: 'READY', url: 'https://files.test/p.html' }))).toBe(
      'ready',
    );
  });
});

describe('ownerCheckPollMs (REV-259)', () => {
  it('follows the view budget: slow polling, none once nothing changes by itself', () => {
    expect(ownerCheckPollMs(view({ status: 'AUDITING' }))).toBe(10_000);
    expect(ownerCheckPollMs(view({ status: 'CONFIRMATION_SENT' }))).toBe(60_000);
    expect(
      ownerCheckPollMs(view({ status: 'CONFIRMED', preview: preview({ status: 'QUEUED' }) })),
    ).toBe(15_000);
    expect(
      ownerCheckPollMs(view({ status: 'CONSENTED', preview: preview({ status: 'GENERATING' }) })),
    ).toBe(15_000);
    expect(
      ownerCheckPollMs(view({ status: 'CONFIRMED', preview: preview({ status: 'WAITING' }) })),
    ).toBe(300_000);
    expect(
      ownerCheckPollMs(
        view({
          status: 'CONSENTED',
          preview: preview({ status: 'READY', url: 'https://f.test/p' }),
        }),
      ),
    ).toBe(false);
    expect(
      ownerCheckPollMs(view({ status: 'CONFIRMED', preview: preview({ status: 'FAILED' }) })),
    ).toBe(false);
    for (const status of ['AUDITED', 'FAILED', 'WITHDRAWN', 'EXPIRED'] as const)
      expect(ownerCheckPollMs(view({ status }))).toBe(false);
  });

  it('a CONFIRMED request with no preview yet is not polled', () => {
    expect(ownerCheckPollMs(view({ status: 'CONFIRMED' }))).toBe(false);
  });

  it('exposes the polling limit and the remembered-check age', () => {
    expect(OWNER_POLL_LIMIT_MS).toBe(20 * 60 * 1000);
    expect(OWNER_CHECK_KEEP_DAYS).toBe(30);
  });
});

describe('ownerStateKey', () => {
  it('joins the status and the preview status', () => {
    expect(
      ownerStateKey(view({ status: 'CONFIRMED', preview: preview({ status: 'GENERATING' }) })),
    ).toBe('CONFIRMED:GENERATING');
    expect(ownerStateKey(view({ status: 'AUDITING' }))).toBe('AUDITING:-');
  });
});

describe('normalizeSiteInput', () => {
  it('adds https to a bare domain and trims', () => {
    expect(normalizeSiteInput('example.com')).toBe('https://example.com');
    expect(normalizeSiteInput('  http://x.test/a ')).toBe('http://x.test/a');
    expect(normalizeSiteInput('HTTPS://Y.test')).toBe('HTTPS://Y.test');
    expect(normalizeSiteInput('')).toBe('');
    expect(normalizeSiteInput('   ')).toBe('');
  });
});

describe('safePreviewUrl', () => {
  it('lets http and https through, nothing else', () => {
    expect(safePreviewUrl('https://files.test/a.html')).toBe('https://files.test/a.html');
    expect(safePreviewUrl('http://localhost:9000/a.html')).toBe('http://localhost:9000/a.html');
    for (const bad of [
      'data:text/html,<p>x</p>',
      'javascript:alert(1)',
      '/relative/path',
      'garbage',
      '',
      undefined,
    ]) {
      expect(safePreviewUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe('readFragmentToken', () => {
  const token = 'Ab1_-'.repeat(8) + 'xyz';
  it('reads a 43-character token from the fragment', () => {
    expect(readFragmentToken(`#${token}`)).toBe(token);
    expect(readFragmentToken(token)).toBe(token);
  });
  it('is null for an empty, short or badly escaped fragment, never a throw', () => {
    expect(readFragmentToken('')).toBeNull();
    expect(readFragmentToken('#')).toBeNull();
    expect(readFragmentToken(`#${token.slice(1)}`)).toBeNull();
    expect(readFragmentToken('#abc%E0')).toBeNull();
    expect(readFragmentToken(`#${token}x`)).toBeNull();
  });
});
