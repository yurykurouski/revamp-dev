import { useCallback, useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { IOwnerCheckView, OperatorLocale } from '@revamp/shared-types';
import { isAppLanguage } from '../i18n/languages.js';
import { ApiError } from '../api/client.js';
import { ownerCheckApi } from '../api/owner.js';
import { useOwnerCheckStore } from '../store/useOwnerCheckStore.js';
import { retryAfterSeconds } from '../utils/marketErrors.js';
import {
  OWNER_POLL_LIMIT_MS,
  ownerCheckPollMs,
  ownerCheckScreen,
  ownerStateKey,
  readFragmentToken,
  type OwnerCheckScreen,
} from '../utils/ownerCheck.js';
import { ownerCheckErrorMessage } from '../utils/ownerCheckErrors.js';

export type OwnerRequestScreen = OwnerCheckScreen | 'loading' | 'invalid' | 'error';

/** The view is read per language (REV-176): the consent text it carries is in that language */
export const ownerCheckQueryKey = (token: string | null, language: OperatorLocale = 'en') =>
  ['owner-check', 'view', token, language] as const;

const isNotFound = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'OWNER_REQUEST_NOT_FOUND';

/**
 * The flow of the owner's request page (REV-259). The view token is in the URL fragment and stays there: it is the
 * owner's private link back. The view has a per-IP read budget, so polling follows `ownerCheckPollMs`, stops after
 * `OWNER_POLL_LIMIT_MS` in one state ("Still waiting? Check again"), and a 429 stops it and is retried once.
 */
export function useOwnerRequest() {
  const { t, i18n } = useTranslation();
  const language: OperatorLocale = isAppLanguage(i18n.language) ? i18n.language : 'en';
  const location = useLocation();
  const queryClient = useQueryClient();
  const token = useMemo(() => readFragmentToken(location.hash), [location.hash]);
  const key = ownerCheckQueryKey(token, language);

  const [stalledState, setStalledState] = useState(false);
  const [rateRetried, setRateRetried] = useState(false);
  const [clockRestart, setClockRestart] = useState(0);

  const query = useQuery({
    queryKey: key,
    queryFn: () => ownerCheckApi.view(token!, language),
    // A language change reads the view again; the old text stays (and is what a consent would send) until the new one is there
    placeholderData: keepPreviousData,
    enabled: !!token,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => {
      if (stalledState || retryAfterSeconds(q.state.error) !== undefined) return false;
      return q.state.data ? ownerCheckPollMs(q.state.data) : false;
    },
  });
  const { data, error, refetch } = query;

  // Polling is bounded per state: the clock starts again when the state changes or when the owner asks to check again
  const stateKey = data ? ownerStateKey(data) : null;
  const polling = !!data && ownerCheckPollMs(data) !== false;
  useEffect(() => {
    setStalledState(false);
    if (!polling) return;
    const id = setTimeout(() => setStalledState(true), OWNER_POLL_LIMIT_MS);
    return () => clearTimeout(id);
  }, [stateKey, polling, clockRestart]);

  // A 429: one refetch after the seconds it names; a second one waits for the button
  useEffect(() => {
    const seconds = retryAfterSeconds(error);
    if (seconds === undefined || rateRetried) return;
    const id = setTimeout(() => {
      setRateRetried(true);
      void refetch();
    }, seconds * 1000);
    return () => clearTimeout(id);
  }, [error, rateRetried, refetch]);
  useEffect(() => {
    if (query.isSuccess) setRateRetried(false);
  }, [query.isSuccess, query.dataUpdatedAt]);

  // A request that is gone is no longer the one this browser should lead back to
  const gone = isNotFound(error);
  useEffect(() => {
    if (gone && token) useOwnerCheckStore.getState().forgetToken(token);
  }, [gone, token]);

  let screen: OwnerRequestScreen;
  if (!token) screen = 'invalid';
  else if (gone) screen = 'expired';
  else if (data) screen = ownerCheckScreen(data);
  else if (error) screen = 'error';
  else screen = 'loading';

  const stalled = stalledState || (retryAfterSeconds(error) !== undefined && rateRetried);
  const checkAgain = useCallback(() => {
    setStalledState(false);
    setRateRetried(false);
    setClockRestart((n) => n + 1);
    void refetch();
  }, [refetch]);
  const retry = useCallback(() => void refetch(), [refetch]);

  const reread = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['owner-check', 'view', token] }),
    [queryClient, token],
  );

  const confirmation = useMutation({
    mutationFn: (email: string) => ownerCheckApi.requestConfirmation(token!, email),
    onSuccess: reread,
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'OWNER_REQUEST_WRONG_STATE') void reread();
    },
  });
  const previewRetry = useMutation({
    mutationFn: () => ownerCheckApi.retryPreview(token!),
    onSuccess: reread,
    onError: reread,
  });
  const [textChanged, setTextChanged] = useState(false);
  const consentMutation = useMutation({
    mutationFn: (current: IOwnerCheckView) =>
      ownerCheckApi.consent(
        token!,
        current.consentOffer!.textVersion,
        current.consentOffer!.language,
      ),
    onSuccess: (next) => queryClient.setQueryData(key, next),
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'OWNER_CONSENT_TEXT_OUTDATED')
        setTextChanged(true);
      void reread();
    },
  });

  return {
    token,
    screen,
    loadError: error && !data ? ownerCheckErrorMessage(t, error) : null,
    view: data,
    stalled,
    checkAgain,
    retry,
    requestConfirmation: (email: string) => {
      confirmation.reset();
      confirmation.mutate(email);
    },
    confirmationBusy: confirmation.isPending,
    confirmationError: confirmation.error ? ownerCheckErrorMessage(t, confirmation.error) : null,
    retryPreview: () => {
      previewRetry.reset();
      previewRetry.mutate();
    },
    previewBusy: previewRetry.isPending,
    previewError: previewRetry.error ? ownerCheckErrorMessage(t, previewRetry.error) : null,
    consent: () => {
      if (!data?.consentOffer) return;
      setTextChanged(false);
      consentMutation.reset();
      consentMutation.mutate(data);
    },
    consentBusy: consentMutation.isPending,
    consentError:
      consentMutation.error &&
      !(
        consentMutation.error instanceof ApiError &&
        consentMutation.error.code === 'OWNER_CONSENT_TEXT_OUTDATED'
      )
        ? ownerCheckErrorMessage(t, consentMutation.error)
        : null,
    textChanged,
  };
}
