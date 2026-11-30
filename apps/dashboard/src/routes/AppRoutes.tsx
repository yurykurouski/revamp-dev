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

// Every page but the sign-in and the review queue (the first screens) loads its code on first visit (REV-248);
// the Suspense that waits for it is in `Layout` (inside the shell) and `RoutedApp` (outside it)
const AllLeadsPage = lazy(() => import('../pages/AllLeadsPage.js').then((m) => ({ default: m.AllLeadsPage })));
const SettingsPage = lazy(() => import('../pages/SettingsPage.js').then((m) => ({ default: m.SettingsPage })));
const MvpPreviewPage = lazy(() => import('../pages/MvpPreviewPage.js').then((m) => ({ default: m.MvpPreviewPage })));
const InvitePage = lazy(() => import('../pages/InvitePage.js').then((m) => ({ default: m.InvitePage })));
const TeamPage = lazy(() => import('../pages/TeamPage.js').then((m) => ({ default: m.TeamPage })));
const MarketPage = lazy(() => import('../pages/MarketPage.js').then((m) => ({ default: m.MarketPage })));
const AdminPage = lazy(() => import('../pages/AdminPage.js').then((m) => ({ default: m.AdminPage })));

/**
 * The dashboard's routes (REV-76); a lead's review (REV-77) is a page of its own under All leads. A lead's
 * full-window MVP preview (REV-91) sits outside the app shell.
 */
export const APP_ROUTES: RouteObject[] = [
  { path: ROUTES.login, element: <AuthPage mode="login" /> },
  { path: ROUTES.register, element: <AuthPage mode="register" /> },
  // The join page of an invitation link is public, and also open to a signed-in user (REV-207)
  { path: ROUTES.invite, element: <InvitePage /> },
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
