/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React, { act } from 'react';
import type {
  IDiscoveryCandidate,
  IDiscoveryJobResult,
  ISiteAssessmentAssessed,
  SiteAssessmentVerdict,
} from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { apiClient } from '../../api/client.js';
import { useDiscoveryStore } from '../../store/useDiscoveryStore.js';
import { DiscoveryReview } from '../DiscoveryReview.js';
import { flush, useMountHarness } from './renderHelpers.js';

const assessed = (verdict: SiteAssessmentVerdict): ISiteAssessmentAssessed => ({
  outcome: 'assessed',
  verdict,
  verdictReason: verdict === 'good' ? 'simple_with_signs' : 'simple_few_signs',
  signScore: 3,
  simple: true,
  badSigns: ['no_title'],
  complexitySigns: [],
  internalPages: 1,
  finalUrl: 'https://x.example/',
  httpStatus: 200,
  responseMs: 400,
  htmlBytes: 9000,
  assessedAt: '2026-12-01T10:00:00.000Z',
});

const candidate = (
  externalId: string,
  status: IDiscoveryCandidate['status'],
  extra: Partial<IDiscoveryCandidate> = {},
): IDiscoveryCandidate => ({
  provider: 'osm',
  externalId,
  name: `Business ${externalId}`,
  status,
  website: `https://${externalId}.example`,
  domain: `${externalId}.example`,
  city: 'Vilnius',
  ...extra,
});

// Search order is poor, good, maybe: the default "best first" sort lists good, maybe, poor
const candidates: IDiscoveryCandidate[] = [
  candidate('poor', 'new', { assessment: assessed('poor') }),
  candidate('good', 'new', { assessment: assessed('good') }),
  candidate('maybe', 'new', { assessment: assessed('maybe') }),
  candidate('held', 'existing_lead', { leadId: 'lead-held' }),
  candidate('dup', 'duplicate'),
  candidate('nosite', 'no_website', { website: undefined, domain: undefined }),
];

const result: IDiscoveryJobResult = {
  found: 6,
  candidates,
  counts: { new: 3, existing_lead: 1, duplicate: 1, no_website: 1, invalid: 0 },
  exhausted: false,
};

const imported = { imported: 1, results: [] };

