import { Router } from 'express';
import { buildOpenApiDocument } from '../openapi/index.js';

const router = Router();
let document: Record<string, unknown> | undefined;

// REV-178: the API describes itself. Public (no studio data), built once per process because the registry is code,
// and cached by clients for five minutes; it goes through the API-wide limiter like every other route.
router.get('/openapi.json', (_req, res) => {
  document ??= buildOpenApiDocument();
  res.set('Cache-Control', 'public, max-age=300').json(document);
});

export default router;
