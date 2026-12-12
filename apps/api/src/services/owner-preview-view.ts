import {
  OWNER_PREVIEW_FAILED_MESSAGE,
  OWNER_PREVIEW_MAX_ATTEMPTS,
  OWNER_PREVIEW_WAITING_MESSAGE,
  type IOwnerPreviewView,
} from '@revamp/shared-types';
import type { IOwnerPreview } from '../models/OwnerRequest.model.js';

/**
 * REV-256: what the owner sees of the prototype. The URL only while READY, `waitingUntil` only while WAITING, and a
 * fixed message for a failure: the stored error can name hosts, ports and model messages, so it is never shown.
 */
export function ownerPreviewView(preview: IOwnerPreview): IOwnerPreviewView {
  const attempts = preview.attempts ?? 0;
  const canRetry =
    preview.status === 'FAILED' &&
    attempts < OWNER_PREVIEW_MAX_ATTEMPTS &&
    preview.error?.code !== 'demo_data';
  return {
    status: preview.status,
    ...(preview.status === 'READY' && preview.url ? { url: preview.url } : {}),
    ...(preview.status === 'WAITING' && preview.waitingUntil
      ? { waitingUntil: preview.waitingUntil.toISOString() }
      : {}),
    attempts,
    canRetry,
    ...(preview.status === 'WAITING' ? { message: OWNER_PREVIEW_WAITING_MESSAGE } : {}),
    ...(preview.status === 'FAILED' ? { message: OWNER_PREVIEW_FAILED_MESSAGE } : {}),
  };
}
