import { Router, type NextFunction, type Request, type Response } from 'express';
import { listExhaustedRefunds } from '@revamp/db';
import {
  AdminLotsQuerySchema,
  AdminPlatformEmailsQuerySchema,
  AdminScansQuerySchema,
  CreateLotSchema,
  CreateScanSchema,
  CreatePlatformAuditSchema,
  InterestDemandQuerySchema,
  OpenLotSchema,
  PrivacyEraseSchema,
  PrivacySubjectSchema,
  SimulationRequestSchema,
  type InterestDemandQuery,
  type SimulationRequest,
} from '@revamp/validation';
import { validateBody, validateQuery } from '../middlewares/validate.js';
import { listInterestDemand } from '../data/interest-demand.js';
import {
  createLotForBusiness,
  getPlatformAudit,
  listLots,
  openLot,
  requestPlatformAudit,
  withdrawLot,
} from '../services/lot.service.js';
import { listOutbox } from '../services/owner-confirmation.service.js';
import { listScans, requestAdminScan } from '../services/scan.service.js';
import { lotPriceSettings } from '../config/env.js';
import {
  erasePrivacySubject,
  exportPrivacySubject,
  lookupPrivacySubject,
} from '../services/privacy.service.js';
import { runSimulation } from '../simulation/index.js';

// REV-232: platform admin routes, mounted behind `requireAuth` and `requirePlatformAdmin`. They touch platform-owned
// records (shared audits, lots), never a studio's leads.
const router = Router();

const handler =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

router.post(
  '/platform-audits',
  validateBody(CreatePlatformAuditSchema),
  handler(async (req, res) => {
    const data = await requestPlatformAudit(req.body);
    res.status(data.queued ? 201 : 200).json({ success: true, data });
  }),
);

router.get(
  '/platform-audits/:id',
  handler(async (req, res) => {
    res.status(200).json({ success: true, data: await getPlatformAudit(String(req.params['id'])) });
  }),
);

router.post(
  '/lots',
  validateBody(CreateLotSchema),
  handler(async (req, res) => {
    res.status(201).json({ success: true, data: await createLotForBusiness(req.body.businessId) });
  }),
);

router.get(
  '/lots',
  validateQuery(AdminLotsQuerySchema),
  handler(async (req, res) => {
    const { data, pagination } = await listLots(req.query as never);
    res.status(200).json({ success: true, data, pagination });
  }),
);

router.post(
  '/lots/:id/open',
  validateBody(OpenLotSchema),
  handler(async (req, res) => {
    res
      .status(200)
      .json({ success: true, data: await openLot(String(req.params['id']), req.body.releaseAt) });
  }),
);

router.post(
  '/lots/:id/withdraw',
  handler(async (req, res) => {
    res.status(200).json({ success: true, data: await withdrawLot(String(req.params['id'])) });
  }),
);

// REV-237: scan a niche and city on demand (no demand threshold needed) and list the scans, newest first
router.post(
  '/scans',
  validateBody(CreateScanSchema),
  handler(async (req, res) => {
    res
      .status(201)
      .json({ success: true, data: await requestAdminScan(req.body, req.auth!.userId) });
  }),
);

router.get(
  '/scans',
  validateQuery(AdminScansQuerySchema),
  handler(async (req, res) => {
    const { data, pagination } = await listScans(req.query as never);
    res.status(200).json({ success: true, data, pagination });
  }),
);

// REV-255: the simulated platform outbox (the owner's confirmation emails), newest first
router.get(
  '/platform-emails',
  validateQuery(AdminPlatformEmailsQuerySchema),
  handler(async (req, res) => {
    const { data, pagination } = await listOutbox(req.query as never);
    res.status(200).json({ success: true, data, pagination });
  }),
);

// REV-236: demand per niche and city as counts of distinct studios; names none
router.get(
  '/demand',
  validateQuery(InterestDemandQuerySchema),
  handler(async (req, res) => {
    const { niche, minStudios } = req.query as unknown as InterestDemandQuery;
    res.status(200).json({
      success: true,
      data: await listInterestDemand({ niche, minStudios: minStudios ?? 1 }),
    });
  }),
);

// REV-241: full refunds whose three retries failed, newest failure first; the admin refunds them in the Stripe dashboard
// (`refund.updated` succeeded then finishes the reservation and drops it from this list). The read is in `@revamp/db`
// because the tenant guard keeps `LotReservation` and `LedgerEntry` out of the API
router.get(
  '/refunds/failed',
  handler(async (_req, res) => {
    res.status(200).json({ success: true, data: await listExhaustedRefunds() });
  }),
);

// REV-239: the synthetic market simulation; pure and seeded (no database, no model), sizes bounded by the schema
router.post(
  '/simulations',
  validateBody(SimulationRequestSchema),
  handler(async (req, res) => {
    res.status(200).json({
      success: true,
      data: runSimulation(req.body as SimulationRequest, lotPriceSettings),
    });
  }),
);

// REV-295: data-subject requests. Platform admins only (the mount adds `requirePlatformAdmin`); every call writes one
// `privacyrequests` record with the HMAC of the subject, never the address. `export` answers the usual envelope with a
// `Content-Disposition: attachment`, so the dashboard saves it as a file.
router.post(
  '/privacy/lookup',
  validateBody(PrivacySubjectSchema),
  handler(async (req, res) => {
    res
      .status(200)
      .json({ success: true, data: await lookupPrivacySubject(req.body, req.auth!.userId) });
  }),
);

router.post(
  '/privacy/export',
  validateBody(PrivacySubjectSchema),
  handler(async (req, res) => {
    const data = await exportPrivacySubject(req.body, req.auth!.userId);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="privacy-export-${data.requestId}.json"`,
    );
    res.status(200).json({ success: true, data });
  }),
);

router.post(
  '/privacy/erase',
  validateBody(PrivacyEraseSchema),
  handler(async (req, res) => {
    const body = req.body as { confirm: string; email?: string; domain?: string };
    const subject = body.email !== undefined ? { email: body.email } : { domain: body.domain };
    res
      .status(200)
      .json({ success: true, data: await erasePrivacySubject(subject, req.auth!.userId) });
  }),
);

export default router;
