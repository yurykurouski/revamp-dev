import { describe, expect, it } from 'vitest';
import { OwnerPreviewViewWireSchema } from '@revamp/validation';
import type { IOwnerPreview } from '../../models/OwnerRequest.model.js';
import { ownerPreviewView } from '../owner-preview-view.js';

const standards = {
  checks: { metaDescription: false, title: true },
  failed: ['metaDescription' as const],
  fixes: [{ check: 'metaDescription' as const, snippet: '<meta name="description" content="x">' }],
  scoreBefore: 70,
  scoreAfter: 90,
};

const preview = (over: Partial<IOwnerPreview> = {}): IOwnerPreview => ({
  status: 'READY',
  attempts: 0,
  queuedAt: new Date('2026-12-01T00:00:00.000Z'),
  readyAt: new Date('2026-12-01T00:01:00.000Z'),
  ...over,
});

describe('ownerPreviewView (REV-302)', () => {
  it('a READY standards preview carries the offer and no url', () => {
    const view = ownerPreviewView(
      preview({ kind: 'standards', reasons: ['complexity:internal_pages:32'], standards }),
    );
    expect(view.offer).toEqual({ reasons: ['complexity:internal_pages:32'], standards });
    expect(view.url).toBeUndefined();
    expect(OwnerPreviewViewWireSchema.strict().safeParse(view).success).toBe(true);
  });

  it('shows no offer outside READY, whatever is stored', () => {
    for (const status of ['QUEUED', 'WAITING', 'GENERATING', 'FAILED', 'DELETED'] as const) {
      const view = ownerPreviewView(preview({ status, kind: 'standards', reasons: [], standards }));
      expect(view.offer).toBeUndefined();
    }
  });

  it('a READY prototype has a url and no offer', () => {
    const view = ownerPreviewView(preview({ url: 'http://files/x' }));
    expect(view.url).toBe('http://files/x');
    expect(view.offer).toBeUndefined();
    expect(OwnerPreviewViewWireSchema.strict().safeParse(view).success).toBe(true);
  });

  it('a READY preview of kind standards without a stored offer shows none', () => {
    expect(ownerPreviewView(preview({ kind: 'standards' })).offer).toBeUndefined();
  });

  it('an offer_invalid failure is not retryable, like demo_data', () => {
    const error = { code: 'offer_invalid' as const, message: 'x', at: new Date() };
    expect(ownerPreviewView(preview({ status: 'FAILED', error })).canRetry).toBe(false);
    expect(
      ownerPreviewView(preview({ status: 'FAILED', error: { ...error, code: 'call_failed' } }))
        .canRetry,
    ).toBe(true);
  });
});
