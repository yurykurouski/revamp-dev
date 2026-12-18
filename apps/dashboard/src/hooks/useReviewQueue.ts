import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useLeadsQuery } from './useLeads.js';
import { useOpenLead } from './useOpenLead.js';
import { useShortcuts } from './useShortcuts.js';
import type { ReviewDecision } from '../components/leadReview/LeadReview.js';
import {
  countLeadsByBucket,
  leadBucket,
  matchesBucket,
  type LeadBucket,
} from '../utils/leadStages.js';
import {
  activeFilterCount,
  DEFAULT_QUEUE_BUCKET,
  filterQueue,
  isLeadBucket,
  keepSelectedLead,
  NO_QUEUE_FILTERS,
  queueStatusOptions,
  resolveSelection,
  scoreBandOptions,
  sortQueue,
  stepSelection,
  type QueueFilters,
} from '../utils/reviewQueue.js';

/**
 * The review queue's flow (REV-79, REV-247): the bucket and selected lead kept in the URL, the bucket's
 * sorted and filtered list, the selected lead that stays put while a worker moves it (REV-86), J / K / Enter
 * and the notice after a decision. The page only renders what this returns.
 */
export function useReviewQueue() {
  const { t } = useTranslation();
  const openLead = useOpenLead();
  const [searchParams, setSearchParams] = useSearchParams();
  const { pathname } = useLocation();
  const { data, isLoading, isError, dataUpdatedAt } = useLeadsQuery();
  const [notice, setNotice] = useState<string | null>(null);

  const allLeads = useMemo(() => data?.leads ?? [], [data]);
  const counts = useMemo(() => countLeadsByBucket(allLeads), [allLeads]);

  const requestedLead = searchParams.get('lead');
  const bucketParam = searchParams.get('bucket');
  // A link to a lead without a bucket opens the bucket the lead is in
  const linkedLeadBucket = requestedLead
    ? leadBucket(allLeads.find((l) => l.id === requestedLead)?.status ?? '')
    : undefined;
  const bucket: LeadBucket = isLeadBucket(bucketParam)
    ? bucketParam
    : (linkedLeadBucket ?? DEFAULT_QUEUE_BUCKET);

  // The list as last shown, to find the lead that followed one that just left it
  const shownIds = useRef<string[]>([]);
  // The lead the operator approved or rejected: it may leave the list, unlike one a worker moved on
  const [decidedId, setDecidedId] = useState<string | null>(null);
  const sortedBucketLeads = useMemo(
    () =>
      sortQueue(
        allLeads.filter((lead) => matchesBucket(lead.status, bucket)),
        bucket,
      ),
    [allLeads, bucket],
  );
  // The selected lead stays in its bucket's list while a worker moves it elsewhere (REV-86)
  const bucketLeads = keepSelectedLead(
    sortedBucketLeads,
    allLeads,
    requestedLead,
    shownIds.current,
    decidedId,
    bucket,
  );

  // Filters belong to the bucket they were set in: a new bucket, by tab or by URL, starts unfiltered
  const [filterState, setFilterState] = useState<{ bucket: LeadBucket; filters: QueueFilters }>({
    bucket,
    filters: NO_QUEUE_FILTERS,
  });
  if (filterState.bucket !== bucket) setFilterState({ bucket, filters: NO_QUEUE_FILTERS });
  const filters = filterState.bucket === bucket ? filterState.filters : NO_QUEUE_FILTERS;
  const filtering = activeFilterCount(filters) > 0;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const updateFilters = (next: Partial<QueueFilters>) =>
    setFilterState({ bucket, filters: { ...filters, ...next } });

  const statusOptions = useMemo(
    () => queueStatusOptions(bucketLeads, filters.statuses),
    [bucketLeads, filters.statuses],
  );
  const bandOptions = useMemo(() => scoreBandOptions(bucketLeads), [bucketLeads]);
  const leads = useMemo(() => filterQueue(bucketLeads, filters), [bucketLeads, filters]);
  const ids = useMemo(() => leads.map((lead) => lead.id), [leads]);

  const selectedId = data ? resolveSelection(ids, requestedLead, shownIds.current) : requestedLead;
  const selectedLead = leads.find((lead) => lead.id === selectedId);

  useEffect(() => {
    if (data) shownIds.current = ids;
  }, [data, ids]);

  const setQuery = useCallback(
    (next: { bucket?: LeadBucket; lead?: string | null }) => {
      // REV-292: BrowserRouter applies a navigation in a transition, so for a moment the queue is still rendered
      // after the browser moved on (a rail click). Writing the query then would replace the new page with the queue.
      if (typeof window !== 'undefined' && window.location.pathname !== pathname) return;
      setSearchParams(
        (current) => {
          const params = new URLSearchParams(current);
          if (next.bucket) params.set('bucket', next.bucket);
          if (next.lead === null) params.delete('lead');
          else if (next.lead) params.set('lead', next.lead);
          return params;
        },
        { replace: true },
      );
    },
    [setSearchParams, pathname],
  );

  // Keep the URL on the bucket and lead actually shown, so a reload and Back return to them. The bucket
  // is pinned too: otherwise an approved lead would take the page along to its new bucket.
  useEffect(() => {
    if (data && (selectedId !== requestedLead || bucketParam !== bucket))
      setQuery({ bucket, lead: selectedId });
  }, [data, selectedId, requestedLead, bucketParam, bucket, setQuery]);

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const items = listRef.current?.querySelectorAll<HTMLElement>('[data-queue-item]') ?? [];
    const item = [...items].find((el) => el.dataset.queueItem === selectedId);
    item?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedId]);

  const select = useCallback((id: string | null) => setQuery({ lead: id }), [setQuery]);

  useShortcuts({
    next: () => select(stepSelection(ids, selectedId, 1)),
    previous: () => select(stepSelection(ids, selectedId, -1)),
    open: () => {
      if (selectedId) openLead(selectedId);
    },
  });

  const handleDecision = (decision: ReviewDecision) => {
    if (!selectedLead) return;
    setDecidedId(selectedLead.id);
    setNotice(t(`queue.${decision}`, { name: selectedLead.businessName }));
  };

  // Ages are relative to the last time the list loaded
  const now = dataUpdatedAt || Date.now();

  return {
    bucket,
    setBucket: (next: LeadBucket) => setQuery({ bucket: next, lead: null }),
    counts,
    leads,
    isLoading,
    isError,
    bucketLeadsCount: bucketLeads.length,
    selectedId,
    selectedLead,
    select,
    openLead,
    filters,
    filtering,
    filtersOpen,
    setFiltersOpen,
    updateFilters,
    clearFilters: () => updateFilters(NO_QUEUE_FILTERS),
    statusOptions,
    bandOptions,
    listRef,
    onDecision: handleDecision,
    notice,
    clearNotice: () => setNotice(null),
    now,
  };
}
