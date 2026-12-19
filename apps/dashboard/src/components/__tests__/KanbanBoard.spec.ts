/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React, { act } from 'react';
import type { ILlmProvidersResponse } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { apiClient, type ILeadItem } from '../../api/client.js';
import { useLlmChoiceStore } from '../../store/useLlmChoiceStore.js';
import { ROUTES } from '../../routes/paths.js';
import { KanbanBoard } from '../KanbanBoard.js';
import { makeLead, useMountHarness } from './renderHelpers.js';

const COLUMN_ORDER = [
  'queued',
  'needs_approval',
  'scheduled',
  'sent',
  'opened',
  'clicked',
  'engaged',
  'rejected',
] as const;

const leads: ILeadItem[] = [
  makeLead('queued', { status: 'QUEUED' }),
  makeLead('auditing', { status: 'AUDITING' }),
  makeLead('failed', { status: 'AUDIT_FAILED', auditError: 'Site refused the crawler' }),
  makeLead('audited', { status: 'AUDITED', auditId: 'audit-audited' }),
  makeLead('review', {
    status: 'NEEDS_APPROVAL',
    auditId: 'audit-review',
    totalScore: 41,
    city: 'Warsaw',
    previewUrl: 'about:blank#mvp-review',
  }),
  makeLead('sent', { status: 'SENT', previewUrl: 'about:blank#mvp-sent' }),
  makeLead('rejected', { status: 'REJECTED' }),
  makeLead('unsub', { status: 'UNSUBSCRIBED' }),
  // A status this dashboard does not know belongs to no column
  makeLead('weird', { status: 'FROM_A_NEWER_API' as never }),
];

const providers: ILlmProvidersResponse = { workersOnline: true, providers: [] };

