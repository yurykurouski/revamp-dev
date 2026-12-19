import { createHmac } from 'node:crypto';
import { LotError, recordOwnerConsent } from '@revamp/db';
import {
  OWNER_CONSENT_TEXT_VERSION,
  renderOwnerConsentText,
  type IOwnerCheckView,
  type OwnerConsentTextVersion,
} from '@revamp/shared-types';
import {
  OWNER_CONSENTABLE,
  lotBandFromNeed,
  priceFromAudit,
  type OwnerConsent,
} from '@revamp/validation';
import { inboundLotPriceCents, inboundPlacement, lotPriceSettings } from '../config/env.js';
import { AppError } from '../middlewares/errorHandler.js';
import { Audit } from '../models/Audit.model.js';
import { rateLimitIpKey } from './ip-address.js';
import { getOwnerCheck, ipHashKey, loadOwnerRequest } from './owner-check.service.js';

// REV-257: the owner's explicit consent to be contacted by one studio. Only this call creates an inbound lot, and only
// `recordOwnerConsent` (`@revamp/db`) decides what the consent does; this file checks the request, renders the text,
// prices the lot from the request's own audit and answers with the same view whatever the decision was. The answer never
// says whether a lot was made, a studio's right was linked or the consent waits for a reservation.

export interface OwnerConsentDeps {
  /** The text version the page currently shows; a test sets another one to prove an outdated answer is refused */
  currentTextVersion?: OwnerConsentTextVersion;
}

/**
 * Records the consent of a CONFIRMED request. Order: the token (404), an already CONSENTED request (the same 200, nothing
 * written), a request that cannot consent (409 NOT_ALLOWED with its status, which the owner sees anyway), an outdated
 * text version (409), a price band from the audit's own measurements (409 UNAVAILABLE: never a made-up band), then the
 * transaction. A request that was consented by a racing call answers the same 200.
 */
export async function consentToOwnerCheck(
  viewToken: string,
  body: OwnerConsent,
  requesterIp: string,
  deps: OwnerConsentDeps = {},
): Promise<IOwnerCheckView> {
  const language = body.language ?? 'en';
  const request = await loadOwnerRequest(viewToken);
  if (request.status === 'CONSENTED') return getOwnerCheck(viewToken, language);
  if (!OWNER_CONSENTABLE.includes(request.status) || !request.confirmation?.confirmedAt) {
    throw new AppError(409, 'OWNER_CONSENT_NOT_ALLOWED', 'This request cannot take a consent now', {
      status: request.status,
    });
  }
  const currentVersion = deps.currentTextVersion ?? OWNER_CONSENT_TEXT_VERSION;
  if (body.textVersion !== currentVersion) {
    throw new AppError(
      409,
      'OWNER_CONSENT_TEXT_OUTDATED',
      'The consent text changed; read the current one',
      { textVersion: currentVersion },
    );
  }

  const audit = await Audit.findById(request.auditId).lean().exec();
  const priced = audit ? priceFromAudit(audit, lotPriceSettings) : undefined;
  const band = priced ? lotBandFromNeed(priced.need) : undefined;
  if (!priced || !band || priced.need === null) {
    throw new AppError(
      409,
      'OWNER_CONSENT_UNAVAILABLE',
      'This check cannot be offered to a studio',
    );
  }

  let recorded;
  try {
    recorded = await recordOwnerConsent({
      requestId: request._id,
      into: OWNER_CONSENTABLE,
      textVersion: body.textVersion,
      language,
      text: renderOwnerConsentText(body.textVersion, request.confirmation.email, language),
      ipHash: createHmac('sha256', ipHashKey()).update(rateLimitIpKey(requesterIp)).digest('hex'),
      lotPrice: {
        amountCents: inboundLotPriceCents,
        currency: lotPriceSettings.currency,
        need: priced.need,
        band,
        signals: priced.signals.map(({ signal, value, need, weight }) => ({
          signal,
          value,
          need,
          weight,
        })),
      },
      settings: inboundPlacement,
    });
  } catch (error) {
    // The business cannot be offered (for instance it has no city): nothing was written
    if (error instanceof LotError)
      throw new AppError(
        409,
        'OWNER_CONSENT_UNAVAILABLE',
        'This check cannot be offered to a studio',
      );
    throw error;
  }

  if (recorded.recorded) {
    console.log(`[OwnerConsent] request ${String(request._id)} consented`);
    return getOwnerCheck(viewToken, language);
  }
  // Not recorded: a racing call consented first (the same answer), or the request moved or expired since it was read
  const current = await loadOwnerRequest(viewToken);
  if (current.status === 'CONSENTED') return getOwnerCheck(viewToken, language);
  throw new AppError(409, 'OWNER_CONSENT_NOT_ALLOWED', 'This request cannot take a consent now', {
    status: current.status,
  });
}
