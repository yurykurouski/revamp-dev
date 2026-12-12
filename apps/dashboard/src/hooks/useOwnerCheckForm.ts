import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { NicheType } from '@revamp/shared-types';
import { ApiError } from '../api/client.js';
import { ownerCheckApi } from '../api/owner.js';
import { ownerRequestPath } from '../routes/paths.js';
import { freshCheck, useOwnerCheckStore } from '../store/useOwnerCheckStore.js';
import { normalizeSiteInput } from '../utils/ownerCheck.js';

const OWNER_CAPTCHA_QUERY_KEY = ['owner-check', 'captcha'] as const;

export interface OwnerCheckFormValues {
  url: string;
  niche: NicheType;
  city: string;
}

/**
 * The flow of the public check form (REV-259): the captcha's site key (a closed check is `unavailable`, never a skipped
 * captcha), the fields, the single-use token (reset after every answer that used it), the start of the check, and the
 * check this browser started last.
 */
export function useOwnerCheckForm() {
  const navigate = useNavigate();
  const lastCheck = useOwnerCheckStore((s) => s.lastCheck);
  const remember = useOwnerCheckStore((s) => s.remember);
  const forgetRemembered = useOwnerCheckStore((s) => s.forget);

  const config = useQuery({
    queryKey: OWNER_CAPTCHA_QUERY_KEY,
    queryFn: () => ownerCheckApi.captcha(),
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
  const [closed, setClosed] = useState(false);
  const [values, setValues] = useState<OwnerCheckFormValues>({ url: '', niche: 'other', city: '' });
  const [fieldErrors, setFieldErrors] = useState<{ url?: boolean }>({});
  const [formError, setFormError] = useState<unknown>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  const configClosed =
    config.error instanceof ApiError && config.error.code === 'CAPTCHA_NOT_CONFIGURED';
  const state: 'loading' | 'unavailable' | 'error' | 'ready' =
    closed || configClosed
      ? 'unavailable'
      : config.isError
        ? 'error'
        : config.data
          ? 'ready'
          : 'loading';

  const setValue = useCallback(
    <K extends keyof OwnerCheckFormValues>(field: K, value: OwnerCheckFormValues[K]) => {
      setValues((current) => ({ ...current, [field]: value }));
      if (field === 'url') setFieldErrors({});
    },
    [],
  );

  const canSubmit =
    state === 'ready' &&
    !submitting &&
    !!captchaToken &&
    !!values.url.trim() &&
    !!values.city.trim();

  const submit = useCallback(async () => {
    if (!canSubmit || !captchaToken) return;
    setSubmitting(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const created = await ownerCheckApi.create({
        url: normalizeSiteInput(values.url),
        niche: values.niche,
        city: values.city.trim(),
        captchaToken,
      });
      remember(created.viewToken, created.domain);
      navigate(ownerRequestPath(created.viewToken));
    } catch (error) {
      setSubmitting(false);
      // The API module refuses a bad body with a plain Error before any request: the token was never sent and stays valid.
      // Any answer from the server, or a failed request, used it: a captcha token works once
      const sent = error instanceof ApiError || error instanceof TypeError;
      if (sent) {
        setCaptchaToken(null);
        setResetKey((n) => n + 1);
      }
      if (error instanceof ApiError && error.code === 'CAPTCHA_NOT_CONFIGURED') setClosed(true);
      else if (!sent || (error instanceof ApiError && error.code === 'VALIDATION_ERROR'))
        setFieldErrors({ url: true });
      else setFormError(error);
    }
  }, [canSubmit, captchaToken, values, remember, navigate]);

  return {
    state,
    siteKey: config.data?.siteKey,
    /** The error of the config request and of the last submit, kept as is: the page translates it when it renders, so a language switch changes it */
    configError: config.error,
    retryConfig: () => void config.refetch(),
    values,
    setValue,
    fieldErrors,
    formError,
    captchaToken,
    setCaptchaToken,
    resetKey,
    submitting,
    canSubmit,
    submit,
    remembered: freshCheck(lastCheck, Date.now()),
    forgetRemembered,
  };
}
