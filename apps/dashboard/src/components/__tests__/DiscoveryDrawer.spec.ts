/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import { MemoryRouter } from 'react-router-dom';
import { IDiscoveryCandidate, IDiscoveryJobStatus } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { apiClient } from '../../api/client.js';
import { getTheme } from '../../theme/theme.js';
import { useDiscoveryStore } from '../../store/useDiscoveryStore.js';
import { DiscoveryDrawer } from '../DiscoveryDrawer.js';
import { formatDate } from '../../i18n/languages.js';
import { DATE_FORMAT } from '../../utils/contactRight.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const params = {
  provider: 'osm' as const,
  niche: 'dental' as const,
  location: 'Vilnius',
  keyword: 'orthodontist',
  limit: 10,
};

const candidate = (
  externalId: string,
  status: IDiscoveryCandidate['status'],
): IDiscoveryCandidate => ({
  provider: 'osm',
  externalId,
  name: `Business ${externalId}`,
  status,
  website: `https://${externalId}.example`,
  domain: `${externalId}.example`,
  city: 'Vilnius',
});

const jobStatus = (
  state: IDiscoveryJobStatus['state'],
  result: IDiscoveryJobStatus['result'] = null,
  error: string | null = null,
): IDiscoveryJobStatus => ({
  jobId: 'disc-1',
  state,
  params,
  result,
  error,
  attemptsMade: 1,
  createdAt: '2026-09-27T10:00:00.000Z',
  finishedAt: null,
});

const completed = (candidates: IDiscoveryCandidate[]) =>
  jobStatus('completed', {
    candidates,
    counts: { new: 0, existing_lead: 0, duplicate: 0, no_website: 0, invalid: 0 },
  } as never);

