import { Router } from 'express';
import healthRoutes from './health.routes.js';
import { createAuthRoutes } from './auth.routes.js';
import invitationRoutes from './invitation.routes.js';
import organizationRoutes from './organization.routes.js';
import senderRoutes from './sender.routes.js';
import leadRoutes from './lead.routes.js';
import auditRoutes from './audit.routes.js';
import mvpRoutes from './mvp.routes.js';
import outreachRoutes from './outreach.routes.js';
import trackRoutes from './track.routes.js';
import discoveryRoutes from './discovery.routes.js';
import adminRoutes from './admin.routes.js';
import interestRoutes from './interest.routes.js';
import reservationRoutes from './reservation.routes.js';
import paymentWebhookRoutes from './payment-webhook.routes.js';
import { createPublicRoutes } from './public.routes.js';
import { createLotRoutes } from './lot.routes.js';
import {
  requireAuth,
  requireAuthUnless,
  requireOwner,
  requirePlatformAdmin,
  requireWriter,
} from '../middlewares/requireAuth.js';

const router = Router();

// REV-206: every route needs a session token except the ones mounted without `requireAuth` below. The list of
// public routes is also written out in routes/__tests__/route-auth.spec.ts, so a new route fails that test
// until it is classified.

// Public: liveness check, register and login (`/auth/me` guards itself)
router.use('/', healthRoutes);
router.use('/auth', createAuthRoutes());
// Public: the join page reads an invitation by its token; accepting one guards itself (`/invitations/:token/accept`)
router.use('/invitations', invitationRoutes);
// Public: called by email recipients and by the generated MVP pages, which carry a campaign token
router.use('/track', trackRoutes);

// Public (REV-254): a business owner's check of their own site, no account; guarded by a Turnstile captcha and per-IP and per-domain limits
router.use('/public', createPublicRoutes());

// REV-232: platform audits and lots; only users listed in PLATFORM_ADMIN_EMAILS (a studio owner who is not gets 403)
router.use('/admin', requireAuth, requirePlatformAdmin, adminRoutes);

// REV-233: masked lot listings for every studio member (a viewer reads), rate limited per studio
router.use('/lots', requireAuth, requireWriter, createLotRoutes());

// REV-234: a studio's reservations of lots (every member reads, owner and operator cancel)
router.use('/reservations', requireAuth, requireWriter, reservationRoutes);
// Public: Stripe's webhook, authenticated by its signature on the raw body (`app.ts` skips the JSON parser for it)
router.use('/payments', paymentWebhookRoutes);

// REV-236: a studio's own interests; every member reads, owner and operator write
router.use('/interests', requireAuth, requireWriter, interestRoutes);

// REV-221: the studio's sender is set by the owner (before the generic /organization mount)
router.use('/organization/sender', requireAuth, requireOwner, senderRoutes);
// REV-207: members and invitations of the caller's organization are for owners
router.use('/organization', requireAuth, requireOwner, organizationRoutes);

// REV-207: every non-GET request on these mounts needs the owner or operator role (`requireWriter`); a viewer reads
router.use('/leads', requireAuth, requireWriter, leadRoutes);
router.use('/audits', requireAuth, requireWriter, auditRoutes);
router.use('/outreach', requireAuth, requireWriter, outreachRoutes);
router.use('/discovery', requireAuth, requireWriter, discoveryRoutes);
// Public: GET /mvp/preview/:slug is loaded in an iframe, which cannot send a header; the rest of /mvp is guarded
router.use(
  '/mvp',
  requireAuthUnless((req) => req.method === 'GET' && /^\/preview\/[^/]+$/.test(req.path)),
  requireWriter,
  mvpRoutes,
);

export default router;
