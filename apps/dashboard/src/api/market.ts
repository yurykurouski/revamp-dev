import type {
  IInterest,
  IReleaseSchedule,
  IReservationView,
  IReserveLotResponse,
  IMaskedLot,
  LotBandCode,
  NicheType,
  ReservationStatus,
  Serialized,
} from '@revamp/shared-types';
import {
  API_BASE_URL,
  authFetch,
  jsonInit,
  queryString,
  readDataOrThrow,
  readOkOrThrow,
  requireIds,
} from './http.js';

/** The listed lots as `GET /lots` answers (REV-233): masked, one page */
export interface IMaskedLotPage {
  items: Serialized<IMaskedLot>[];
  total: number;
  page: number;
  limit: number;
}

export interface LotListQuery {
  niche?: NicheType;
  city?: string;
  band?: LotBandCode;
  page: number;
  limit: number;
}

/** The market (REV-238): masked listings, buying, reservations and the studio's interests. Every call needs a session */
export const marketApi = {
  async listLots(query: LotListQuery): Promise<IMaskedLotPage> {
    const res = await authFetch(
      `${API_BASE_URL}/lots${queryString({ niche: query.niche, city: query.city, band: query.band, page: query.page, limit: query.limit })}`,
      { headers: { Accept: 'application/json' } },
    );
    const page = await readDataOrThrow<IMaskedLotPage>(res);
    requireIds(page.items, 'id', 'lot');
    return page;
  },

  async releases(): Promise<IReleaseSchedule> {
    return readDataOrThrow<IReleaseSchedule>(
      await authFetch(`${API_BASE_URL}/lots/releases`, { headers: { Accept: 'application/json' } }),
    );
  },

  /** Reserves the lot and creates the payment; the client secret comes back once */
  async reserve(lotId: string): Promise<IReserveLotResponse> {
    return readDataOrThrow<IReserveLotResponse>(
      await authFetch(
        `${API_BASE_URL}/lots/${encodeURIComponent(lotId)}/reserve`,
        jsonInit('POST'),
      ),
    );
  },

  async reservation(id: string): Promise<Serialized<IReservationView>> {
    const view = await readDataOrThrow<Serialized<IReservationView>>(
      await authFetch(`${API_BASE_URL}/reservations/${encodeURIComponent(id)}`, {
        headers: { Accept: 'application/json' },
      }),
    );
    requireIds([view], 'id', 'reservation');
    // The secret is useful only while the payment is open; the poll cache must not hold it longer
    if (view.status === 'PENDING') return view;
    const rest = { ...view };
    delete rest.clientSecret;
    return rest;
  },

  /** The API answers only the new status, not the reservation */
  async cancelReservation(id: string): Promise<{ status: ReservationStatus }> {
    return readDataOrThrow<{ status: ReservationStatus }>(
      await authFetch(
        `${API_BASE_URL}/reservations/${encodeURIComponent(id)}/cancel`,
        jsonInit('POST'),
      ),
    );
  },

  async interests(): Promise<Serialized<IInterest>[]> {
    const rows = await readDataOrThrow<Serialized<IInterest>[]>(
      await authFetch(`${API_BASE_URL}/interests`, { headers: { Accept: 'application/json' } }),
    );
    return requireIds(rows, 'id', 'interest');
  },

  async addInterest(body: { niche: NicheType; city: string }): Promise<Serialized<IInterest>> {
    const row = await readDataOrThrow<Serialized<IInterest>>(
      await authFetch(`${API_BASE_URL}/interests`, jsonInit('POST', body)),
    );
    requireIds([row], 'id', 'interest');
    return row;
  },

  async deleteInterest(id: string): Promise<void> {
    await readOkOrThrow(
      await authFetch(`${API_BASE_URL}/interests/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },
};
