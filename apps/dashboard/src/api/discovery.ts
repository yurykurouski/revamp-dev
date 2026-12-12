import {
  ImportDiscoverySchema,
  StartDiscoveryInput,
  StartDiscoverySchema,
} from '@revamp/validation';
import type {
  IDiscoveryImportResult,
  IDiscoveryJobStatus,
  IReverseGeocodeResult,
} from '@revamp/shared-types';
import { API_BASE_URL, authFetch, operatorLocale, readDataOrThrow } from './http.js';

export const discoveryApi = {
  /** Queues a maps-provider search that imports local businesses as leads (REV-26/27) */
  async startDiscovery(input: StartDiscoveryInput): Promise<{ jobId: string }> {
    const validated = StartDiscoverySchema.parse(input);
    const res = await authFetch(`${API_BASE_URL}/discovery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validated),
    });
    const data = await readDataOrThrow<{ jobId: string }>(res);
    return { jobId: data.jobId };
  },

  /** Polls a discovery job for its state and import summary */
  async getDiscoveryStatus(jobId: string): Promise<IDiscoveryJobStatus> {
    const res = await authFetch(`${API_BASE_URL}/discovery/${encodeURIComponent(jobId)}`, {
      headers: { Accept: 'application/json' },
    });
    return readDataOrThrow<IDiscoveryJobStatus>(res);
  },

  /** Imports the operator's selection from a finished discovery job as leads (REV-29) */
  async importDiscoveryCandidates(
    jobId: string,
    externalIds: string[],
  ): Promise<IDiscoveryImportResult> {
    const res = await authFetch(`${API_BASE_URL}/discovery/${encodeURIComponent(jobId)}/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        ImportDiscoverySchema.parse({ externalIds, operatorLocale: operatorLocale() }),
      ),
    });
    return readDataOrThrow<IDiscoveryImportResult>(res);
  },

  /** Resolves browser coordinates to a "City, Country" name in the given language (REV-28) */
  async reverseGeocode(lat: number, lng: number, lang?: string): Promise<IReverseGeocodeResult> {
    const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    if (lang) params.set('lang', lang);
    const res = await authFetch(`${API_BASE_URL}/discovery/reverse-geocode?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    });
    return readDataOrThrow<IReverseGeocodeResult>(res);
  },
};