describe('DiscoveryDrawer (REV-78)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(() => {
    useDiscoveryStore.setState({
      isOpen: true,
      activeJobId: null,
      resultsSeen: false,
      notifiedJobId: null,
      importResult: null,
      assessmentFilter: 'all',
      sortByAssessment: true,
    });
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    client.clear();
    vi.restoreAllMocks();
  });

  const flush = () =>
    act(async () => {
      // react-query hands results to observers on a zero-delay timer
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  const mount = async () => {
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(
            ThemeProvider,
            { theme: getTheme('dark', 'en') },
            React.createElement(MemoryRouter, null, React.createElement(DiscoveryDrawer)),
          ),
        ),
      );
    });
    await flush();
  };

  /** Mounts the drawer on the Review step of a job reporting `status` */
  const mountWithJob = async (status: IDiscoveryJobStatus | Error) => {
    const spy = vi.spyOn(apiClient, 'getDiscoveryStatus');
    if (status instanceof Error) spy.mockRejectedValue(status);
    else spy.mockResolvedValue(status);
    useDiscoveryStore.setState({ activeJobId: 'disc-1' });
    await mount();
  };

  const page = () => document.body.textContent ?? '';
  const currentStep = () =>
    document.body.querySelector('[aria-current="step"] .MuiStepLabel-label')?.textContent;
  const button = (label: string) =>
    [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  const click = async (el: HTMLElement | undefined) => {
    expect(el).toBeDefined();
    await act(async () => el!.click());
    await flush();
  };
  const locationInput = () =>
    [...document.body.querySelectorAll<HTMLInputElement>('input')].find(
      (i) => i.placeholder === en.discovery.locationPlaceholder,
    );

  it('opens as a labelled dialog on the Where step with the three steps', async () => {
    await mount();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-labelledby')).toBe('discovery-drawer-title');
    expect(page()).toContain(en.discovery.title);
    expect(page()).toContain(en.discovery.steps.where);
    expect(page()).toContain(en.discovery.steps.review);
    expect(page()).toContain(en.discovery.steps.import);
    expect(currentStep()).toBe(en.discovery.steps.where);
    expect(locationInput()).toBeDefined();
    // Nothing runs yet, so there is nothing to send to the background
    expect(button(en.discovery.runInBackground)).toBeUndefined();
  });

  it('shows a validation error instead of starting an invalid search', async () => {
    const start = vi.spyOn(apiClient, 'startDiscovery');
    await mount();
    const form = document.body.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(start).not.toHaveBeenCalled();
    expect(page()).toContain(en.discovery.errors.location);
    expect(currentStep()).toBe(en.discovery.steps.where);
  });

  it('starts a search, moves to Review and runs it in the background', async () => {
    const start = vi
      .spyOn(apiClient, 'startDiscovery')
      .mockResolvedValue({ jobId: 'disc-1' } as never);
    vi.spyOn(apiClient, 'getDiscoveryStatus').mockResolvedValue(jobStatus('active'));
    await mount();

    const input = locationInput()!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(input, 'Vilnius');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(en.discovery.start));

    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ location: 'Vilnius', provider: 'osm', niche: 'dental', limit: 20 }),
    );
    expect(useDiscoveryStore.getState().activeJobId).toBe('disc-1');
    expect(currentStep()).toBe(en.discovery.steps.review);
    expect(page()).toContain(en.discovery.states.running);
    expect(page()).toContain(en.discovery.runningHint);

    await click(button(en.discovery.runInBackground));
    expect(useDiscoveryStore.getState()).toMatchObject({ isOpen: false, activeJobId: 'disc-1' });
  });

  it('reopens on the Review step while the search still runs', async () => {
    await mountWithJob(jobStatus('waiting'));
    act(() => useDiscoveryStore.getState().close());
    act(() => useDiscoveryStore.getState().open());
    await flush();
    expect(currentStep()).toBe(en.discovery.steps.review);
    expect(page()).toContain(en.discovery.states.queued);
    expect(button(en.discovery.runInBackground)).toBeDefined();
  });

  it('lists the candidates and imports the selection into the Import step', async () => {
    await mountWithJob(
      completed([candidate('a', 'new'), candidate('b', 'new'), candidate('c', 'existing_lead')]),
    );
    const importSpy = vi.spyOn(apiClient, 'importDiscoveryCandidates').mockResolvedValue({
      imported: 1,
      results: [{ externalId: 'a', outcome: 'imported', leadId: 'lead-a' }],
    });

    expect(currentStep()).toBe(en.discovery.steps.review);
    expect(page()).toContain('Business a');
    // Existing leads stay hidden until their toggle is on (REV-35)
    expect(page()).not.toContain('Business c');
    expect(useDiscoveryStore.getState().resultsSeen).toBe(true);

    // Deselect b, import a
    const bBox = document.body.querySelector<HTMLInputElement>('input[aria-label="Business b"]')!;
    await click(bBox);
    await click(button(en.discovery.import.replace('{{selected}}', '1')));

    expect(importSpy).toHaveBeenCalledWith('disc-1', ['a']);
    expect(useDiscoveryStore.getState().importResult).toMatchObject({ imported: 1 });
    expect(currentStep()).toBe(en.discovery.steps.import);
    expect(page()).toContain(en.discovery.importDone.replace('{{imported}}', '1'));
    expect(page()).toContain(en.discovery.importNextHint);

    // b is still new, so the operator can go back for it
    await click(button(en.discovery.reviewRemaining.replace('{{count}}', '2')));
    expect(currentStep()).toBe(en.discovery.steps.review);
  });

  describe('site pre-assessment (REV-98)', () => {
    const assessedAt = '2026-09-28T10:00:00.000Z';
    const assessed = (
      verdict: 'good' | 'maybe' | 'poor',
      badSigns: string[],
      extra: Record<string, unknown> = {},
    ) => ({
      outcome: 'assessed' as const,
      verdict,
      verdictReason: verdict === 'good' ? 'simple_with_signs' : 'simple_few_signs',
      signScore: 3,
      simple: true,
      badSigns,
      complexitySigns: [],
      internalPages: 1,
      finalUrl: 'https://x.example/',
      httpStatus: 200,
      responseMs: 400,
      htmlBytes: 9000,
      assessedAt,
      ...extra,
    });
    const assessedCandidates = () =>
      [
        {
          ...candidate('poor', 'new'),
          assessment: assessed('poor', ['no_title'], {
            simple: false,
            complexitySigns: ['ecommerce'],
            verdictReason: 'complex_few_signs',
            signScore: 1,
            signScoreNeeded: 3,
          }),
        },
        {
          ...candidate('fail', 'new'),
          assessment: {
            outcome: 'failed' as const,
            failure: 'http_error' as const,
            httpStatus: 503,
            assessedAt,
          },
        },
        {
          ...candidate('good', 'new'),
          assessment: assessed('good', ['no_viewport', 'stale_copyright'], { copyrightYear: 2014 }),
        },
        candidate('none', 'new'),
      ] as IDiscoveryCandidate[];
    const rowNames = () =>
      [...document.body.querySelectorAll('[data-testid="discovery-candidate"]')].map(
        (row) =>
          row.querySelector('p, span.MuiTypography-body2, .MuiTypography-body2')?.textContent,
      );
    const checked = (name: string) =>
      document.body.querySelector<HTMLInputElement>(`input[aria-label="Business ${name}"]`)
        ?.checked;
    const filterChip = (bucket: string) =>
      document.body.querySelector<HTMLElement>(`[data-testid="assessment-filter-${bucket}"]`);

    it('shows each verdict with its signs, best first, and leaves poor candidates unselected', async () => {
      await mountWithJob(completed(assessedCandidates()));
      const a = en.discovery.assessment;

      expect(rowNames()).toEqual([
        'Business good',
        'Business fail',
        'Business none',
        'Business poor',
      ]);
      expect(page()).toContain(a.verdict.good);
      expect(page()).toContain(
        `${a.simple} · ${a.badSign.no_viewport} · ${a.badSign.stale_copyright.replace('{{year}}', '2014')}`,
      );
      expect(page()).toContain(`${a.complexitySign.ecommerce} · ${a.badSign.no_title}`);
      // The argument for the poor verdict
      expect(page()).toContain(
        a.verdictReason.complex_few_signs.replace('{{score}}', '1').replace('{{needed}}', '3'),
      );
      expect(page()).toContain(a.verdictReason.simple_with_signs.replace('{{score}}', '3'));
      expect(page()).toContain(a.scoring);
      // A failed check says so and why, never a verdict
      expect(page()).toContain(a.verdict.failed);
      expect(page()).toContain(a.failure.http_error.replace('{{status}}', '503'));
      expect(page()).toContain(a.hint);

      expect(checked('good')).toBe(true);
      expect(checked('fail')).toBe(true);
      expect(checked('none')).toBe(true);
      expect(checked('poor')).toBe(false);
    });

    it('keeps search order when best-first is off', async () => {
      useDiscoveryStore.setState({ sortByAssessment: false });
      await mountWithJob(completed(assessedCandidates()));
      expect(rowNames()).toEqual([
        'Business poor',
        'Business fail',
        'Business good',
        'Business none',
      ]);
    });

    it('filters by verdict and imports only the listed rows', async () => {
      await mountWithJob(completed(assessedCandidates()));
      const importSpy = vi
        .spyOn(apiClient, 'importDiscoveryCandidates')
        .mockResolvedValue({ imported: 1, results: [] });

      expect(filterChip('maybe')).toBeNull();
      await click(filterChip('good')!);
      expect(useDiscoveryStore.getState().assessmentFilter).toBe('good');
      expect(filterChip('good')?.getAttribute('aria-pressed')).toBe('true');
      expect(rowNames()).toEqual(['Business good']);

      await click(button(en.discovery.import.replace('{{selected}}', '1')));
      expect(importSpy).toHaveBeenCalledWith('disc-1', ['good']);
    });

    it('shows no verdict filter for a search from before REV-98', async () => {
      await mountWithJob(completed([candidate('a', 'new')]));
      expect(page()).not.toContain(en.discovery.assessment.filterLabel);
      expect(document.body.querySelector('[data-testid="assessment-verdict"]')).toBeNull();
    });
  });

  it('the import summary mentions candidates refused for the contact right (REV-228)', async () => {
    await mountWithJob(completed([candidate('a', 'existing_lead')]));
    act(() =>
      useDiscoveryStore.getState().setImportResult('disc-1', {
        imported: 0,
        results: [
          { externalId: 'a', outcome: 'right_held', until: '2026-12-31T00:00:00.000Z' },
          { externalId: 'b', outcome: 'opted_out' },
        ],
      }),
    );
    await flush();
    expect(page()).toContain(en.discovery.importUnavailable.replace('{{count}}', '2'));
    expect(page()).not.toContain(en.discovery.importSkipped.replace('{{skipped}}', '2'));
  });

  it('closes from the Import step with Done and reopens on it', async () => {
    await mountWithJob(completed([candidate('a', 'existing_lead')]));
    act(() => useDiscoveryStore.getState().setImportResult('disc-1', { imported: 0, results: [] }));
    await flush();
    expect(currentStep()).toBe(en.discovery.steps.import);
    // Nothing left to import, so there is no way back to Review
    expect(button(en.discovery.reviewRemaining.replace('{{count}}', '0'))).toBeUndefined();

    await click(button(en.discovery.done));
    expect(useDiscoveryStore.getState().isOpen).toBe(false);
    act(() => useDiscoveryStore.getState().open());
    await flush();
    expect(currentStep()).toBe(en.discovery.steps.import);
  });

  describe('search again, skipping checked businesses (REV-107)', () => {
    const searchAgainButton = () => button(en.discovery.searchAgain);

    it('starts the same search without the offered businesses and moves to its Review step', async () => {
      await mountWithJob(
        completed([candidate('a', 'new'), candidate('b', 'new'), candidate('c', 'existing_lead')]),
      );
      const start = vi
        .spyOn(apiClient, 'startDiscovery')
        .mockResolvedValue({ jobId: 'disc-2' } as never);

      await click(searchAgainButton());

      expect(start).toHaveBeenCalledWith({ ...params, excludeDomains: ['a.example', 'b.example'] });
      expect(useDiscoveryStore.getState().activeJobId).toBe('disc-2');
      expect(currentStep()).toBe(en.discovery.steps.review);
    });

    it('is offered on the Import step too', async () => {
      await mountWithJob(completed([candidate('a', 'new')]));
      act(() =>
        useDiscoveryStore.getState().setImportResult('disc-1', { imported: 0, results: [] }),
      );
      await flush();
      expect(currentStep()).toBe(en.discovery.steps.import);
      expect(searchAgainButton()).toBeDefined();
    });

    it('shows why the search could not start and stays on the step', async () => {
      await mountWithJob(completed([candidate('a', 'new')]));
      vi.spyOn(apiClient, 'startDiscovery').mockRejectedValue(new Error('Queue unavailable'));

      await click(searchAgainButton());

      expect(page()).toContain('Queue unavailable');
      expect(useDiscoveryStore.getState().activeJobId).toBe('disc-1');
    });

    it('is not offered when the provider ran out before the limit was filled', async () => {
      const exhausted = completed([candidate('a', 'new')]);
      await mountWithJob({ ...exhausted, result: { ...exhausted.result!, exhausted: true } });
      expect(searchAgainButton()).toBeUndefined();
    });

    it('is not offered when every business was already a lead', async () => {
      await mountWithJob(completed([candidate('a', 'existing_lead')]));
      expect(searchAgainButton()).toBeUndefined();
    });

    it('says how many businesses it skipped as already checked', async () => {
      const status = completed([candidate('d', 'new')]);
      await mountWithJob({ ...status, result: { ...status.result!, skippedChecked: 4 } });
      expect(document.body.querySelector('[data-testid="skipped-checked"]')?.textContent).toBe(
        en.discovery.skippedChecked.replace('{{count}}', '4'),
      );
    });
  });

  it('tells the operator when a search found nothing new', async () => {
    await mountWithJob(completed([candidate('a', 'existing_lead')]));
    expect(page()).toContain(en.discovery.nothingNewHint);
  });

  it('shows a failed search on the Review step and changes it with the old parameters', async () => {
    await mountWithJob(jobStatus('failed', null, 'Overpass timed out'));
    expect(currentStep()).toBe(en.discovery.steps.review);
    expect(page()).toContain(en.discovery.states.failed);
    expect(page()).toContain('Overpass timed out');
    expect(button(en.discovery.runInBackground)).toBeUndefined();

    await click(button(en.discovery.changeSearch));
    expect(useDiscoveryStore.getState().activeJobId).toBeNull();
    expect(currentStep()).toBe(en.discovery.steps.where);
    expect(locationInput()?.value).toBe('Vilnius');
    expect(page()).toContain(en.discovery.keywordLabel);
    const keyword = [...document.body.querySelectorAll<HTMLInputElement>('input')].find(
      (i) => i.value === 'orthodontist',
    );
    expect(keyword).toBeDefined();
  });

  it('shows a legacy search that imported automatically', async () => {
    await mountWithJob(jobStatus('completed', { created: 3 } as never));
    expect(page()).toContain(en.discovery.legacyResult);
    expect(button(en.discovery.changeSearch)).toBeDefined();
  });

  it('shows a status request error with a way back to the form', async () => {
    await mountWithJob(new Error('network down'));
    expect(page()).toContain('network down');
    await click(button(en.discovery.changeSearch));
    expect(currentStep()).toBe(en.discovery.steps.where);
  });

  it('dims a candidate another studio holds, disables its checkbox and keeps it out of select all and import (REV-228)', async () => {
    const until = '2026-12-31T00:00:00.000Z';
    await mountWithJob(
      completed([
        candidate('free', 'new'),
        { ...candidate('held', 'new'), unavailable: { reason: 'held', until } },
        { ...candidate('cool', 'new'), unavailable: { reason: 'cooldown', until } },
        { ...candidate('out', 'new'), unavailable: { reason: 'opted_out' } },
      ]),
    );
    const rows = [...document.body.querySelectorAll('[data-testid="discovery-candidate"]')];
    const row = (name: string) => rows.find((r) => r.textContent?.includes(name))!;
    const checkbox = (name: string) =>
      row(name).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const date = formatDate(until, 'en', DATE_FORMAT);

    expect(row('Business held').textContent).toContain(
      en.discovery.unavailable.held.replace('{{date}}', date),
    );
    expect(row('Business cool').textContent).toContain(
      en.discovery.unavailable.cooldown.replace('{{date}}', date),
    );
    expect(row('Business out').textContent).toContain(en.discovery.unavailable.opted_out);
    for (const name of ['held', 'cool', 'out']) {
      expect(checkbox(`Business ${name}`).disabled).toBe(true);
      expect(checkbox(`Business ${name}`).checked).toBe(false);
    }
    expect(checkbox('Business free').disabled).toBe(false);
    expect(checkbox('Business free').checked).toBe(true);

    // Select all picks the available row only; clicking an unavailable row selects nothing
    const selectAll = [...document.body.querySelectorAll('label')]
      .find((l) => l.textContent === en.discovery.selectAll)!
      .querySelector<HTMLInputElement>('input')!;
    await click(selectAll);
    await click(selectAll);
    expect(checkbox('Business free').checked).toBe(true);
    await click(row('Business held') as HTMLElement);
    for (const name of ['held', 'cool', 'out'])
      expect(checkbox(`Business ${name}`).checked).toBe(false);
    expect(button(en.discovery.import.replace('{{selected}}', '1'))).toBeDefined();
  });
});
