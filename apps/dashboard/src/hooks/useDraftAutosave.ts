import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { canApproveOutreach } from '@revamp/validation';
import { apiClient, type ILeadItem } from '../api/client.js';
import { LEADS_QUERY_KEY } from './useLeads.js';
import { usePermissions } from './usePermissions.js';
import type { EmailDraft } from './useEmailDraft.js';
import { logClientError } from '../utils/logger.js';

/** A save starts this long after the last edit (REV-196) */
export const DRAFT_AUTOSAVE_MS = 1000;

export type DraftSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

interface DraftValues {
  subject: string;
  preheader: string;
  body: string;
}

const same = (a: DraftValues, b: DraftValues) =>
  a.subject === b.subject && a.preheader === b.preheader && a.body === b.body;

/**
 * Saves the operator's draft on the lead (REV-196) so leaving the review and coming back shows it again.
 * It saves only after the operator edited a field and only when the fields differ from the last saved or restored
 * value, so opening a lead never writes the untouched default. The save waits `DRAFT_AUTOSAVE_MS` after the last edit,
 * and a pending save is flushed when the review unmounts. It runs only for a role that may write and only while the
 * lead awaits approval. It saves the template text with its `{{variables}}`; approval and the test send still use what
 * the editor shows. An error shows "not saved" and the next edit tries again.
 */
export function useDraftAutosave(lead: ILeadItem, draft: EmailDraft): DraftSaveStatus {
  const queryClient = useQueryClient();
  const { canWrite } = usePermissions();
  const enabled = canWrite && canApproveOutreach(lead.status);
  const { subject, preheader, body, editCount } = draft;
  const current: DraftValues = { subject, preheader, body };

  const restored = lead.outreachDraft;
  const baseline = useRef<DraftValues | null>(
    restored
      ? { subject: restored.subject, preheader: restored.preheader ?? '', body: restored.body }
      : null,
  );
  const [status, setStatus] = useState<DraftSaveStatus>(restored ? 'saved' : 'idle');
  const latest = useRef({ current, enabled, leadId: lead.id, edited: false });
  latest.current = { current, enabled, leadId: lead.id, edited: editCount > 0 };
  const saving = useRef(false);
  const mounted = useRef(true);

  const dirty = enabled && editCount > 0 && !(baseline.current && same(baseline.current, current));

  const save = async (values: DraftValues) => {
    const leadId = latest.current.leadId;
    saving.current = true;
    if (mounted.current) setStatus('saving');
    try {
      const saved = await apiClient.saveOutreachDraft(leadId, {
        subject: values.subject,
        ...(values.preheader ? { preheader: values.preheader } : {}),
        body: values.body,
      });
      baseline.current = values;
      queryClient.setQueriesData<unknown>({ queryKey: LEADS_QUERY_KEY }, (old: unknown) => {
        const list = old as { leads?: ILeadItem[] } | undefined;
        if (!list?.leads) return old;
        return {
          ...list,
          leads: list.leads.map((l) =>
            l.id === leadId
              ? {
                  ...l,
                  outreachDraft: {
                    subject: values.subject,
                    ...(values.preheader ? { preheader: values.preheader } : {}),
                    body: values.body,
                    savedAt: saved.savedAt as string,
                  },
                }
              : l,
          ),
        };
      });
      if (mounted.current) setStatus('saved');
    } catch (error) {
      logClientError(
        'request',
        'The draft was not saved',
        { method: 'PUT', route: '/outreach/:id/draft' },
        error,
      );
      if (mounted.current) setStatus('error');
    } finally {
      saving.current = false;
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  // One timer per edit: it restarts on every change and waits while an earlier save is still running
  useEffect(() => {
    if (!dirty || status === 'saving') return;
    const timer = setTimeout(() => {
      if (!saving.current) void saveRef.current(latest.current.current);
    }, DRAFT_AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [dirty, subject, preheader, body, status]);

  // Leaving the review (or the email step unmounting) flushes an edit that has not been saved yet
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const { current: values, enabled: stillEnabled, edited } = latest.current;
      const pending =
        stillEnabled && edited && !(baseline.current && same(baseline.current, values));
      if (pending && !saving.current) void saveRef.current(values);
    };
  }, []);

  return status;
}
