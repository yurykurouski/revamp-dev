/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n/index.js';
import { ApiError } from '../../api/client.js';
import { ownerCheckApi } from '../../api/owner.js';
import { useOwnerConfirm } from '../useOwnerConfirm.js';
import { renderHook } from './renderHook.js';

const TOKEN = 'k'.repeat(43);
const wrap =
  (path: string, strict = false) =>
  (child: React.ReactElement) => {
    const tree = React.createElement(MemoryRouter, { initialEntries: [path] }, child);
    return strict ? React.createElement(React.StrictMode, null, tree) : tree;
  };
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

describe('useOwnerConfirm (REV-259)', () => {
  beforeEach(() => {
    vi.spyOn(ownerCheckApi, 'confirm').mockResolvedValue({ status: 'CONFIRMED' });
  });
  afterEach(() => vi.restoreAllMocks());

  it('reads the token once, removes the fragment and confirms once even under StrictMode', async () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    const hook = renderHook(useOwnerConfirm, undefined, wrap(`/check/confirm#${TOKEN}`, true));
    await settle();
    expect(ownerCheckApi.confirm).toHaveBeenCalledTimes(1);
    expect(ownerCheckApi.confirm).toHaveBeenCalledWith(TOKEN);
    expect(replace).toHaveBeenCalled();
    expect(String(replace.mock.calls[0]![2])).not.toContain(TOKEN);
    expect(hook.result.current.state).toBe('confirmed');
  });

  it('starts as confirming', async () => {
    vi.mocked(ownerCheckApi.confirm).mockReturnValue(new Promise(() => undefined));
    const hook = renderHook(useOwnerConfirm, undefined, wrap(`/check/confirm#${TOKEN}`));
    await settle();
    expect(hook.result.current.state).toBe('confirming');
  });

  it.each(['/check/confirm', '/check/confirm#short', `/check/confirm#${TOKEN}x`])(
    'a bad fragment (%s) is invalid and makes no request',
    async (path) => {
      const hook = renderHook(useOwnerConfirm, undefined, wrap(path));
      await settle();
      expect(hook.result.current.state).toBe('invalid');
      expect(ownerCheckApi.confirm).not.toHaveBeenCalled();
    },
  );

  it('400 OWNER_CONFIRMATION_INVALID is invalid', async () => {
    vi.mocked(ownerCheckApi.confirm).mockRejectedValue(
      new ApiError('used', 400, 'OWNER_CONFIRMATION_INVALID'),
    );
    const hook = renderHook(useOwnerConfirm, undefined, wrap(`/check/confirm#${TOKEN}`));
    await settle();
    expect(hook.result.current.state).toBe('invalid');
  });

  it('a network error is error, and Retry confirms again (a failed request did not use the token)', async () => {
    vi.mocked(ownerCheckApi.confirm).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const hook = renderHook(useOwnerConfirm, undefined, wrap(`/check/confirm#${TOKEN}`, true));
    await settle();
    expect(hook.result.current.state).toBe('error');
    expect(ownerCheckApi.confirm).toHaveBeenCalledTimes(1);
    act(() => hook.result.current.retry());
    await settle();
    expect(ownerCheckApi.confirm).toHaveBeenCalledTimes(2);
    expect(hook.result.current.state).toBe('confirmed');
  });
});
