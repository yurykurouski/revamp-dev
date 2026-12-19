import type {
  IInterestDemand,
  ILot,
  IPlatformEmailView,
  IPlatformScan,
  IPrivacyEraseResult,
  IPrivacyExport,
  IPrivacyLookup,
  ISimulationParams,
  ISimulationReport,
  LotStatus,
  NicheType,
  ScanStatus,
  Serialized,
} from '@revamp/shared-types';
import {
  API_BASE_URL,
  authFetch,
  jsonInit,
  queryString,
  readDataOrThrow,
  readPaged,
  type IPaged,
} from './http.js';

/** The body of a data-subject call: exactly one of the two */
export type PrivacySubjectBody =
  { email: string; domain?: never } | { domain: string; email?: never };

/** The platform admin's calls (REV-238); the API answers 403 FORBIDDEN to anyone else */
export const adminApi = {
  async demand(query: {
    niche?: NicheType;
    minStudios?: number;
  }): Promise<Serialized<IInterestDemand>[]> {
    return readDataOrThrow<Serialized<IInterestDemand>[]>(
      await authFetch(
        `${API_BASE_URL}/admin/demand${queryString({ niche: query.niche, minStudios: query.minStudios })}`,
        { headers: { Accept: 'application/json' } },
      ),
    );
  },

  async scans(query: {
    status?: ScanStatus;
    page: number;
    limit: number;
  }): Promise<IPaged<Serialized<IPlatformScan>>> {
    const res = await authFetch(
      `${API_BASE_URL}/admin/scans${queryString({ status: query.status, page: query.page, limit: query.limit })}`,
      {
        headers: { Accept: 'application/json' },
      },
    );
    return readPaged<Serialized<IPlatformScan>>(res, '_id', 'scan');
  },

  async startScan(body: { niche: NicheType; city: string }): Promise<Serialized<IPlatformScan>> {
    return readDataOrThrow<Serialized<IPlatformScan>>(
      await authFetch(`${API_BASE_URL}/admin/scans`, jsonInit('POST', body)),
    );
  },

  async lots(query: {
    status?: LotStatus;
    page: number;
    limit: number;
  }): Promise<IPaged<Serialized<ILot>>> {
    const res = await authFetch(
      `${API_BASE_URL}/admin/lots${queryString({ status: query.status, page: query.page, limit: query.limit })}`,
      {
        headers: { Accept: 'application/json' },
      },
    );
    return readPaged<Serialized<ILot>>(res, '_id', 'lot');
  },

  /** An empty body opens the lot at the next release slot */
  async openLot(id: string): Promise<Serialized<ILot>> {
    return readDataOrThrow<Serialized<ILot>>(
      await authFetch(
        `${API_BASE_URL}/admin/lots/${encodeURIComponent(id)}/open`,
        jsonInit('POST', {}),
      ),
    );
  },

  async withdrawLot(id: string): Promise<Serialized<ILot>> {
    return readDataOrThrow<Serialized<ILot>>(
      await authFetch(
        `${API_BASE_URL}/admin/lots/${encodeURIComponent(id)}/withdraw`,
        jsonInit('POST'),
      ),
    );
  },

  /** REV-255: the simulated platform outbox, newest first */
  async platformEmails(query: {
    page: number;
    limit: number;
  }): Promise<IPaged<Serialized<IPlatformEmailView>>> {
    const res = await authFetch(
      `${API_BASE_URL}/admin/platform-emails${queryString({ page: query.page, limit: query.limit })}`,
      {
        headers: { Accept: 'application/json' },
      },
    );
    return readPaged<Serialized<IPlatformEmailView>>(res, 'id', 'platform email');
  },

  /** REV-295: what holds an email address or a domain; `body` is exactly one of the two (`privacySubjectOf`) */
  async privacyLookup(body: PrivacySubjectBody): Promise<IPrivacyLookup> {
    return readDataOrThrow<IPrivacyLookup>(
      await authFetch(`${API_BASE_URL}/admin/privacy/lookup`, jsonInit('POST', body)),
    );
  },

  /** REV-295: the personal data of the subject, to be saved as a file */
  async privacyExport(body: PrivacySubjectBody): Promise<IPrivacyExport> {
    return readDataOrThrow<IPrivacyExport>(
      await authFetch(`${API_BASE_URL}/admin/privacy/export`, jsonInit('POST', body)),
    );
  },

  /** REV-295: `confirm` repeats the subject; the API answers 409 PRIVACY_ERASE_BLOCKED with `details.blockers` */
  async privacyErase(body: PrivacySubjectBody & { confirm: string }): Promise<IPrivacyEraseResult> {
    return readDataOrThrow<IPrivacyEraseResult>(
      await authFetch(`${API_BASE_URL}/admin/privacy/erase`, jsonInit('POST', body)),
    );
  },

  /** REV-239: a synthetic, seeded market simulation; the same numbers always give the same report */
  async simulate(body: ISimulationParams): Promise<ISimulationReport> {
    return readDataOrThrow<ISimulationReport>(
      await authFetch(`${API_BASE_URL}/admin/simulations`, jsonInit('POST', body)),
    );
  },
};
