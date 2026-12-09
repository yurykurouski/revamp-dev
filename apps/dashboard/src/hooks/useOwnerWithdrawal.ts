import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { OwnerWithdrawalTokenSchema } from '@revamp/validation';
import type { IOwnerWithdrawalView } from '@revamp/shared-types';
import { ApiError } from '../api/client.js';
import { ownerWithdrawalApi } from '../api/owner.js';

export type OwnerWithdrawalState =
  | { step: 'loading' }
  | { step: 'invalid' }
  | { step: 'error' }
  | { step: 'ready'; view: IOwnerWithdrawalView; busy: boolean; failed: boolean };

/**
 * The flow of the public withdrawal page (REV-258). The token is in the URL fragment: it is read once, then removed from the
 * address bar, so it stays out of the history entry's URL and out of anything that reads it later. A missing or malformed
 * token is an invalid link with no request. Nothing is shown that the server did not answer.
 */
export function useOwnerWithdrawal() {
  const location = useLocation();
  // Captured on the first render: the hash is gone from the address bar a moment later
  const [token] = useState(() => {
    let raw: string;
    try {
      raw = decodeURIComponent(location.hash.replace(/^#/, ''));
    } catch {
      // A malformed escape (`#abc%E0`) is an invalid link, never a crash
      return null;
    }
    return OwnerWithdrawalTokenSchema.safeParse({ token: raw }).success ? raw : null;
  });
  const [state, setState] = useState<OwnerWithdrawalState>(token ? { step: 'loading' } : { step: 'invalid' });

  useEffect(() => {
    try {
      window.history.replaceState(window.history.state, '', `${location.pathname}${location.search}`);
    } catch {
      // The address bar is a convenience; the token is already held
    }
    // Once, on mount: the path and query are those of the first render
  }, []);

  const load = useCallback(() => {
    if (!token) return () => undefined;
    let current = true;
    setState({ step: 'loading' });
    ownerWithdrawalApi.lookup(token).then(
      (view) => current && setState({ step: 'ready', view, busy: false, failed: false }),
      (error: unknown) => current && setState(error instanceof ApiError && error.code === 'OWNER_WITHDRAWAL_INVALID' ? { step: 'invalid' } : { step: 'error' }),
    );
    return () => {
      current = false;
    };
  }, [token]);

  useEffect(() => load(), [load]);

  const withdraw = useCallback(() => {
    if (!token || state.step !== 'ready' || state.busy) return;
    const view = state.view;
    setState({ step: 'ready', view, busy: true, failed: false });
    ownerWithdrawalApi.withdraw(token).then(
      (done) => setState({ step: 'ready', view: done, busy: false, failed: false }),
      (error: unknown) => {
        if (error instanceof ApiError && error.code === 'OWNER_WITHDRAWAL_INVALID') setState({ step: 'invalid' });
        else setState({ step: 'ready', view, busy: false, failed: true });
      },
    );
  }, [token, state]);

  return { state, withdraw, retry: load };
}
