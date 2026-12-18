import { Router } from 'express';
import { EditMvpSchema, GenerateMvpSchema, UpdateMvpTokensSchema } from '@revamp/validation';
import { validateBody } from '../middlewares/validate.js';
import {
  changeMvp,
  generateMvp,
  getMvp,
  listProviders,
  previewMvp,
  restoreMvpVersion,
  updateMvpTokens,
} from '../controllers/mvp.controller.js';

const router = Router();

// GET /mvp/providers: LLM providers/models for MVP generation and whether each can run (REV-32)
router.get('/providers', listProviders);

// POST /mvp/generate
router.post('/generate', validateBody(GenerateMvpSchema), generateMvp);

// GET /mvp/:id (lookup by ID, leadId, or slug). Never by audit id: several studios' MVPs can be built from one shared
// audit (REV-208)
router.get('/:id', getMvp);

// GET /mvp/preview/:slug (with sandboxing security headers)
router.get('/preview/:slug', previewMvp);

// POST /mvp/:id/edit: the operator describes a change in their own words; the model returns the whole page with it,
// checked like a generation, and the page is re-published as a new version (REV-139). The request waits for the result.
router.post('/:id/edit', validateBody(EditMvpSchema), changeMvp);

// PATCH /mvp/:id/tokens: the operator's palette and fonts over the model's theme (REV-139); readable text and a listed
// font pairing are required by the schema. The stored page is re-finished and re-published; no model call, no version.
router.patch('/:id/tokens', validateBody(UpdateMvpTokensSchema), updateMvpTokens);

// POST /mvp/:id/versions/:n/restore: re-publishes a stored version of the page, with the current palette and fonts, as
// a new version (REV-139); a version that no longer fits the audit (contacts, images) is refused with its problems.
router.post('/:id/versions/:n/restore', restoreMvpVersion);

export default router;
