import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { AppError } from '../middlewares/errorHandler.js';
import { handleStripeEvent } from '../services/payments/purchase.service.js';
import { getPaymentGateway } from '../services/payments/stripe-gateway.js';

// REV-234: `POST /payments/webhook`, public: Stripe calls it and the signature is the credential. The signature covers the
// exact bytes of the body, so this route reads it raw (`app.ts` keeps `express.json` away from this path).
const router = Router();

router.post(
  '/webhook',
  express.raw({ type: 'application/json', limit: '1mb' }),
  (req: Request, res: Response, next: NextFunction): void => {
    const gateway = getPaymentGateway();
    if (!gateway) {
      next(
        new AppError(503, 'PAYMENTS_NOT_CONFIGURED', 'Payments are not configured on this server'),
      );
      return;
    }
    const signature = req.header('stripe-signature');
    if (!signature || !Buffer.isBuffer(req.body)) {
      next(
        new AppError(
          400,
          'INVALID_WEBHOOK_SIGNATURE',
          'The webhook signature is missing or invalid',
        ),
      );
      return;
    }
    let event;
    try {
      event = gateway.constructEvent(req.body, signature);
    } catch (error) {
      if (error instanceof AppError) {
        next(error);
        return;
      }
      next(
        new AppError(
          400,
          'INVALID_WEBHOOK_SIGNATURE',
          'The webhook signature is missing or invalid',
        ),
      );
      return;
    }
    handleStripeEvent(event, gateway).then(
      () => void res.status(200).json({ success: true }),
      (error: unknown) => {
        // Stripe retries on a 5xx; every step of the handler is idempotent
        console.error(
          `[Payments] Webhook event ${event.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        next(error);
      },
    );
  },
);

export default router;
