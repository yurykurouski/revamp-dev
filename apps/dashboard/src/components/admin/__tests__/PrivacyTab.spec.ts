/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import type { IPrivacyEraseResult, IPrivacyExport, IPrivacyLookup } from '@revamp/shared-types';
import '../../../i18n/index.js';
import { en } from '../../../i18n/locales/en.js';
import { ApiError, adminApi } from '../../../api/client.js';
import {
  buttonByText,
  flushAll,
  mountApp,
  typeInto,
  type Mounted,
} from '../../__tests__/marketFixtures.js';
import { PrivacyTab } from '../PrivacyTab.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const oid = (n: number) => String(n).repeat(24);
const lookupResult = (extra: Partial<IPrivacyLookup> = {}): IPrivacyLookup => ({
  requestId: oid(1),
  subject: { kind: 'email', value: 'jane@example.com' },
  matches: [
    { collection: 'leads', count: 2, ids: [oid(2), oid(3)] },
    { collection: 'suppressedaddresses', count: 1, ids: [] },
  ],
  retained: [{ collection: 'lotreservations', count: 1, ids: [oid(4)] }],
  ...extra,
});
const eraseResult: IPrivacyEraseResult = {
  requestId: oid(5),
  subject: { kind: 'email', value: 'jane@example.com' },
  counts: [
    { collection: 'leads', matched: 2, deleted: 2, anonymised: 0, retained: 0 },
    { collection: 'lotreservations', matched: 1, deleted: 0, anonymised: 0, retained: 1 },
  ],
  storageFailed: [],
  completedAt: '2026-12-19T10:00:00.000Z',
};

