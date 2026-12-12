import { Router, type NextFunction, type Request, type Response } from 'express';
import { canWrite } from '@revamp/shared-types';
import { ReservationIdParamsSchema } from '@revamp/validation';
import { validateParams } from '../middlewares/validate.js';
import {
  cancelReservationForStudio,
  getReservationForStudio,
} from '../services/payments/purchase.service.js';

// REV-234: a studio's own reservations. Mounted behind `requireAuth` and `requireWriter`: every member reads, owner and
// operator cancel. Another studio's reservation is a 404 (`req.tenant`).
const router = Router();

const handler =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

router.get(
  '/:id',
  validateParams(ReservationIdParamsSchema),
  handler(async (req, res) => {
    res.status(200).json({
      success: true,
      data: await getReservationForStudio(
        req.tenant!,
        String(req.params['id']),
        canWrite(req.auth!.role),
      ),
    });
  }),
);

router.post(
  '/:id/cancel',
  validateParams(ReservationIdParamsSchema),
  handler(async (req, res) => {
    res.status(200).json({
      success: true,
      data: await cancelReservationForStudio(req.tenant!, String(req.params['id'])),
    });
  }),
);

export default router;
