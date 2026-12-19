import React, { lazy } from 'react';
import { Navigate, RouteObject, useRoutes } from 'react-router-dom';
import { Layout } from '../components/Layout.js';
import { ReviewQueuePage } from '../pages/ReviewQueuePage.js';
import { LeadRoute } from '../pages/LeadRoute.js';
import { AuthPage } from '../pages/AuthPage.js';
import { RequireAdmin } from './RequireAdmin.js';
import { RequireOwner } from './RequireOwner.js';
import { RequireAuth } from './RequireAuth.js';
import { ROUTES } from './paths.js';
import {
  loadAdminPage,
  loadAnalyticsPage,
  loadAllLeadsPage,
  loadInvitePage,
  loadMarketPage,
  loadMvpPreviewPage,
  loadOwnerCheckPage,
  loadOwnerConfirmPage,
  loadOwnerRequestPage,
  loadOwnerWithdrawPage,
  loadPrivacyPage,
  loadSettingsPage,
  loadTeamPage,
} from './lazyPages.js';

// Every page but the sign-in and the review queue (the first screens) loads its code on first visit (REV-248);
// the Suspense that waits for it is in `Layout` (inside the shell) and `RoutedApp` (outside it)
const AllLeadsPage = lazy(() => loadAllLeadsPage().then((m) => ({ default: m.AllLeadsPage })));
const SettingsPage = lazy(() => loadSettingsPage().then((m) => ({ default: m.SettingsPage })));
const MvpPreviewPage = lazy(() =>
  loadMvpPreviewPage().then((m) => ({ default: m.MvpPreviewPage })),
);
const InvitePage = lazy(() => loadInvitePage().then((m) => ({ default: m.InvitePage })));
const OwnerWithdrawPage = lazy(() =>
  loadOwnerWithdrawPage().then((m) => ({ default: m.OwnerWithdrawPage })),
);
const OwnerCheckPage = lazy(() =>
  loadOwnerCheckPage().then((m) => ({ default: m.OwnerCheckPage })),
);
const OwnerRequestPage = lazy(() =>
  loadOwnerRequestPage().then((m) => ({ default: m.OwnerRequestPage })),
);
const OwnerConfirmPage = lazy(() =>
  loadOwnerConfirmPage().then((m) => ({ default: m.OwnerConfirmPage })),
);
const PrivacyPage = lazy(() => loadPrivacyPage().then((m) => ({ default: m.PrivacyPage })));
const TeamPage = lazy(() => loadTeamPage().then((m) => ({ default: m.TeamPage })));
const AnalyticsPage = lazy(() => loadAnalyticsPage().then((m) => ({ default: m.AnalyticsPage })));
const MarketPage = lazy(() => loadMarketPage().then((m) => ({ default: m.MarketPage })));
const AdminPage = lazy(() => loadAdminPage().then((m) => ({ default: m.AdminPage })));

/**
 * The dashboard's routes (REV-76); a lead's review (REV-77) is a page of its own under All leads. A lead's
 * full-window MVP preview (REV-91) sits outside the app shell.
 */
export const APP_ROUTES: RouteObject[] = [
  { path: ROUTES.login, element: <AuthPage mode="login" /> },
  { path: ROUTES.register, element: <AuthPage mode="register" /> },
  // The join page of an invitation link is public, and also open to a signed-in user (REV-207)
  { path: ROUTES.invite, element: <InvitePage /> },
  // The owner's withdrawal link is public: no session, the token in the fragment is the credential (REV-258)
  { path: ROUTES.ownerWithdraw, element: <OwnerWithdrawPage /> },
  // The owner's check, its private request page and the emailed confirmation link are public too (REV-259): no rail, no studio
  { path: ROUTES.ownerCheck, element: <OwnerCheckPage /> },
  { path: ROUTES.ownerRequest, element: <OwnerRequestPage /> },
  { path: ROUTES.ownerConfirm, element: <OwnerConfirmPage /> },
  // The privacy notice is public (REV-176): no session, linked from every public page, the sign-in pages and the emails
  { path: ROUTES.privacy, element: <PrivacyPage /> },
  {
    // Everything else needs a session (REV-206)
    element: <RequireAuth />,
    children: [
      { path: ROUTES.leadPreview, element: <MvpPreviewPage /> },
      {
        path: ROUTES.queue,
        element: <Layout />,
        children: [
          { index: true, element: <ReviewQueuePage /> },
          { path: ROUTES.leads, element: <AllLeadsPage /> },
          { path: ROUTES.lead, element: <LeadRoute /> },
          { path: ROUTES.market, element: <MarketPage /> },
          { path: ROUTES.analytics, element: <AnalyticsPage /> },
          { path: ROUTES.settings, element: <SettingsPage /> },
          // Members and invitations are for owners (REV-207)
          { element: <RequireOwner />, children: [{ path: ROUTES.team, element: <TeamPage /> }] },
          // The Admin page is for platform admins; anyone else goes to the queue (REV-238)
          { element: <RequireAdmin />, children: [{ path: ROUTES.admin, element: <AdminPage /> }] },
          { path: '*', element: <Navigate to={ROUTES.queue} replace /> },
        ],
      },
    ],
  },
];

export const AppRoutes: React.FC = () => useRoutes(APP_ROUTES);