describe('PrivacyTab (REV-295)', () => {
  let app: Mounted | undefined;
  beforeEach(() =>
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    }),
  );
  afterEach(() => {
    app?.unmount();
    app = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const input = () => app!.container.querySelector<HTMLInputElement>('input')!;
  const submit = async (text: string) => {
    await typeInto(input(), text);
    await act(async () => buttonByText(app!.container, en.admin.privacy.lookup)!.click());
    await flushAll();
  };
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const rows = (testId: string) =>
    [...app!.container.querySelectorAll(`[data-testid="${testId}"] tbody tr`)].map((r) =>
      [...r.querySelectorAll('td')].map((c) => c.textContent),
    );

  it('refuses text that is neither an email nor a domain and calls nothing', async () => {
    const lookup = vi.spyOn(adminApi, 'privacyLookup');
    app = await mountApp(React.createElement(PrivacyTab));
    await submit('not a subject');
    expect(app.container.textContent).toContain(en.admin.privacy.invalid);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('looks an email up with the normalised body and lists the matches and what is kept', async () => {
    const lookup = vi.spyOn(adminApi, 'privacyLookup').mockResolvedValue(lookupResult());
    app = await mountApp(React.createElement(PrivacyTab));
    await submit('  Jane@Example.COM ');
    expect(lookup).toHaveBeenCalledWith({ email: 'jane@example.com' });
    expect(rows('privacy-matches')).toEqual([
      [en.admin.privacy.collections.leads, '2'],
      [en.admin.privacy.collections.suppressedaddresses, '1'],
    ]);
    expect(rows('privacy-retained')).toEqual([[en.admin.privacy.collections.lotreservations, '1']]);
    expect(app.container.textContent).toContain(en.admin.privacy.retainedNote);
  });

  it('looks a domain up whichever way it is typed', async () => {
    const lookup = vi
      .spyOn(adminApi, 'privacyLookup')
      .mockResolvedValue(lookupResult({ subject: { kind: 'domain', value: 'smile.example' } }));
    app = await mountApp(React.createElement(PrivacyTab));
    await submit('https://www.Smile.example/contact');
    expect(lookup).toHaveBeenCalledWith({ domain: 'smile.example' });
  });

  it('says so when nothing holds the subject and offers neither export nor erase', async () => {
    vi.spyOn(adminApi, 'privacyLookup').mockResolvedValue(
      lookupResult({ matches: [], retained: [] }),
    );
    app = await mountApp(React.createElement(PrivacyTab));
    await submit('jane@example.com');
    expect(app.container.textContent).toContain(en.admin.privacy.nothingFound);
    expect(buttonByText(app.container, en.admin.privacy.export)).toBeUndefined();
    expect(buttonByText(app.container, en.admin.privacy.erase)).toBeUndefined();
  });

  it('shows an API error instead of an empty result', async () => {
    vi.spyOn(adminApi, 'privacyLookup').mockRejectedValue(
      new ApiError('Platform admins only', 403, 'FORBIDDEN'),
    );
    app = await mountApp(React.createElement(PrivacyTab));
    await submit('jane@example.com');
    expect(app.container.querySelector('[role="alert"]')!.textContent).toContain(
      'Platform admins only',
    );
    expect(app.container.querySelector('[data-testid="privacy-matches"]')).toBeNull();
  });

  it('exports the data as a JSON file named after the request', async () => {
    vi.spyOn(adminApi, 'privacyLookup').mockResolvedValue(lookupResult());
    const data: IPrivacyExport = {
      requestId: oid(6),
      subject: { kind: 'email', value: 'jane@example.com' },
      generatedAt: '2026-12-19T10:00:00.000Z',
      collections: { leads: [{ id: oid(2), contactEmail: 'jane@example.com' }] },
      retained: {},
      notes: [],
    };
    const exportCall = vi.spyOn(adminApi, 'privacyExport').mockResolvedValue(data);
    const created: Blob[] = [];
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob) => (created.push(blob), 'blob:privacy'),
      revokeObjectURL: vi.fn(),
    });
    const clicks: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push(this.download);
    });
    app = await mountApp(React.createElement(PrivacyTab));
    await submit('jane@example.com');
    await act(async () => buttonByText(app!.container, en.admin.privacy.export)!.click());
    await flushAll();
    expect(exportCall).toHaveBeenCalledWith({ email: 'jane@example.com' });
    expect(clicks).toEqual([`privacy-export-${oid(6)}.json`]);
    expect(JSON.parse(await created[0]!.text())).toEqual(data);
    expect(app.container.textContent).toContain(
      en.admin.privacy.exported.replace('{{file}}', `privacy-export-${oid(6)}.json`),
    );
  });

  it('asks for the subject again, says what stays, and erases only when it matches', async () => {
    vi.spyOn(adminApi, 'privacyLookup').mockResolvedValue(lookupResult());
    const erase = vi.spyOn(adminApi, 'privacyErase').mockResolvedValue(eraseResult);
    app = await mountApp(React.createElement(PrivacyTab));
    await submit('jane@example.com');
    await act(async () => buttonByText(app!.container, en.admin.privacy.erase)!.click());
    expect(dialog().textContent).toContain(en.admin.privacy.eraseKeeps);
    const confirmButton = () => buttonByText(dialog(), en.admin.privacy.confirm)!;
    expect(confirmButton().disabled).toBe(true);
    const field = () => dialog().querySelector<HTMLInputElement>('input')!;
    await typeInto(field(), 'jane@example.org');
    expect(confirmButton().disabled).toBe(true);
    await act(async () => confirmButton().click());
    expect(erase).not.toHaveBeenCalled();
    await typeInto(field(), 'JANE@example.com');
    expect(confirmButton().disabled).toBe(false);
    await act(async () => confirmButton().click());
    await flushAll();
    expect(erase).toHaveBeenCalledWith({ email: 'jane@example.com', confirm: 'JANE@example.com' });
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    const result = app.container.querySelector('[data-testid="privacy-result"]')!;
    expect(result.textContent).toContain(en.admin.privacy.done.replace('{{id}}', oid(5)));
    expect([...result.querySelectorAll('tbody tr')].map((r) => r.textContent)).toEqual([
      `${en.admin.privacy.collections.leads}2200`,
      `${en.admin.privacy.collections.lotreservations}1001`,
    ]);
    // The lookup result is gone: the erased subject is not offered for another erase
    expect(app.container.querySelector('[data-testid="privacy-matches"]')).toBeNull();
  });

  it('warns when stored files could not be deleted', async () => {
    vi.spyOn(adminApi, 'privacyLookup').mockResolvedValue(lookupResult());
    vi.spyOn(adminApi, 'privacyErase').mockResolvedValue({
      ...eraseResult,
      storageFailed: [{ bucket: 'assets', prefix: 'screenshots/x/' }],
    });
    app = await mountApp(React.createElement(PrivacyTab));
    await submit('jane@example.com');
    await act(async () => buttonByText(app!.container, en.admin.privacy.erase)!.click());
    await typeInto(dialog().querySelector<HTMLInputElement>('input')!, 'jane@example.com');
    await act(async () => buttonByText(dialog(), en.admin.privacy.confirm)!.click());
    await flushAll();
    expect(app.container.textContent).toContain(
      en.admin.privacy.storageFailed.replace('{{count}}', '1'),
    );
  });

  it('names the accounts that block an erasure and keeps the dialog open', async () => {
    vi.spyOn(adminApi, 'privacyLookup').mockResolvedValue(lookupResult());
    vi.spyOn(adminApi, 'privacyErase').mockRejectedValue(
      new ApiError('blocked', 409, 'PRIVACY_ERASE_BLOCKED', {
        blockers: [{ userId: oid(7), reason: 'sole_owner_with_members' }],
      }),
    );
    app = await mountApp(React.createElement(PrivacyTab));
    await submit('jane@example.com');
    await act(async () => buttonByText(app!.container, en.admin.privacy.erase)!.click());
    await typeInto(dialog().querySelector<HTMLInputElement>('input')!, 'jane@example.com');
    await act(async () => buttonByText(dialog(), en.admin.privacy.confirm)!.click());
    await flushAll();
    expect(dialog().textContent).toContain(en.marketErrors.PRIVACY_ERASE_BLOCKED);
    expect(dialog().textContent).toContain(en.admin.privacy.blockers.sole_owner_with_members);
    expect(dialog().textContent).toContain(oid(7));
    expect(app.container.querySelector('[data-testid="privacy-result"]')).toBeNull();
  });
});
