import { Router } from 'express';
import { TriggerAuditSchema } from '@revamp/validation';
import { validateBody } from '../middlewares/validate.js';
import { triggerAudit, getAudit } from '../controllers/audit.controller.js';

const router = Router();

// POST /audits/trigger - Trigger or re-trigger audit for lead
router.post('/trigger', validateBody(TriggerAuditSchema), triggerAudit);

// GET /audits/:id - Get audit results
router.get('/:id', getAudit);

export default router;
