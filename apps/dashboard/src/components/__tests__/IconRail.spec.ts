import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { IconRail, RAIL_PAGES, RAIL_WIDTH } from '../IconRail.js';
import type { RailPage } from '../../routes/paths.js';
import type { DiscoveryIndicator } from '../../hooks/useDiscovery.js';

const render = ({
  activePage = 'queue' as RailPage | null,
  needsYouCount = 0,
  discovery = 'idle' as DiscoveryIndicator,
  account = undefined as { name?: string; email: string; organization: string } | undefined,
  canWrite = undefined as boolean | undefined,
  canManageMembers = undefined as boolean | undefined,
  isPlatformAdmin = undefined as boolean | undefined,
} = {}) =>
  renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(IconRail, {
        activePage,
        needsYouCount,
        discovery,
        onOpenDiscovery: () => {},
        onOpenShortcuts: () => {},
        account,
        onSignOut: () => {},
        canWrite,
        canManageMembers,
        isPlatformAdmin,
      }),
    ),
  );

/** The opening tag of the rail entry with this data-rail value */
const entry = (html: string, key: string) =>
  html.match(new RegExp(`<[a-z]+[^>]*data-rail="${key}"[^>]*>`))?.[0] ?? '';

describe('IconRail (REV-76)', () => {
  it('is a 64px labelled navigation landmark', () => {
    const html = render();
    expect(RAIL_WIDTH).toBe(64);
    expect(html).toContain(`<nav`);
    expect(html).toContain(`aria-label="${en.rail.label}"`);
    expect(html).toContain('width:64px');
  });

  it('links Review queue, All leads and Settings to their routes', () => {
    const html = render();
    expect(RAIL_PAGES.map((p) => p.page)).toEqual([
      'queue',
      'leads',
      'market',
      'analytics',
      'settings',
    ]);
    expect(entry(html, 'queue')).toContain('href="/"');
    expect(entry(html, 'leads')).toContain('href="/leads"');
    expect(entry(html, 'settings')).toContain('href="/settings"');
  });

  it('links the Market for every role, with its label and shortcut (REV-238)', () => {
    for (const html of [render(), render({ canWrite: false })]) {
      expect(entry(html, 'market')).toContain('href="/market"');
      expect(entry(html, 'market')).toContain(`aria-label="${en.rail.market}"`);
      expect(entry(html, 'market')).toContain('aria-keyshortcuts="4"');
    }
    expect(entry(render({ activePage: 'market' }), 'market')).toContain('aria-current="page"');
  });

  it('links Analytics for every role, after the Market, with its label and shortcut 5 (REV-196)', () => {
    for (const html of [render(), render({ canWrite: false })]) {
      expect(entry(html, 'analytics')).toContain('href="/analytics"');
      expect(entry(html, 'analytics')).toContain(`aria-label="${en.rail.analytics}"`);
      expect(entry(html, 'analytics')).toContain('aria-keyshortcuts="5"');
      expect(html.indexOf('data-rail="analytics"')).toBeGreaterThan(
        html.indexOf('data-rail="market"'),
      );
    }
    expect(entry(render({ activePage: 'analytics' }), 'analytics')).toContain(
      'aria-current="page"',
    );
  });

  it('shows the Admin page only to a platform admin (REV-238)', () => {
    expect(render()).not.toContain('data-rail="admin"');
    expect(render({ isPlatformAdmin: false })).not.toContain('data-rail="admin"');
    const html = render({ isPlatformAdmin: true });
    expect(entry(html, 'admin')).toContain('href="/admin"');
    expect(entry(html, 'admin')).toContain(`aria-label="${en.rail.admin}"`);
    expect(entry(render({ isPlatformAdmin: true, activePage: 'admin' }), 'admin')).toContain(
      'aria-current="page"',
    );
  });

  it('gives every entry an aria-label, including Discovery, which is a button', () => {
    const html = render();
    expect(entry(html, 'queue')).toContain(`aria-label="${en.rail.queue}"`);
    expect(entry(html, 'leads')).toContain(`aria-label="${en.rail.leads}"`);
    expect(entry(html, 'settings')).toContain(`aria-label="${en.rail.settings}"`);
    expect(entry(html, 'discovery')).toMatch(/^<button/);
    expect(entry(html, 'discovery')).toContain(`aria-label="${en.rail.discovery}"`);
  });

  it.each(['queue', 'leads', 'settings'] as const)(
    'marks only %s as the current page when it is active',
    (page) => {
      const html = render({ activePage: page });
      expect(html.match(/aria-current="page"/g)).toHaveLength(1);
      expect(entry(html, page)).toContain('aria-current="page"');
    },
  );

  it('marks nothing when the page is not on the rail', () => {
    expect(render({ activePage: null })).not.toContain('aria-current');
  });

  it('shows the Needs-you count on the Review queue entry', () => {
    const html = render({ needsYouCount: 4 });
    expect(entry(html, 'queue')).toContain(
      `aria-label="${en.rail.queueWithCount.replace('{{count}}', '4')}"`,
    );
    expect(html).toMatch(/MuiBadge-badge[^"]*"[^>]*>4</);
  });

  it('hides the badge when nothing needs the operator', () => {
    const html = render({ needsYouCount: 0 });
    expect(html).toMatch(/MuiBadge-invisible/);
    expect(entry(html, 'queue')).toContain(`aria-label="${en.rail.queue}"`);
  });

  it('reports a background discovery search', () => {
    expect(render({ discovery: 'running' })).toContain('MuiCircularProgress');
    expect(entry(render({ discovery: 'ready' }), 'discovery')).toContain(
      `aria-label="${en.rail.discoveryReady}"`,
    );
    expect(entry(render({ discovery: 'failed' }), 'discovery')).toContain(
      `aria-label="${en.header.discoveryFailed}"`,
    );
  });

  it('offers the keyboard shortcuts overlay as a labelled button (REV-47)', () => {
    const shortcuts = entry(render(), 'shortcuts');
    expect(shortcuts).toMatch(/^<button/);
    expect(shortcuts).toContain(`aria-label="${en.shortcuts.title}"`);
    expect(shortcuts).toContain('aria-keyshortcuts="?"');
  });

  it('exposes the shortcut of each entry (REV-97)', () => {
    const html = render();
    expect(entry(html, 'queue')).toContain('aria-keyshortcuts="1"');
    expect(entry(html, 'leads')).toContain('aria-keyshortcuts="2"');
    expect(entry(html, 'settings')).toContain('aria-keyshortcuts="3"');
    expect(entry(html, 'discovery')).toContain('aria-keyshortcuts="D"');
  });

  it('shows the Revamp logo mark instead of a generic icon (REV-75)', () => {
    const html = render();
    const mark = html.match(/<[a-z]+[^>]*data-testid="revamp-logo"[^>]*>/)?.[0] ?? '';
    expect(mark).toMatch(/^<svg/);
    expect(mark).toContain('role="img"');
    expect(mark).toContain('aria-label="Revamp"');
    expect(html).not.toContain('AutoAwesomeIcon');
  });

  it('shows the operator avatar while signed out', () => {
    expect(render()).toContain(`>${en.header.operatorInitials}</div>`);
    expect(render()).not.toContain('data-rail="sign-out"');
  });

  describe('signed in (REV-206)', () => {
    const account = { name: 'Ann Lee', email: 'owner@studio.test', organization: 'Pixel Studio' };

    it('shows the initials of the user, and a labelled sign-out button', () => {
      const html = render({ account });
      expect(html).toContain('>AL</div>');
      expect(entry(html, 'sign-out')).toMatch(/^<button/);
      expect(entry(html, 'sign-out')).toContain(`aria-label="${en.auth.signOut}"`);
    });

    it('uses the first letters of the email when the user has no name', () => {
      expect(
        render({ account: { email: 'owner@studio.test', organization: 'Pixel Studio' } }),
      ).toContain('>OW</div>');
    });
  });
  describe('by role (REV-207)', () => {
    it('shows Find businesses to a role that can write, and by default', () => {
      expect(entry(render(), 'discovery')).toMatch(/^<button/);
      expect(entry(render({ canWrite: true }), 'discovery')).toMatch(/^<button/);
    });

    it('hides Find businesses from a role that cannot write', () => {
      expect(render({ canWrite: false })).not.toContain('data-rail="discovery"');
    });

    it('shows Team only to a role that manages members', () => {
      expect(render()).not.toContain('data-rail="team"');
      expect(render({ canManageMembers: false })).not.toContain('data-rail="team"');
      const html = render({ canManageMembers: true });
      expect(entry(html, 'team')).toContain('href="/team"');
      expect(entry(html, 'team')).toContain(`aria-label="${en.rail.team}"`);
    });

    it('marks Team as the current page on /team', () => {
      const html = render({ activePage: 'team', canManageMembers: true });
      expect(entry(html, 'team')).toContain('aria-current="page"');
      expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    });
  });
});
