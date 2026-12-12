import { useEffect, useMemo, useState } from 'react';
import type { IDiscoveryJobResult } from '@revamp/shared-types';
import { useTranslation } from 'react-i18next';
import {
  countCandidates,
  importableIds,
  pruneSelection,
  useImportDiscoveryMutation,
  visibleCandidates,
} from './useDiscovery.js';
import { useDiscoveryStore } from '../store/useDiscoveryStore.js';
import { useOpenLead } from './useOpenLead.js';
import {
  countAssessments,
  defaultSelection,
  filterByAssessment,
  hasAssessments,
  sortByAssessment,
} from '../utils/siteAssessment.js';

/**
 * The Review step's flow (REV-78, REV-247): which candidates are listed, which are selected, the import
 * and opening an existing lead. Selection and the "show" toggles are local; the assessment filter and
 * sort live in the discovery store (REV-98).
 */
export function useDiscoverySelection({
  jobId,
  candidates,
}: {
  jobId: string;
  candidates: IDiscoveryJobResult['candidates'];
}) {
  const { t } = useTranslation();
  const importMutation = useImportDiscoveryMutation(jobId);
  const closeDiscovery = useDiscoveryStore((s) => s.close);
  const setImportResult = useDiscoveryStore((s) => s.setImportResult);
  const assessmentFilter = useDiscoveryStore((s) => s.assessmentFilter);
  const setAssessmentFilter = useDiscoveryStore((s) => s.setAssessmentFilter);
  const sortBest = useDiscoveryStore((s) => s.sortByAssessment);
  const setSortBest = useDiscoveryStore((s) => s.setSortByAssessment);
  const openLeadById = useOpenLead();

  const counts = useMemo(() => countCandidates(candidates), [candidates]);
  const assessed = hasAssessments(candidates);
  const assessmentCounts = useMemo(() => countAssessments(candidates), [candidates]);

  // New businesses start selected unless rated poor; imported ones drop out as polling marks them existing_lead
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(defaultSelection(candidates)),
  );
  const [showExisting, setShowExisting] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const rows = useMemo(() => {
    const visible = filterByAssessment(
      visibleCandidates(candidates, { showExisting, showSkipped }),
      assessmentFilter,
    );
    return sortBest ? sortByAssessment(visible) : visible;
  }, [candidates, showExisting, showSkipped, assessmentFilter, sortBest]);

  // Only listed rows stay selected, so a filter never imports businesses the operator can't see
  useEffect(() => {
    setSelected((current) => pruneSelection(current, rows));
  }, [rows]);

  const importable = importableIds(rows);
  const allSelected = importable.length > 0 && importable.every((id) => selected.has(id));

  const toggle = (externalId: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(externalId)) next.delete(externalId);
      else next.add(externalId);
      return next;
    });

  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(importable));

  const importSelected = async () => {
    setImportError(null);
    try {
      // The store moves the drawer to the Import step
      setImportResult(jobId, await importMutation.mutateAsync([...selected]));
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : t('discovery.errors.importFailed'));
    }
  };

  const openLead = (leadId: string) => {
    closeDiscovery();
    openLeadById(leadId);
  };

  return {
    rows,
    counts,
    assessmentCounts,
    assessed,
    selected,
    toggle,
    toggleAll,
    allSelected,
    importable,
    showExisting,
    setShowExisting,
    showSkipped,
    setShowSkipped,
    assessmentFilter,
    setAssessmentFilter,
    sortBest,
    setSortBest,
    importSelected,
    importError,
    isImporting: importMutation.isPending,
    openLead,
  };
}
