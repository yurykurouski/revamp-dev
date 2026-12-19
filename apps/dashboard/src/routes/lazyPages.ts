import type { RailPage } from './paths.js';

/**
 * The import of each lazy page (REV-248). The routes build their `lazy()` pages from these functions and the rail
 * preloads through the same ones, so both share one module request.
 */
export const loadAllLeadsPage = () => import('../pages/AllLeadsPage.js');
export const loadSettingsPage = () => import('../pages/SettingsPage.js');
export const loadMvpPreviewPage = () => import('../pages/MvpPreviewPage.js');
export const loadInvitePage = () => import('../pages/InvitePage.js');
export const loadOwnerWithdrawPage = () => import('../pages/OwnerWithdrawPage.js');
export const loadOwnerCheckPage = () => import('../pages/OwnerCheckPage.js');
export const loadOwnerRequestPage = () => import('../pages/OwnerRequestPage.js');
export const loadOwnerConfirmPage = () => import('../pages/OwnerConfirmPage.js');
export const loadPrivacyPage = () => import('../pages/PrivacyPage.js');
export const loadTeamPage = () => import('../pages/TeamPage.js');
export const loadMarketPage = () => import('../pages/MarketPage.js');
export const loadAnalyticsPage = () => import('../pages/AnalyticsPage.js');
export const loadAdminPage = () => import('../pages/AdminPage.js');

/** The loader of each rail page that is lazy; the queue is in the entry chunk, so it has none */
export const RAIL_PAGE_LOADERS: Partial<Record<RailPage, () => Promise<unknown>>> = {
  leads: loadAllLeadsPage,
  market: loadMarketPage,
  analytics: loadAnalyticsPage,
  settings: loadSettingsPage,
  team: loadTeamPage,
  admin: loadAdminPage,
};

/**
 * Starts loading a rail page's chunk when the operator shows intent (hover, focus, press), so the click finds it
 * loaded: React Router navigates in a transition and keeps the old page on screen until the chunk arrives. A failed
 * preload is silent; the navigation itself surfaces the error through the error boundary.
 */
export function preloadRailPage(page: RailPage): void {
  void RAIL_PAGE_LOADERS[page]?.().catch(() => {});
}
