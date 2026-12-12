import { LotReservation, type ILotReservationDocument } from '../models/LotReservation.model.js';
import { RightRefund, type IRightRefundDocument } from '../models/RightRefund.model.js';

// REV-234, REV-258: the two unscoped reads of the payment records. The Stripe webhook is public and has no studio: it finds the
// reservation by its PaymentIntent id, or a partial refund by its Stripe refund id (secrets Stripe signed the event for), and
// everything after reads the studio from the record.

export const reservationByPaymentIntent = (
  paymentIntentId: string,
): Promise<ILotReservationDocument | null> => LotReservation.findOne({ paymentIntentId }).exec();

/** REV-258: a partial refund by Stripe's refund id; the event of a partial refund has no studio either */
export const rightRefundByRefundId = (refundId: string): Promise<IRightRefundDocument | null> =>
  RightRefund.findOne({ refundId }).exec();
