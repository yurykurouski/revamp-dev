import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDiscoveryStore } from '../store/useDiscoveryStore.js';
import {
  DEFAULT_DISCOVERY_FORM,
  DISCOVERY_STEPS,
  DiscoveryFormValues,
  detectLocation,
  discoveryFormFromParams,
  discoveryStep,
  isDiscoveryFinished,
  LocationDetectError,
  searchAgainInput,
  useDiscoveryStatusQuery,
  useStartDiscoveryMutation,
  validateDiscoveryForm,
} from './useDiscovery.js';

/**
 * The discovery drawer's flow (REV-78, REV-247): the search form and its validation, starting a search,
 * location detection, the job's status and step, "Search again" (REV-107) and closing. The drawer only
 * renders what this returns. The step follows the store, so closing the drawer mid-search and reopening it
 * lands on the same step while the search keeps running in the background (REV-40, REV-41).
 */
export function useDiscoverySearch() {
  const {
    isOpen,
    close: closeDrawer,
    activeJobId,
    importResult,
    setActiveJob,
    markResultsSeen,
    backToReview,
    startNewSearch,
  } = useDiscoveryStore();
  const startMutation = useStartDiscoveryMutation();
  const statusQuery = useDiscoveryStatusQuery(activeJobId);
  const { t, i18n } = useTranslation();

  // Kept while the drawer is closed, so a half-typed search survives
  const [form, setForm] = useState<DiscoveryFormValues>(DEFAULT_DISCOVERY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [isDetecting, setIsDetecting] = useState(false);
  const [searchAgainError, setSearchAgainError] = useState<string | null>(null);

  const status = statusQuery.data;
  const finished = isDiscoveryFinished(status);
  const step = discoveryStep({ activeJobId, importResult });
  const stepIndex = DISCOVERY_STEPS.indexOf(step);

  // Seeing the outcome here clears the header indicator (REV-40)
  const outcomeShown = isOpen && Boolean(activeJobId) && (finished || statusQuery.isError);
  useEffect(() => {
    if (outcomeShown) markResultsSeen();
  }, [outcomeShown, markResultsSeen]);

  /**
   * Drops focus before closing: the drawer's root turns aria-hidden while it slides out, and focus left
   * inside it makes Chrome block that and warn. MUI hands focus back to the opener once it has closed.
   */
  const close = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    closeDrawer();
  };

  const setField = <K extends keyof DiscoveryFormValues>(key: K, value: DiscoveryFormValues[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const validation = validateDiscoveryForm({
      provider: form.provider,
      niche: form.niche,
      location: form.location,
      keyword: form.keyword.trim() || undefined,
      // Empty falls back to the schema default; anything non-numeric fails validation as NaN
      limit: form.limit.trim() === '' ? undefined : Number(form.limit),
    });
    if (!validation.success) {
      setFormError(t(validation.errorKey));
      return;
    }

    try {
      const { jobId } = await startMutation.mutateAsync(validation.data);
      setActiveJob(jobId);
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : t('discovery.errors.submitFailed'));
    }
  };

  const detectFormLocation = async () => {
    setFormError(null);
    setIsDetecting(true);
    try {
      setField('location', await detectLocation(i18n.language));
    } catch (err: unknown) {
      setFormError(
        t(err instanceof LocationDetectError ? err.errorKey : 'discovery.errors.geoLookupFailed'),
      );
    } finally {
      setIsDetecting(false);
    }
  };

  /** Back to Where, starting from the finished search's parameters */
  const changeSearch = () => {
    if (status) setForm(discoveryFormFromParams(status.params));
    setFormError(null);
    setSearchAgainError(null);
    startNewSearch();
  };

  /** The same search again without the businesses already checked (REV-107); stays on the step until it starts */
  const againInput = status && isDiscoveryFinished(status) ? searchAgainInput(status) : null;
  const searchAgain = async () => {
    if (!againInput) return;
    setSearchAgainError(null);
    try {
      const { jobId } = await startMutation.mutateAsync(againInput);
      setActiveJob(jobId);
    } catch (err: unknown) {
      setSearchAgainError(err instanceof Error ? err.message : t('discovery.errors.submitFailed'));
    }
  };

  return {
    isOpen,
    close,
    activeJobId,
    importResult,
    backToReview,
    status,
    statusFailed: statusQuery.isError,
    statusError: statusQuery.error,
    finished,
    step,
    stepIndex,
    form,
    formError,
    setField,
    submit,
    isDetecting,
    detectLocation: detectFormLocation,
    changeSearch,
    againInput,
    searchAgain,
    searchAgainError,
    isStarting: startMutation.isPending,
  };
}

export type DiscoverySearch = ReturnType<typeof useDiscoverySearch>;
