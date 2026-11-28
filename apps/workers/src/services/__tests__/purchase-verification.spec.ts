import { describe, expect, it, vi } from 'vitest';
import { verifyBusinessSite } from '../purchase-verification.js';

// REV-235: the re-check before the grant is one HTTP fetch of the home page plus HTML parsing. The fetch is a double.
const now = new Date('2026-11-28T10:00:00Z');

const page = (html: string, over: { status?: number; contentType?: string } = {}) =>
  vi.fn().mockResolvedValue(
    new Response(html, { status: over.status ?? 200, headers: { 'content-type': over.contentType ?? 'text/html; charset=utf-8' } }),
  );

// A page with no dated sign: viewport, no tables, no legacy tags
const MODERN = '<!doctype html><html><head><title>Co</title><meta name="viewport" content="width=device-width"></head><body><main><h1>Hello</h1></main></body></html>';
// table layout (2) + no viewport (2) = 4, above the threshold 3
const DATED = '<html><head><title>Co</title></head><body><table><tr><td>Hello</td></tr></table></body></html>';
// no viewport only: 2, below the threshold but not zero
const SLIGHTLY = '<!doctype html><html><head><title>Co</title></head><body><p>Hello</p></body></html>';
// one legacy tag only: 1
const LEGACY = '<!doctype html><html><head><title>Co</title><meta name="viewport" content="width=device-width"></head><body><center>Hello</center></body></html>';

const verify = (fetchFn: ReturnType<typeof vi.fn>, auditSiteEraScore: number | undefined, url = 'https://biz.example') =>
  verifyBusinessSite({ url, auditSiteEraScore, now, fetchFn: fetchFn as unknown as typeof fetch });

describe('verifyBusinessSite (REV-235)', () => {
  it('is valid for a reachable site that is still as dated as the audit saw it', async () => {
    expect(await verify(page(DATED), 4)).toEqual({ valid: true });
  });

  it('is invalid (redesigned) when the audit was dated (3) and the fresh page scores 0', async () => {
    expect(await verify(page(MODERN), 3)).toEqual({ valid: false, reason: 'redesigned' });
  });

  it('is valid when the audit was 3 and the fresh page still scores 1', async () => {
    expect(await verify(page(LEGACY), 3)).toEqual({ valid: true });
  });

  it('is valid when the audit score was 2 and the fresh page scores 0 (the audit was not dated)', async () => {
    expect(await verify(page(MODERN), 2)).toEqual({ valid: true });
  });

  it('is valid when the audit has no site era: it never counts as redesigned', async () => {
    expect(await verify(page(MODERN), undefined)).toEqual({ valid: true });
  });

  it('is valid when the fresh page is below the threshold but not zero', async () => {
    expect(await verify(page(SLIGHTLY), 5)).toEqual({ valid: true });
  });

  it.each([404, 410])('is invalid (closed) for HTTP %i', async (status) => {
    expect(await verify(page('gone', { status }), 4)).toEqual({ valid: false, reason: 'closed' });
  });

  it('is invalid (blocked) for a host the platform must not reach, and fetches nothing', async () => {
    const fetchFn = page(MODERN);
    expect(await verify(fetchFn, 4, 'http://localhost:8080')).toEqual({ valid: false, reason: 'blocked' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([500, 503, 403, 429])('asks for a retry on HTTP %i (transient until the last attempt)', async (status) => {
    expect(await verify(page('x', { status }), 4)).toEqual({ retry: true, failure: 'http_error' });
  });

  it('asks for a retry when the host is unreachable', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    expect(await verify(fetchFn, 4, 'http://biz.example')).toEqual({ retry: true, failure: 'unreachable' });
  });

  it('asks for a retry on a timeout', async () => {
    const fetchFn = vi.fn().mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    expect(await verify(fetchFn, 4)).toEqual({ retry: true, failure: 'timeout' });
  });

  it('asks for a retry when the answer is not HTML', async () => {
    expect(await verify(page('%PDF', { contentType: 'application/pdf' }), 4)).toEqual({ retry: true, failure: 'not_html' });
  });

  it('counts a redirect to another domain as valid: the business still exists', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: 'https://other.example/' } }))
      .mockResolvedValueOnce(new Response(DATED, { status: 200, headers: { 'content-type': 'text/html' } }));
    expect(await verify(fetchFn, 4)).toEqual({ valid: true });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('sends the discovery user agent', async () => {
    const fetchFn = page(DATED);
    await verify(fetchFn, 4);
    expect(fetchFn.mock.calls[0]![1].headers['User-Agent']).toMatch(/RevampBot/);
  });
});
