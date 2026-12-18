import { describe, it, expect } from 'vitest';
import { matchRoutes } from 'react-router-dom';
import {
  ROUTES,
  activeRailPage,
  leadPath,
  leadPreviewPath,
  openedInApp,
  ownerRequestPath,
} from '../paths.js';
import { APP_ROUTES } from '../AppRoutes.js';

describe('dashboard routes (REV-76)', () => {
  const leafPath = (pathname: string) => {
    const matches = matchRoutes(APP_ROUTES, pathname) ?? [];
    const leaf = matches[matches.length - 1]!;
    return { route: leaf.route, params: leaf.params };
  };

  it('has the queue at home, All leads, a lead and Settings', () => {
    expect(leafPath('/').route.index).toBe(true);
    expect(leafPath('/leads').route.path).toBe(ROUTES.leads);
    expect(leafPath('/settings').route.path).toBe(ROUTES.settings);

    const lead = leafPath('/leads/66f1c0ffee');
    expect(lead.route.path).toBe(ROUTES.lead);
    expect(lead.params.id).toBe('66f1c0ffee');
  });

  it('opens a lead review as a page of its own, not on top of All leads (REV-77)', () => {
    const matches = matchRoutes(APP_ROUTES, '/leads/abc')!;
    // The pathless first route is the sign-in guard (REV-206)
    expect(matches.map((m) => m.route.path)).toEqual([undefined, ROUTES.queue, ROUTES.lead]);
  });

  it('sends unknown paths to the catch-all route', () => {
    expect(leafPath('/nowhere').route.path).toBe('*');
    expect(leafPath('/leads/abc/extra').route.path).toBe('*');
  });

  it("opens a lead's MVP full-window outside the app shell (REV-91)", () => {
    const matches = matchRoutes(APP_ROUTES, '/leads/abc/preview')!;
    expect(matches.map((m) => m.route.path)).toEqual([undefined, ROUTES.leadPreview]);
    expect(matches[1]!.params.id).toBe('abc');
    expect(leadPreviewPath('abc')).toBe('/leads/abc/preview');
    expect(leadPreviewPath('a/b')).toBe('/leads/a%2Fb/preview');
  });

  it('builds lead URLs with the id encoded', () => {
    expect(leadPath('abc123')).toBe('/leads/abc123');
    expect(leadPath('a/b')).toBe('/leads/a%2Fb');
  });

  it('marks the rail entry of the current page', () => {
    expect(activeRailPage('/')).toBe('queue');
    expect(activeRailPage('/leads')).toBe('leads');
    expect(activeRailPage('/leads/')).toBe('leads');
    expect(activeRailPage('/leads/abc')).toBe('leads');
    expect(activeRailPage('/settings')).toBe('settings');
    expect(activeRailPage('/analytics')).toBe('analytics');
    expect(activeRailPage('/analytics/')).toBe('analytics');
    expect(activeRailPage('/analyticsx')).toBeNull();
    expect(activeRailPage('/leadsx')).toBeNull();
    expect(activeRailPage('/unknown')).toBeNull();
  });

  it('has Analytics inside the app shell, for every member (REV-196)', () => {
    expect(ROUTES.analytics).toBe('/analytics');
    const analytics = matchRoutes(APP_ROUTES, '/analytics')!;
    expect(analytics.map((m) => m.route.path)).toEqual([undefined, ROUTES.queue, ROUTES.analytics]);
  });

  it('has the Market inside the app shell and the Admin page behind its own guard (REV-238)', () => {
    expect(ROUTES.market).toBe('/market');
    expect(ROUTES.admin).toBe('/admin');
    const market = matchRoutes(APP_ROUTES, '/market')!;
    expect(market.map((m) => m.route.path)).toEqual([undefined, ROUTES.queue, ROUTES.market]);
    // The pathless route between the shell and the page is the platform-admin guard
    const admin = matchRoutes(APP_ROUTES, '/admin')!;
    expect(admin.map((m) => m.route.path)).toEqual([
      undefined,
      ROUTES.queue,
      undefined,
      ROUTES.admin,
    ]);
  });

  it('marks the Market and Admin rail entries (REV-238)', () => {
    expect(activeRailPage('/market')).toBe('market');
    expect(activeRailPage('/market/')).toBe('market');
    expect(activeRailPage('/admin')).toBe('admin');
    expect(activeRailPage('/marketing')).toBeNull();
  });

  it('trusts only in-app paths as the page a lead was opened from', () => {
    expect(openedInApp({ from: '/' })).toBe(true);
    expect(openedInApp({ from: '/settings' })).toBe(true);
    expect(openedInApp(null)).toBe(false);
    expect(openedInApp({})).toBe(false);
    expect(openedInApp({ from: 'https://evil.example' })).toBe(false);
    expect(openedInApp({ from: '//evil.example' })).toBe(false);
    expect(openedInApp({ from: 42 })).toBe(false);
  });
});

describe('the owner withdrawal route (REV-258)', () => {
  it('ROUTES.ownerWithdraw is /check/withdraw and it is outside RequireAuth', () => {
    expect(ROUTES.ownerWithdraw).toBe('/check/withdraw');
    const matches = matchRoutes(APP_ROUTES, '/check/withdraw')!;
    // Matched by a top-level route of its own, not under the pathless sign-in guard (REV-206)
    expect(matches.map((m) => m.route.path)).toEqual([ROUTES.ownerWithdraw]);
  });
});

describe('public owner paths (REV-259)', () => {
  it('has the four public pages under /check', () => {
    expect([
      ROUTES.ownerCheck,
      ROUTES.ownerRequest,
      ROUTES.ownerConfirm,
      ROUTES.ownerWithdraw,
    ]).toEqual(['/check', '/check/r', '/check/confirm', '/check/withdraw']);
  });

  it('puts the view token in the fragment', () => {
    expect(ownerRequestPath('t')).toBe('/check/r#t');
  });

  it('marks no rail entry on a public page', () => {
    for (const path of ['/check', '/check/r', '/check/confirm', '/check/withdraw'])
      expect(activeRailPage(path)).toBeNull();
  });
});
