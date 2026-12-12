import type { ISenderView, IStudioSender } from '@revamp/shared-types';
import { API_BASE_URL, authFetch, readDataOrThrow } from './http.js';

/** The studio sender (REV-221): every role reads it, only the owner saves it */
export const senderApi = {
  async get(): Promise<ISenderView> {
    return readDataOrThrow<ISenderView>(
      await authFetch(`${API_BASE_URL}/outreach/sender`, {
        headers: { Accept: 'application/json' },
      }),
    );
  },

  async save(body: IStudioSender): Promise<ISenderView> {
    const res = await authFetch(`${API_BASE_URL}/organization/sender`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readDataOrThrow<ISenderView>(res);
  },
};