describe('KanbanBoard (REV-69)', () => {
  const h = useMountHarness();

  beforeEach(() => {
    act(() => useLlmChoiceStore.getState().resetToDefault());
    vi.spyOn(apiClient, 'getLlmProviders').mockResolvedValue(providers);
  });

  const board = (items = leads) => React.createElement(KanbanBoard, { leads: items });
  const columns = () =>
    [...document.body.querySelector('[data-testid="kanban-board"]')!.children] as HTMLElement[];
  const column = (stage: (typeof COLUMN_ORDER)[number]) => columns()[COLUMN_ORDER.indexOf(stage)]!;
  const cardNames = (stage: (typeof COLUMN_ORDER)[number]) =>
    [...column(stage).querySelectorAll('a')]
      .map((a) => a.textContent)
      .filter((name) => name?.startsWith('Clinic'));
  const link = (name: string) =>
    [...document.body.querySelectorAll('a')].find((a) => a.textContent === name);

  describe('columns', () => {
    it('draws the eight stage columns in pipeline order with their titles', async () => {
      await h.mount(board());
      expect(columns()).toHaveLength(8);
      expect(
        columns().map((col) => col.querySelector('h6, .MuiTypography-subtitle2')?.textContent),
      ).toEqual(COLUMN_ORDER.map((stage) => en.kanban.columns[stage]));
    });

    it("puts each lead in its status' column, in the order the leads came", async () => {
      await h.mount(board());
      expect(cardNames('queued')).toEqual([
        'Clinic queued',
        'Clinic auditing',
        'Clinic failed',
        'Clinic audited',
      ]);
      expect(cardNames('needs_approval')).toEqual(['Clinic review']);
      expect(cardNames('sent')).toEqual(['Clinic sent']);
      expect(cardNames('rejected')).toEqual(['Clinic rejected', 'Clinic unsub']);
    });

    it('shows each lead once and drops one with an unknown status', async () => {
      await h.mount(board());
      const names = COLUMN_ORDER.flatMap(cardNames);
      expect(names).toHaveLength(8);
      expect(names).not.toContain('Clinic weird');
      expect(document.body.textContent).not.toContain('Clinic weird');
    });

    it('counts the leads of each column and marks an empty one', async () => {
      await h.mount(board());
      const counts = columns().map((col) => col.querySelector('.MuiChip-root')?.textContent);
      expect(counts).toEqual(['4', '1', '0', '1', '0', '0', '0', '2']);
      for (const stage of ['scheduled', 'opened', 'clicked', 'engaged'] as const) {
        expect(column(stage).textContent).toContain(en.kanban.empty);
      }
      expect(column('queued').textContent).not.toContain(en.kanban.empty);
    });

    it('draws every column empty for no leads', async () => {
      await h.mount(board([]));
      expect(columns()).toHaveLength(8);
      expect(document.body.textContent?.split(en.kanban.empty).length).toBe(9);
    });
  });

  describe('a card', () => {
    it('shows the lead, its domain, niche, city and score', async () => {
      await h.mount(board());
      const text = column('needs_approval').textContent!;
      expect(text).toContain('Clinic review');
      expect(text).toContain('review.example');
      expect(text).toContain(en.niches.dental);
      expect(text).toContain('Warsaw');
      expect(text).toContain('41/100');
    });

    it('shows what each status of the first column is doing', async () => {
      await h.mount(board());
      const text = column('queued').textContent!;
      expect(text).toContain(en.kanban.queued);
      expect(text).toContain(en.kanban.auditing);
      expect(text).toContain(en.auditFailure.chip);
      expect(h.buttonByText(en.kanban.generateMvp)).toBeDefined();
    });

    it('gives the audit failure reason as the chip tooltip', async () => {
      await h.mount(board());
      const chip = [...column('queued').querySelectorAll('.MuiChip-root')].find(
        (c) => c.textContent === en.auditFailure.chip,
      );
      expect(chip!.getAttribute('aria-label')).toBe('Site refused the crawler');
    });

    it('offers Retry and Reject on a failed audit, HITL Review on a lead awaiting review', async () => {
      await h.mount(board());
      expect(h.buttonByText(en.auditFailure.retry)).toBeDefined();
      expect(h.buttonByName(en.auditFailure.reject)).toBeDefined();
      expect(column('needs_approval').textContent).toContain(en.kanban.hitlReview);
      expect(h.buttonByName(en.regenerate.action)).toBeDefined();
    });

    it('shows the rejected chip and the Open MVP link of a sent lead', async () => {
      await h.mount(board());
      expect(column('rejected').textContent).toContain(en.kanban.rejected);
      const open = [...column('sent').querySelectorAll('a')].find(
        (a) => a.textContent === en.kanban.openMvp,
      );
      expect(open!.getAttribute('href')).toContain('about:blank#mvp-sent');
      // A lead awaiting review opens its MVP in the review, not from the card
      expect(column('needs_approval').textContent).not.toContain(en.kanban.openMvp);
    });

    it('flags an MVP that lost critical business data, and a failed generation', async () => {
      await h.mount(
        board([
          makeLead('gaps', {
            status: 'NEEDS_APPROVAL',
            completeness: {
              status: 'verified',
              hasCriticalIssues: true,
              criticalIssues: ['phone'],
            },
          }),
          makeLead('broken', { status: 'AUDITED', generationError: 'Model refused' }),
        ]),
      );
      const chip = (label: string) =>
        [...document.body.querySelectorAll('.MuiChip-root')].find((c) => c.textContent === label);
      expect(chip(en.completeness.kanbanChip)!.getAttribute('aria-label')).toBe(
        en.completeness.kanbanTooltip.replace('{{fields}}', en.completeness.fields.phone),
      );
      expect(chip(en.kanban.generationFailed)!.getAttribute('aria-label')).toBe('Model refused');
    });
  });

  describe('opening a lead', () => {
    it("the lead's name opens /leads/<id> and remembers the board's path", async () => {
      await h.mount(board(), { path: ROUTES.queue });
      expect(h.leadRoute()).toBeNull();
      await h.click(link('Clinic sent'));
      expect(h.leadRoute()).toBe(`sent|${ROUTES.queue}`);
    });

    it('HITL Review opens the lead awaiting review', async () => {
      await h.mount(board(), { path: ROUTES.queue });
      await h.click(h.buttonByText(en.kanban.hitlReview));
      expect(h.leadRoute()).toBe(`review|${ROUTES.queue}`);
    });

    it('Generate MVP on an audited card opens its dialog, not the lead', async () => {
      await h.mount(board(), { path: ROUTES.queue });
      await h.click(h.buttonByText(en.kanban.generateMvp));
      expect(h.dialog()?.textContent).toContain(en.generate.confirmTitle);
      expect(h.dialog()?.textContent).toContain('Clinic audited');
      expect(h.leadRoute()).toBeNull();
    });

    it('Retry audit and Reject on a failed card act without opening the lead', async () => {
      vi.spyOn(apiClient, 'retryAudit').mockResolvedValue({ success: true, status: 'QUEUED' });
      await h.mount(board(), { path: ROUTES.queue });
      await h.click(h.buttonByText(en.auditFailure.retry));
      expect(apiClient.retryAudit).toHaveBeenCalledWith('failed');
      await h.click(h.buttonByName(en.auditFailure.reject));
      expect(h.dialog()?.textContent).toContain(en.auditFailure.rejectTitle);
      expect(h.leadRoute()).toBeNull();
    });

    it('Regenerate MVP on a card opens its dialog, not the lead', async () => {
      await h.mount(board(), { path: ROUTES.queue });
      await h.click(h.buttonByName(en.regenerate.action));
      expect(h.dialog()?.textContent).toContain(en.regenerate.confirmTitle);
      expect(h.leadRoute()).toBeNull();
    });
  });
});
