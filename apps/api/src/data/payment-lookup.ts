import { LotReservation, type ILotReservationDocument } from '../models/LotReservation.model.js';

// REV-234: the one unscoped read of a reservation. The Stripe webhook is public and has no studio: it finds the
// reservation by its PaymentIntent id (a secret Stripe signed the event for) and everything after reads the studio from it.

export const reservationByPaymentIntent = (paymentIntentId: string): Promise<ILotReservationDocument | null> =>
  LotReservation.findOne({ paymentIntentId }).exec();
