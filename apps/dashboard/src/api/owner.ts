import type { IOwnerWithdrawalView } from '@revamp/shared-types';
import { API_BASE_URL, jsonInit, loggedFetch, readDataOrThrow } from './http.js';

/**
 * REV-258: the owner's withdrawal link. Public: the token in the link's fragment is the credential, so no session is
 * needed and no auth header is sent. The server validates the token (400 VALIDATION_ERROR / OWNER_WITHDRAWAL_INVALID).
 */
export const ownerWithdrawalApi = {
  /** What the link's page shows: the domain and whether there is a consent to take back */
  async lookup(token: string): Promise<IOwnerWithdrawalView> {
    return readDataOrThrow<IOwnerWithdrawalView>(await loggedFetch(`${API_BASE_URL}/public/withdrawals/lookup`, jsonInit('POST', { token })));
  },

  /** Takes the consent back; a repeat answers the same */
  async withdraw(token: string): Promise<IOwnerWithdrawalView> {
    return readDataOrThrow<IOwnerWithdrawalView>(await loggedFetch(`${API_BASE_URL}/public/withdrawals`, jsonInit('POST', { token })));
  },
};
