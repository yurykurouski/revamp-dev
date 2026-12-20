import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
  useTheme,
} from '@mui/material';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
// `/pure` loads Stripe.js only when `loadStripe` is called, not on every page of the dashboard
import { loadStripe } from '@stripe/stripe-js/pure';
import type { Stripe } from '@stripe/stripe-js';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { IMaskedLot, Serialized } from '@revamp/shared-types';
import { ApiError, marketApi } from '../../api/client.js';
import { invalidateAfterPurchase, LOTS_QUERY_KEY, useReservation } from '../../hooks/useMarket.js';
import { useNow } from '../../hooks/useNow.js';
import { useOpenLead } from '../../hooks/useOpenLead.js';
import { formatMoney } from '../../i18n/languages.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { marketErrorMessage } from '../../utils/marketErrors.js';
import { nicheLabel } from '../../utils/marketFormat.js';
import { VerifiedOwnerChip } from './VerifiedOwnerChip.js';
import { OfferKindChip } from '../OfferKindChip.js';
import {
  CHECK_TIMEOUT_MS,
  canPay,
  initialPurchase,
  purchaseReducer,
  secondsLeft,
  shouldPoll,
  type PurchaseEvent,
  type PurchaseState,
} from '../../utils/purchaseFlow.js';

/** One Stripe.js load per publishable key */
const stripeByKey = new Map<string, Promise<Stripe | null>>();
const stripeFor = (key: string): Promise<Stripe | null> => {
  let promise = stripeByKey.get(key);
  if (!promise) {
    promise = loadStripe(key);
    stripeByKey.set(key, promise);
  }
  return promise;
};

/** How long after an expiry the listing is refreshed once more (the worker expires the reservation a few seconds late) */
const RELEASE_REFRESH_MS = 5000;

