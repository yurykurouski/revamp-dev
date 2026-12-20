/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect } from 'vitest';
import React from 'react';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { KanbanCard } from '../kanban/KanbanCard.js';
import { makeLead, useMountHarness } from './renderHelpers.js';

// REV-124: a standards lead has no MVP to regenerate
describe('KanbanCard Regenerate MVP (REV-124)', () => {
  const h = useMountHarness();
  const regenerate = () => h.buttonByName(en.regenerate.action);

  it('is offered for a redesign lead', async () => {
    const lead = makeLead('r1', { status: 'NEEDS_APPROVAL', auditId: 'a1' });
    await h.mount(React.createElement(KanbanCard, { lead, stage: 'review' as never }));
    expect(regenerate()).toBeTruthy();
  });

  it('is hidden for a lead with a standards offer', async () => {
    const lead = makeLead('c1', {
      status: 'NEEDS_APPROVAL',
      auditId: 'a1',
      offer: { kind: 'standards', reasons: [], decidedAt: '2026-12-20T10:00:00.000Z' },
    });
    await h.mount(React.createElement(KanbanCard, { lead, stage: 'review' as never }));
    expect(regenerate()).toBeUndefined();
  });
});
