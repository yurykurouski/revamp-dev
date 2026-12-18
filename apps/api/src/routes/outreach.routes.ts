import { Router } from 'express';
import {
  ApproveOutreachSchema,
  RejectOutreachSchema,
  SaveOutreachDraftSchema,
  TestEmailOutreachSchema,
} from '@revamp/validation';
import { validateBody } from '../middlewares/validate.js';
import {
  approveOutreach,
  getOutbox,
  getSender,
  listPending,
  rejectOutreach,
  saveDraft,
  sendTestEmail,
} from '../controllers/outreach.controller.js';

const router = Router();

// GET /outreach/sender - The caller's studio sender, for every role (REV-221). Reads the caller's own organization only
router.get('/sender', getSender);

// GET /outreach/:id/outbox - The simulated email recorded for the lead (REV-221). Writes nothing: viewing it is not an
// open or a click, and nothing in it is loaded from the network by the dashboard
router.get('/:id/outbox', getOutbox);

// GET /outreach/pending - Pending approval drafts
router.get('/pending', listPending);

// PUT /outreach/:id/draft - Save the operator's draft on the lead (REV-196). Writes the draft only: no status change,
// no campaign, no queue, nothing is sent
router.put('/:id/draft', validateBody(SaveOutreachDraftSchema), saveDraft);

// POST /outreach/:id/approve - HITL Manual Approval Gate
router.post('/:id/approve', validateBody(ApproveOutreachSchema), approveOutreach);

// POST /outreach/:id/reject - Reject draft
router.post('/:id/reject', validateBody(RejectOutreachSchema), rejectOutreach);

// POST /outreach/:id/test - Simulate sending the current draft to the operator (REV-60, REV-221). It goes to the operator,
// not the lead, so it is not HITL-gated, it never changes the lead or its campaign, and nothing is delivered.
router.post('/:id/test', validateBody(TestEmailOutreachSchema), sendTestEmail);

export default router;
