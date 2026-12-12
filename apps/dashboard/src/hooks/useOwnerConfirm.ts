import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { ApiError } from '../api/client.js';
import { ownerCheckApi } from '../api/owner.js';
import { readFragmentToken } from '../utils/ownerCheck.js';
import { ownerCheckErrorMessage } from '../utils/ownerCheckErrors.js';

export type OwnerConfirmState = 'confirming' | 'confirmed' | 'invalid' | 'error';

/**
 * The flow of the emailed confirmation link (REV-259). The token works once, so it is read once (the hash is gone from
 * the address bar a moment later) and the request is made once: React StrictMode runs effects twice in development,
 * and both runs subscribe to the same promise. A failed request did not use the token, so Retry may ask again.
 */
export function useOwnerConfirm() {
  const { t } = useTranslation();
  const location = useLocation();
  const [token] = useState(() => readFragmentToken(location.hash));
  const [state, setState] = useState<OwnerConfirmState>(token ? 'confirming' : 'invalid');
  const [failure, setFailure] = useState<unknown>(null);
  const request = useRef<Promise<unknown> | null>(null);

  const run = useCallback(() => {
    if (!token) return;
    const current = (request.current ??= ownerCheckApi.confirm(token));
    setState('confirming');
    current.then(
      () => setState('confirmed'),
      (error: unknown) => {
        if (request.current === current) request.current = null;
        setFailure(error);
        setState(
          error instanceof ApiError && error.code === 'OWNER_CONFIRMATION_INVALID'
            ? 'invalid'
            : 'error',
        );
      },
    );
  }, [token]);

  useEffect(() => {
    try {
      window.history.replaceState(
        window.history.state,
        '',
        `${location.pathname}${location.search}`,
      );
    } catch {
      // The address bar is a convenience; the token is already held
    }
    run();
    // Once, on mount: the path and query are those of the first render
  }, []);

  return {
    state,
    errorText: failure == null ? null : ownerCheckErrorMessage(t, failure),
    retry: run,
  };
}
