import { Router, type NextFunction, type Request, type Response } from 'express';
import { CreateInterestSchema, InterestIdParamsSchema } from '@revamp/validation';
import { validateBody, validateParams } from '../middlewares/validate.js';
import { createInterest, deleteInterest, listInterests } from '../services/interest.service.js';

// REV-236: a studio's own interests. Mounted behind `requireAuth` and `requireWriter`: every member reads, owner and
// operator write. Every call goes through `req.tenant`, so another studio's interest is a 404.
const router = Router();

const handler =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

router.get(
  '/',
  handler(async (req, res) => {
    res.status(200).json({ success: true, data: await listInterests(req.tenant!) });
  }),
);

router.post(
  '/',
  validateBody(CreateInterestSchema),
  handler(async (req, res) => {
    res
      .status(201)
      .json({ success: true, data: await createInterest(req.tenant!, req.auth!.userId, req.body) });
  }),
);

router.delete(
  '/:id',
  validateParams(InterestIdParamsSchema),
  handler(async (req, res) => {
    await deleteInterest(req.tenant!, String(req.params['id']));
    res.status(200).json({ success: true });
  }),
);

export default router;