const clock = (seconds: number): string =>
  `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

interface PaymentFormProps {
  state: PurchaseState;
  dispatch: React.Dispatch<PurchaseEvent>;
  amountLabel: string;
  now: number;
  onCancel: () => void;
}

/** The card form: Stripe's Payment Element handles every card detail, this app never sees one */
const PaymentForm: React.FC<PaymentFormProps> = ({
  state,
  dispatch,
  amountLabel,
  now,
  onCancel,
}) => {
  const { t } = useTranslation();
  const stripe = useStripe();
  const elements = useElements();
  const confirming = state.step === 'confirming';

  const pay = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!stripe || !elements || !canPay(state, Date.now())) return;
    dispatch({ type: 'payStarted' });
    try {
      const result = await stripe.confirmPayment({ elements, redirect: 'if_required' });
      if (result.error) {
        // A decline or a failed 3-D Secure check: the reservation stays pending until it ends, the form stays
        dispatch({ type: 'payFailed', message: result.error.message || t('market.buy.payFailed') });
      } else {
        dispatch({ type: 'paid', now: Date.now() });
      }
    } catch {
      // Stripe throws on integration errors; the form must not stay locked in `confirming`
      dispatch({ type: 'payFailed', message: t('market.buy.payFailed') });
    }
  };

  return (
    <Box component="form" onSubmit={pay} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Typography
        variant="body2"
        component="div"
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('market.buy.timeLeft')}{' '}
        <Box
          component="span"
          data-testid="countdown"
          sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, color: 'text.primary' }}
        >
          {clock(secondsLeft(state, now))}
        </Box>
      </Typography>
      <PaymentElement />
      {state.payError && <Alert severity="error">{state.payError}</Alert>}
      <Typography
        variant="caption"
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('market.buy.cardNotice')}
      </Typography>
      <DialogActions sx={{ px: 0 }}>
        <Button onClick={onCancel} disabled={confirming}>
          {t('market.buy.cancel')}
        </Button>
        <Button
          type="submit"
          variant="contained"
          disabled={!stripe || !elements || confirming || !canPay(state, now)}
        >
          {confirming ? t('market.buy.paying') : t('market.buy.pay', { amount: amountLabel })}
        </Button>
      </DialogActions>
    </Box>
  );
};

interface BuyLotDialogProps {
  lot: Serialized<IMaskedLot>;
  onClose: () => void;
}

/**
 * Buys a lot (REV-238): reserves it, takes the card through Stripe's Payment Element, then waits for the check of the
 * site and shows the lead, or the refund and why. The steps live in `purchaseReducer`; this component only connects
 * them to the API, Stripe and the clock. Mount it with `key={lot.id}` so each lot starts a fresh flow.
 */
export const BuyLotDialog: React.FC<BuyLotDialogProps> = ({ lot, onClose }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const queryClient = useQueryClient();
  const language = useLanguageStore((s) => s.language);
  const openLead = useOpenLead();
  const [state, dispatch] = useReducer(purchaseReducer, initialPurchase);
  const now = useNow(1000);
  const [publishableKey, setPublishableKey] = useState<string | undefined>();
  const [clientSecret, setClientSecret] = useState<string | undefined>();
  const [stripeFailed, setStripeFailed] = useState(false);
  const mounted = useRef(true);
  const startedFor = useRef<string | null>(null);

  // Reserve once per lot. A reservation that arrives after the dialog was closed is canceled at once, so the lot is not held for nothing
  useEffect(() => {
    mounted.current = true;
    if (startedFor.current !== lot.id) {
      startedFor.current = lot.id;
      marketApi.reserve(lot.id).then(
        (reservation) => {
          if (!mounted.current) {
            void marketApi.cancelReservation(reservation.reservationId).catch(() => undefined);
            return;
          }
          if (!reservation.publishableKey) {
            // Without the key the card form cannot be shown; the operator sees the same refusal as an unconfigured platform
            void marketApi.cancelReservation(reservation.reservationId).catch(() => undefined);
            dispatch({
              type: 'reserveFailed',
              error: new ApiError('Payments are not configured', 503, 'PAYMENTS_NOT_CONFIGURED'),
            });
            return;
          }
          setPublishableKey(reservation.publishableKey);
          setClientSecret(reservation.clientSecret);
          dispatch({ type: 'reserved', reservation });
        },
        (error: unknown) => {
          if (mounted.current) dispatch({ type: 'reserveFailed', error });
        },
      );
    }
    return () => {
      mounted.current = false;
    };
  }, [lot.id]);

  // The countdown ends the reservation exactly at its time, not at the next clock tick
  useEffect(() => {
    if (state.step !== 'paying' || !state.expiresAt) return;
    const id = setTimeout(
      () => dispatch({ type: 'tick', now: Date.now() }),
      Math.max(0, Date.parse(state.expiresAt) - Date.now()),
    );
    return () => clearTimeout(id);
  }, [state.step, state.expiresAt]);

  // After the payment the dialog waits three minutes for the check, then says the check goes on
  useEffect(() => {
    if (state.step !== 'checking' || state.timedOut || state.checkingSince === undefined) return;
    const id = setTimeout(
      () => dispatch({ type: 'tick', now: Date.now() }),
      Math.max(0, state.checkingSince + CHECK_TIMEOUT_MS - Date.now()),
    );
    return () => clearTimeout(id);
  }, [state.step, state.timedOut, state.checkingSince]);

  const reservation = useReservation(state.reservationId, shouldPoll(state));
  useEffect(() => {
    if (reservation.data) dispatch({ type: 'reservation', view: reservation.data });
  }, [reservation.data, reservation.dataUpdatedAt]);

  // Whatever ended the flow, the listing is out of date; a bought lot also changes the leads
  const refreshed = useRef(false);
  useEffect(() => {
    if (refreshed.current) return;
    if (state.step === 'done') {
      refreshed.current = true;
      invalidateAfterPurchase(queryClient);
    } else if (state.step === 'refunded' || state.step === 'expired' || state.step === 'failed') {
      refreshed.current = true;
      void queryClient.invalidateQueries({ queryKey: LOTS_QUERY_KEY });
    }
  }, [state.step, queryClient]);

  const stripePromise = useMemo(
    () => (publishableKey ? stripeFor(publishableKey) : undefined),
    [publishableKey],
  );
  useEffect(() => {
    if (!stripePromise) return;
    let live = true;
    stripePromise.then(
      (stripe) => live && !stripe && setStripeFailed(true),
      () => live && setStripeFailed(true),
    );
    return () => {
      live = false;
    };
  }, [stripePromise]);

  const appearance = useMemo(
    () => ({
      theme: theme.palette.mode === 'dark' ? ('night' as const) : ('stripe' as const),
      variables: {
        colorPrimary: theme.palette.primary.main,
        colorBackground: theme.palette.background.paper,
        colorText: theme.palette.text.primary,
        colorDanger: theme.palette.error.main,
        fontFamily: theme.typography.fontFamily ?? 'sans-serif',
        borderRadius: `${theme.shape.borderRadius}px`,
      },
    }),
    [theme],
  );

  // Closing always refreshes the listing: the lot may be open again or gone
  const close = () => {
    void queryClient.invalidateQueries({ queryKey: LOTS_QUERY_KEY });
    onClose();
  };

  // The worker releases an expired reservation a few seconds after `expiresAt`, so the refresh at the moment of expiry
  // can still miss the lot; refresh once more shortly after
  useEffect(() => {
    if (state.step !== 'expired') return;
    const id = setTimeout(
      () => void queryClient.invalidateQueries({ queryKey: LOTS_QUERY_KEY }),
      RELEASE_REFRESH_MS,
    );
    return () => clearTimeout(id);
  }, [state.step, queryClient]);

  const cancelAndClose = () => {
    if (state.step === 'paying' && state.reservationId)
      void marketApi.cancelReservation(state.reservationId).catch(() => undefined);
    close();
  };

  const amountLabel = formatMoney(
    state.amountCents ?? lot.priceCents,
    state.currency ?? lot.currency,
    language,
  );
  const niche = nicheLabel(t, lot.niche);
  const showForm =
    (state.step === 'paying' || state.step === 'confirming') &&
    !!stripePromise &&
    !!clientSecret &&
    !stripeFailed;

  return (
    <Dialog
      open
      onClose={state.step === 'confirming' ? undefined : cancelAndClose}
      maxWidth="sm"
      fullWidth
      aria-labelledby="buy-lot-title"
    >
      <DialogTitle id="buy-lot-title">{t('market.buy.title')}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Box>
          <Typography variant="subtitle1">
            {t('market.buy.summary', { niche, city: lot.city, band: lot.band })}
          </Typography>
          {lot.verifiedOwnerRequest === true && (
            <Box sx={{ mt: 0.5 }}>
              <VerifiedOwnerChip />
            </Box>
          )}
          {lot.offer === 'standards' && (
            <Box sx={{ mt: 0.5 }}>
              <OfferKindChip kind={lot.offer} hint={t('market.lot.standardsOfferHint')} />
            </Box>
          )}
          <Typography variant="h6" component="p">
            {amountLabel}
          </Typography>
        </Box>

        {state.step === 'reserving' && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }} role="status">
            <CircularProgress size={18} />
            <Typography variant="body2">{t('market.buy.reserving')}</Typography>
          </Box>
        )}

        {state.step === 'failed' && (
          <Alert severity="error">{marketErrorMessage(t, state.error)}</Alert>
        )}

        {stripeFailed && (state.step === 'paying' || state.step === 'confirming') && (
          <Alert severity="error">{t('market.buy.stripeUnavailable')}</Alert>
        )}

        {showForm && (
          <Elements stripe={stripePromise} options={{ clientSecret, appearance }}>
            <PaymentForm
              state={state}
              dispatch={dispatch}
              amountLabel={amountLabel}
              now={now.getTime()}
              onCancel={cancelAndClose}
            />
          </Elements>
        )}

        {state.step === 'expired' && <Alert severity="warning">{t('market.buy.expired')}</Alert>}

        {state.step === 'checking' && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }} role="status">
            {!state.timedOut && <CircularProgress size={18} />}
            <Typography variant="body2">
              {state.timedOut
                ? t('market.buy.timeout')
                : state.paid
                  ? t('market.buy.paid')
                  : t('market.buy.checking')}
            </Typography>
          </Box>
        )}

        {state.step === 'done' && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Alert severity="success">{t('market.buy.done')}</Alert>
            {state.mvpQueued === false && (
              <Alert severity="info">{t('market.buy.generateHint')}</Alert>
            )}
          </Box>
        )}

        {state.step === 'refunded' && (
          <Alert severity="info">{t(`market.buy.refunds.${state.refundText ?? 'generic'}`)}</Alert>
        )}
      </DialogContent>

      {!showForm && (
        <DialogActions>
          {state.step === 'done' && state.leadId && (
            <Button
              variant="contained"
              onClick={() => {
                openLead(state.leadId!);
                close();
              }}
            >
              {t('market.buy.openLead')}
            </Button>
          )}
          <Button onClick={close}>{t('market.buy.close')}</Button>
        </DialogActions>
      )}
    </Dialog>
  );
};
