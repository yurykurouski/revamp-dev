import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { IOwnerWithdrawalView } from '@revamp/shared-types';
import { ApiError } from '../api/client.js';
import { ownerWithdrawalApi } from '../api/owner.js';
import { readFragmentToken } from '../utils/ownerCheck.js';

export type OwnerWithdrawalState =
  | { step: 'loading' }
  | { step: 'invalid' }
  | { step: 'error'; error?: unknown }
  | {
      step: 'ready';
      view: IOwnerWithdrawalView;
      busy: boolean;
      failed: boolean;
      confirming: boolean;
      error?: unknown;
    };

/**
 * The flow of the public withdrawal page (REV-258). The token is in the URL fragment: it is read once, then removed from the
 * address bar, so it stays out of the history entry's URL and out of anything that reads it later. A missing or malformed
 * token is an invalid link with no request. Nothing is shown that the server did not answer.
 */
export function useOwnerWithdrawal() {
  const location = useLocation();
  // Captured on the first render: the hash is gone from the address bar a moment later
  const [token] = useState(() => readFragmentToken(location.hash));
  const [state, setState] = useState<OwnerWithdrawalState>(
    token ? { step: 'loading' } : { step: 'invalid' },
  );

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
    // Once, on mount: the path and query are those of the first render
  }, []);

  const load = useCallback(() => {
    if (!token) return () => undefined;
    let current = true;
    setState({ step: 'loading' });
    ownerWithdrawalApi.lookup(token).then(
      (view) =>
        current && setState({ step: 'ready', view, busy: false, failed: false, confirming: false }),
      (error: unknown) =>
        current &&
        setState(
          error instanceof ApiError && error.code === 'OWNER_WITHDRAWAL_INVALID'
            ? { step: 'invalid' }
            : { step: 'error', error },
        ),
    );
    return () => {
      current = false;
    };
  }, [token]);

  useEffect(() => load(), [load]);

  /** Opens the confirmation: the button only asks, `withdraw` acts */
  const ask = useCallback(
    () =>
      setState((current) =>
        current.step === 'ready' && !current.busy ? { ...current, confirming: true } : current,
      ),
    [],
  );
  const cancel = useCallback(
    () =>
      setState((current) =>
        current.step === 'ready' ? { ...current, confirming: false } : current,
      ),
    [],
  );

  const withdraw = useCallback(() => {
    if (!token || state.step !== 'ready' || state.busy) return;
    const view = state.view;
    setState({ step: 'ready', view, busy: true, failed: false, confirming: false });
    ownerWithdrawalApi.withdraw(token).then(
      (done) =>
        setState({ step: 'ready', view: done, busy: false, failed: false, confirming: false }),
      (error: unknown) => {
        if (error instanceof ApiError && error.code === 'OWNER_WITHDRAWAL_INVALID')
          setState({ step: 'invalid' });
        else setState({ step: 'ready', view, busy: false, failed: true, confirming: false, error });
      },
    );
  }, [token, state]);

  return { state, ask, cancel, withdraw, retry: load };
}
