/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { apiClient, type ILeadItem } from '../../api/client.js';
import { StandardsOfferView } from '../leadReview/StandardsOfferView.js';
import { PrototypeStep } from '../leadReview/PrototypeStep.js';
import { makeLead, useMountHarness } from './renderHelpers.js';

// REV-124: the standards offer in the Prototype step of a complex site's lead

const SNIPPET = '<meta name="viewport" content="width=device-width, initial-scale=1">';

const offerLead = (
  over: Partial<ILeadItem> = {},
  standards: Partial<NonNullable<NonNullable<ILeadItem['offer']>['standards']>> = {},
): ILeadItem =>
  makeLead('c1', {
    status: 'NEEDS_APPROVAL',
    auditId: 'audit-1',
    offer: {
      kind: 'standards',
      reasons: ['complexity:internal_pages:32'],
      decidedAt: '2026-12-20T10:00:00.000Z',
      standards: {
        checks: { https: true, viewport: false, singleH1: false },
        failed: ['viewport', 'singleH1'],
        fixes: [{ check: 'viewport', snippet: SNIPPET }, { check: 'singleH1' }],
        scoreBefore: 40,
        scoreAfter: 60,
        ...standards,
      },
    },
    ...over,
  });

describe('StandardsOfferView (REV-124)', () => {
  const h = useMountHarness();
  const text = () => h.container.textContent ?? '';
  const generateButton = () => h.buttonByText(en.offer.view.redesign);

  it('lists each failed check with its snippet or advice, and the score before and after', async () => {
    await h.mount(React.createElement(StandardsOfferView, { lead: offerLead() }));
    expect(text()).toContain(en.seo.checks.viewport);
    expect(h.container.querySelector('pre')?.textContent).toBe(SNIPPET);
    expect(text()).toContain(en.seo.checks.singleH1);
    expect(text()).toContain(en.offer.advice.singleH1);
    expect(text()).toContain('40/100 → 60/100');
    expect(text()).toContain('many internal pages (32)');
  });

  it('copies a snippet', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await h.mount(React.createElement(StandardsOfferView, { lead: offerLead() }));
    await h.click(
      h.buttonByName(en.offer.view.copyLabel.replace('{{check}}', en.seo.checks.viewport)),
    );
    expect(writeText).toHaveBeenCalledWith(SNIPPET);
  });

  it('shows the empty state for an offer with no failed check, and still offers the redesign', async () => {
    await h.mount(
      React.createElement(StandardsOfferView, {
        lead: offerLead(
          {},
          {
            checks: { https: true, viewport: true },
            failed: [],
            fixes: [],
            scoreBefore: 100,
            scoreAfter: 100,
          },
        ),
      }),
    );
    expect(text()).toContain(en.offer.view.none);
    expect(generateButton()).toBeTruthy();
  });

  it('leaves the score out when the audit gave none', async () => {
    await h.mount(
      React.createElement(StandardsOfferView, {
        lead: offerLead({}, { scoreBefore: undefined, scoreAfter: undefined }),
      }),
    );
    expect(text()).not.toMatch(/\d+\/100/);
  });

  it('hides the button while the lead is GENERATING and once outreach is scheduled or sent', async () => {
    for (const status of ['GENERATING', 'SCHEDULED', 'SENT'] as const) {
      await h.mount(React.createElement(StandardsOfferView, { lead: offerLead({ status }) }));
      expect(generateButton(), status).toBeUndefined();
    }
  });

  it('asks before the paid model call and sends nothing until the operator confirms', async () => {
    const spy = vi
      .spyOn(apiClient, 'generateMvp')
      .mockResolvedValue({ success: true, status: 'GENERATING' });
    vi.spyOn(apiClient, 'getLlmProviders').mockResolvedValue({
      workersOnline: true,
      providers: [],
    } as never);
    await h.mount(React.createElement(StandardsOfferView, { lead: offerLead() }));
    await h.click(generateButton());
    expect(spy).not.toHaveBeenCalled();
    expect(h.dialog()).toBeTruthy();
    await h.click(h.buttonByText(en.offer.view.confirm));
    expect(spy).toHaveBeenCalledWith('audit-1', {
      leadId: 'c1',
      forceRegenerate: true,
      forceRedesign: true,
    });
  });

  it('shows why a generation could not start', async () => {
    vi.spyOn(apiClient, 'generateMvp').mockRejectedValue(new Error('Model unavailable'));
    vi.spyOn(apiClient, 'getLlmProviders').mockResolvedValue({
      workersOnline: true,
      providers: [],
    } as never);
    await h.mount(React.createElement(StandardsOfferView, { lead: offerLead() }));
    await h.click(generateButton());
    await h.click(h.buttonByText(en.offer.view.confirm));
    expect(document.body.textContent).toContain('Model unavailable');
  });

  it('says the checks could not be measured instead of claiming the site passes', async () => {
    await h.mount(
      React.createElement(StandardsOfferView, {
        lead: offerLead(
          {},
          { checks: {}, failed: [], fixes: [], scoreBefore: undefined, scoreAfter: undefined },
        ),
      }),
    );
    expect(h.container.textContent).toContain(en.offer.view.notMeasured);
    expect(h.container.textContent).not.toContain(en.offer.view.none);
  });

  it('survives a rejected clipboard write', async () => {
    const rejections: unknown[] = [];
    const onRejection = (e: unknown) => rejections.push(e);
    process.on('unhandledRejection', onRejection);
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    await h.mount(React.createElement(StandardsOfferView, { lead: offerLead() }));
    await h.click(
      h.buttonByName(en.offer.view.copyLabel.replace('{{check}}', en.seo.checks.viewport)),
    );
    await new Promise((r) => setTimeout(r, 20));
    process.off('unhandledRejection', onRejection);
    expect(rejections).toEqual([]);
    expect(h.container.textContent).not.toContain(en.offer.view.copied);
  });

  it('shows the generation failure above the offer', async () => {
    await h.mount(
      React.createElement(StandardsOfferView, {
        lead: offerLead({
          generationFailure: {
            code: 'MVP_PAGE_UNAVAILABLE',
            reason: 'invalid_page',
            message: 'rejected twice',
            at: '2026-12-20T12:00:00.000Z',
          },
        }),
      }),
    );
    expect(h.container.querySelector('[data-testid="mvp-generation-failure"]')).toBeTruthy();
    expect(h.container.querySelector('[data-testid="standards-offer"]')).toBeTruthy();
  });
});

describe('PrototypeStep for a standards lead (REV-124)', () => {
  const h = useMountHarness();

  it('shows the offer and no iframe', async () => {
    await h.mount(React.createElement(PrototypeStep, { lead: offerLead() }));
    expect(h.container.querySelector('[data-testid="standards-offer"]')).toBeTruthy();
    expect(h.container.querySelector('iframe')).toBeNull();
    expect(h.container.querySelector('[data-testid="prototype-stage"]')).toBeNull();
  });

  it('is unchanged for a redesign lead', async () => {
    await h.mount(
      React.createElement(PrototypeStep, {
        lead: makeLead('r1', { status: 'NEEDS_APPROVAL', previewUrl: 'about:blank#r1' }),
      }),
    );
    expect(h.container.querySelector('[data-testid="standards-offer"]')).toBeNull();
    expect(h.container.querySelector('[data-testid="prototype-stage"]')).toBeTruthy();
  });
});
