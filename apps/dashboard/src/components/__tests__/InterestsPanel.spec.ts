/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError, marketApi } from '../../api/client.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { InterestsPanel } from '../market/InterestsPanel.js';
import {
  buttonByText,
  choose,
  flushAll,
  mountApp,
  typeInto,
  type Mounted,
} from './marketFixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const INTEREST = {
  id: 'b'.repeat(24),
  niche: 'dental' as const,
  city: 'Warsaw',
  createdAt: '2026-11-29T10:00:00.000Z',
};

describe('InterestsPanel (REV-238)', () => {
  let app: Mounted | undefined;
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.spyOn(marketApi, 'interests').mockResolvedValue([INTEREST]);
  });
  afterEach(() => {
    app?.unmount();
    app = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = async () => (app = await mountApp(React.createElement(InterestsPanel)));
  const form = () => app!.container.querySelector('form')!;
  const asRole = (role: 'owner' | 'operator' | 'viewer') =>
    useAuthStore.setState({
      session: {
        token: 't',
        user: { id: 'u', email: 'a@b.test' },
        organization: { id: 'o', name: 'S' },
        role,
      },
    });

  it('lists the interests with the niche in words and the city as stored', async () => {
    const { container } = await mount();
    expect(container.querySelector('h2')!.textContent).toBe(en.market.interests.title);
    expect(container.textContent).toContain(`${en.niches.dental} · Warsaw`);
    expect(container.textContent).toContain(en.market.interests.hint.replace('{{max}}', '50'));
  });

  it('shows an empty state', async () => {
    vi.mocked(marketApi.interests).mockResolvedValue([]);
    const { container } = await mount();
    expect(container.textContent).toContain(en.market.interests.empty);
  });

  it('adds an interest with the trimmed city and clears the form', async () => {
    const add = vi.spyOn(marketApi, 'addInterest').mockResolvedValue(INTEREST);
    await mount();
    await choose(form().querySelector('select')!, 'auto');
    await typeInto(form().querySelector('input')!, '  Gdansk ');
    await act(async () => buttonByText(form(), en.market.interests.add)!.click());
    await flushAll();
    expect(add).toHaveBeenCalledWith({ niche: 'auto', city: 'Gdansk' });
    expect(form().querySelector('input')!.value).toBe('');
    expect(marketApi.interests).toHaveBeenCalledTimes(2);
  });

  it('asks for a city without calling the API', async () => {
    const add = vi.spyOn(marketApi, 'addInterest').mockResolvedValue(INTEREST);
    const { container } = await mount();
    await typeInto(form().querySelector('input')!, '   ');
    await act(async () => buttonByText(form(), en.market.interests.add)!.click());
    expect(add).not.toHaveBeenCalled();
    expect(container.textContent).toContain(en.market.interests.cityRequired);
  });

  it.each(['INTEREST_ALREADY_EXISTS', 'INTEREST_LIMIT_REACHED'] as const)(
    'says %s in words from error.code',
    async (code) => {
      vi.spyOn(marketApi, 'addInterest').mockRejectedValue(new ApiError('server text', 409, code));
      const { container } = await mount();
      await typeInto(form().querySelector('input')!, 'Warsaw');
      await act(async () => buttonByText(form(), en.market.interests.add)!.click());
      await flushAll();
      expect(container.querySelector('[role="alert"]')!.textContent).toBe(en.marketErrors[code]);
    },
  );

  it('removes an interest by its id', async () => {
    const del = vi.spyOn(marketApi, 'deleteInterest').mockResolvedValue();
    const { container } = await mount();
    const label = en.market.interests.remove
      .replace('{{niche}}', en.niches.dental)
      .replace('{{city}}', 'Warsaw');
    await act(async () => buttonByText(container, label)!.click());
    expect(del).toHaveBeenCalledWith(INTEREST.id);
  });

  it('never mentions scans: adding an interest says nothing about what the platform does with it', async () => {
    const { container } = await mount();
    expect(container.textContent!.toLowerCase()).not.toMatch(/scan/);
  });

  it('shows a viewer the list and no form or delete button', async () => {
    asRole('viewer');
    const { container } = await mount();
    expect(container.textContent).toContain('Warsaw');
    expect(container.querySelector('form')).toBeNull();
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });

  it('lets an operator write', async () => {
    asRole('operator');
    const { container } = await mount();
    expect(container.querySelector('form')).not.toBeNull();
  });
});