describe('DiscoveryReview (REV-69)', () => {
  const h = useMountHarness();
  const onBack = vi.fn();

  beforeEach(() => {
    onBack.mockReset();
    act(() =>
      useDiscoveryStore.setState({
        isOpen: true,
        activeJobId: 'disc-1',
        resultsSeen: false,
        notifiedJobId: null,
        importResult: null,
        assessmentFilter: 'all',
        sortByAssessment: true,
      }),
    );
  });

  const review = (overrides: Partial<React.ComponentProps<typeof DiscoveryReview>> = {}) =>
    React.createElement(DiscoveryReview, {
      jobId: 'disc-1',
      result,
      limit: 3,
      onBack,
      ...overrides,
    });
  const mountReview = (overrides?: Partial<React.ComponentProps<typeof DiscoveryReview>>) =>
    h.mount(review(overrides));

  const rows = () => [
    ...document.body.querySelectorAll<HTMLElement>('[data-testid="discovery-candidate"]'),
  ];
  const listed = () => rows().map((row) => row.querySelector('p, [title]')?.textContent);
  const checkbox = (name: string) =>
    document.body.querySelector<HTMLInputElement>(`input[aria-label="Business ${name}"]`)!;
  const selectedNames = () =>
    rows()
      .map((row) => row.querySelector<HTMLInputElement>('input[type="checkbox"]')!)
      .filter((box) => box.checked)
      .map((box) => box.getAttribute('aria-label'));
  /** The checkbox or switch inside the label with this text */
  const control = (text: string) => {
    const label = [...document.body.querySelectorAll('label')].find((l) =>
      l.textContent?.includes(text),
    );
    expect(label, `label ${text}`).toBeDefined();
    return label!.querySelector<HTMLInputElement>('input')!;
  };
  const importButton = (count: number) =>
    h.buttonByText(en.discovery.import.replace('{{selected}}', String(count)));

  describe('the listed rows', () => {
    it('lists only the new businesses, best verdict first', async () => {
      await mountReview();
      expect(listed()).toEqual(['Business good', 'Business maybe', 'Business poor']);
    });

    it('counts every status in chips, also the hidden ones', async () => {
      await mountReview();
      const text = document.body.textContent ?? '';
      expect(text).toContain(`${en.discovery.candidateStatus.new}: 3`);
      expect(text).toContain(`${en.discovery.candidateStatus.existing_lead}: 1`);
      expect(text).toContain(`${en.discovery.candidateStatus.duplicate}: 1`);
      expect(text).toContain(`${en.discovery.candidateStatus.no_website}: 1`);
    });

    it('keeps the search order when "best first" is off', async () => {
      act(() => useDiscoveryStore.setState({ sortByAssessment: false }));
      await mountReview();
      expect(listed()).toEqual(['Business poor', 'Business good', 'Business maybe']);
    });

    it('shows the existing lead behind its toggle, not selectable, and opens it', async () => {
      await mountReview();
      await h.click(control(en.discovery.existingSummary.replace('{{existing}}', '1')));
      expect(listed()).toContain('Business held');
      expect(listed()).not.toContain('Business dup');
      expect(checkbox('held').disabled).toBe(true);
      expect(checkbox('held').checked).toBe(false);
      expect(rows().find((r) => r.textContent?.includes('Business held'))?.textContent).toContain(
        en.discovery.candidateStatus.existing_lead,
      );

      await h.click(h.buttonByText(en.discovery.openLead));
      expect(h.leadRoute()).toBe('lead-held|/leads');
      expect(useDiscoveryStore.getState().isOpen).toBe(false);
    });

    it('shows duplicates and listings without a website behind the skipped toggle', async () => {
      await mountReview();
      await h.click(control(en.discovery.showSkipped.replace('{{skipped}}', '2')));
      expect(listed()).toEqual(
        expect.arrayContaining(['Business dup', 'Business nosite', 'Business good']),
      );
      expect(checkbox('dup').disabled).toBe(true);
      expect(checkbox('nosite').disabled).toBe(true);
    });

    it('lists a business another studio holds, but never selects or imports it', async () => {
      const held = candidate('taken', 'new', {
        unavailable: { reason: 'held', until: '2026-12-31T00:00:00.000Z' },
      });
      await mountReview({
        result: { ...result, candidates: [held, ...candidates], counts: undefined },
      });
      expect(listed()).toContain('Business taken');
      expect(document.body.querySelector('[data-testid="candidate-unavailable"]')).not.toBeNull();
      expect(checkbox('taken').disabled).toBe(true);
      expect(selectedNames()).not.toContain('Business taken');

      const spy = vi.spyOn(apiClient, 'importDiscoveryCandidates').mockResolvedValue(imported);
      await h.click(control(en.discovery.selectAll));
      expect(selectedNames()).not.toContain('Business taken');
      await h.click(importButton(3));
      expect(spy.mock.calls[0]![1]).not.toContain('taken');
      expect(spy.mock.calls[0]![1]).toHaveLength(3);
    });
  });

  describe('selection', () => {
    it('starts with every new business selected except one rated poor', async () => {
      await mountReview();
      expect(selectedNames()).toEqual(['Business good', 'Business maybe']);
      expect(importButton(2)).toBeDefined();
    });

    it('Select all selects the listed new rows only, and a second click clears them', async () => {
      await mountReview();
      await h.click(control(en.discovery.selectAll));
      expect(selectedNames()).toEqual(['Business good', 'Business maybe', 'Business poor']);
      expect(importButton(3)).toBeDefined();

      await h.click(control(en.discovery.selectAll));
      expect(selectedNames()).toEqual([]);
      expect(importButton(0)!.disabled).toBe(true);
    });

    it('toggles one row on a click of the row and on its checkbox', async () => {
      await mountReview();
      await h.click(rows()[2]);
      expect(selectedNames()).toContain('Business poor');
      await h.click(checkbox('poor'));
      expect(selectedNames()).not.toContain('Business poor');
    });

    it('with a verdict filter, Select all and Import act on the filtered rows only', async () => {
      const spy = vi.spyOn(apiClient, 'importDiscoveryCandidates').mockResolvedValue(imported);
      await mountReview();
      await h.click(document.body.querySelector('[data-testid="assessment-filter-poor"]'));
      expect(listed()).toEqual(['Business poor']);
      // The two selected good and maybe rows are not listed, so they are no longer selected
      expect(importButton(0)!.disabled).toBe(true);

      await h.click(control(en.discovery.selectAll));
      expect(importButton(1)).toBeDefined();
      await h.click(importButton(1));
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith('disc-1', ['poor']);
    });

    it('imports the default selection and moves the drawer to the Import step', async () => {
      const spy = vi.spyOn(apiClient, 'importDiscoveryCandidates').mockResolvedValue(imported);
      await mountReview();
      await h.click(importButton(2));
      expect(spy).toHaveBeenCalledWith('disc-1', expect.arrayContaining(['good', 'maybe']));
      expect(spy.mock.calls[0]![1]).toHaveLength(2);
      expect(useDiscoveryStore.getState().importResult).toEqual(imported);
    });
  });

  describe('import', () => {
    it('has no import button when nothing in the list can be imported', async () => {
      await mountReview({
        result: { ...result, candidates: [candidate('held', 'existing_lead', { leadId: 'l' })] },
      });
      expect(document.body.textContent).toContain(en.discovery.nothingNewHint);
      expect(document.body.textContent).not.toContain(
        en.discovery.import.replace('{{selected}}', '0'),
      );
      expect(control(en.discovery.selectAll).disabled).toBe(true);
    });

    it('shows the failure message and keeps the selection when the import fails', async () => {
      vi.spyOn(apiClient, 'importDiscoveryCandidates').mockRejectedValue(
        new Error('Import exploded'),
      );
      await mountReview();
      await h.click(importButton(2));
      expect(h.alertText()).toBe('Import exploded');
      expect(selectedNames()).toEqual(['Business good', 'Business maybe']);
      expect(useDiscoveryStore.getState().importResult).toBeNull();
      expect(importButton(2)!.disabled).toBe(false);
    });

    it('shows the generic message when the failure is not an Error', async () => {
      vi.spyOn(apiClient, 'importDiscoveryCandidates').mockRejectedValue('nope');
      await mountReview();
      await h.click(importButton(2));
      expect(h.alertText()).toBe(en.discovery.errors.importFailed);
    });

    it('disables Back, the checkboxes and the import button while importing', async () => {
      let finish!: (value: typeof imported) => void;
      vi.spyOn(apiClient, 'importDiscoveryCandidates').mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      await mountReview();
      await h.click(importButton(2));
      const importing = h.buttonByText(en.discovery.importing);
      expect(importing).toBeDefined();
      expect(importing!.disabled).toBe(true);
      expect(h.buttonByText(en.discovery.back)!.disabled).toBe(true);
      expect(checkbox('good').disabled).toBe(true);
      expect(control(en.discovery.selectAll).disabled).toBe(true);

      await act(async () => finish(imported));
      await flush();
      expect(h.buttonByText(en.discovery.back)!.disabled).toBe(false);
    });
  });

  describe('Back', () => {
    it('returns to the Where step through onBack', async () => {
      await mountReview();
      await h.click(h.buttonByText(en.discovery.back));
      expect(onBack).toHaveBeenCalledTimes(1);
    });

    it('shows the action and the error of a repeated search next to it', async () => {
      await mountReview({
        searchAgain: React.createElement('button', { type: 'button' }, 'Search again'),
        searchAgainError: 'Could not start the search',
      });
      expect(h.buttonByText('Search again')).toBeDefined();
      expect(h.alertText()).toBe('Could not start the search');
    });
  });
});
