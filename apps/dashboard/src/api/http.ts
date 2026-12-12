import { logClientError } from '../utils/logger.js';
import type { ApiErrorCode, IApiError } from '@revamp/shared-types';
import { getAuthToken, useAuthStore } from '../store/useAuthStore.js';
import { authApi } from './auth.js';
import { useLanguageStore } from '../store/useLanguageStore.js';

/**
 * The transport every request module shares (REV-246): the API address, `fetch` with logging and the session token,
 * and the readers that turn an answer into data or an `ApiError`. Only this file calls `fetch` or reads an error
 * body; the area modules (`leads.ts`, `mvp.ts`, ...) never do (`boundaries.spec.ts` enforces it).
 */
const getApiBaseUrl = (): string => {
  if (
    typeof window !== 'undefined' &&
    (window as unknown as { __REVAMP_API_URL__?: string }).__REVAMP_API_URL__
  ) {
    return (window as unknown as { __REVAMP_API_URL__?: string }).__REVAMP_API_URL__!;
  }
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_URL) {
      return import.meta.env.VITE_API_URL;
    }
  } catch {
    // import.meta is unavailable outside Vite; use the local API
  }
  return 'http://localhost:4000/api/v1';
};

export const API_BASE_URL = getApiBaseUrl();

/**
 * The request's path without origin or query string: a search text or filter must never reach a log (REV-212). A
 * 43-character base64url segment is an owner's token (REV-259) and is logged as `:token`.
 */
function logPath(input: string): string {
  try {
    const { pathname } = new URL(
      input,
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost',
    );
    return pathname
      .split('/')
      .map((segment) => (/^[A-Za-z0-9_-]{43}$/.test(segment) ? ':token' : segment))
      .join('/');
  } catch {
    return '';
  }
}

/**
 * `fetch` that records failures the operator cannot see (REV-212): a thrown network error and a 5xx answer go to
 * `logClientError` with method, path (no query), status and error code, never the token or a body. 4xx answers are
 * expected (validation, 404, 409, ...) and are not logged. The response is returned untouched; its error code is read
 * from a clone without making the caller wait. Every request goes through this or `authFetch`, never a bare `fetch`.
 */
export async function loggedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (error) {
    logClientError(
      'network',
      error instanceof Error ? error.message : 'Network error',
      { method, path: logPath(input) },
      error,
    );
    throw error;
  }
  if (res.status >= 500) {
    const context = { method, path: logPath(input), status: res.status };
    const log = (code?: string) =>
      logClientError('request', `${method} ${context.path} answered ${res.status}`, {
        ...context,
        code,
      });
    try {
      void res
        .clone()
        .json()
        .then(
          (body: { error?: { code?: unknown } } | null) =>
            log(typeof body?.error?.code === 'string' ? body.error.code : undefined),
          () => log(),
        );
    } catch {
      log();
    }
  }
  return res;
}

/**
 * `fetch` that sends the session token (REV-206). A 401 to a signed-in request means the token expired or is no
 * longer valid, so it signs out and the route guard shows the sign-in page. Signed out, the request goes unchanged.
 */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = getAuthToken();
  if (!token) return loggedFetch(input, init);
  const res = await loggedFetch(input, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${token}`,
    },
  });
  if (res.status === 401) useAuthStore.getState().signOut();
  // 403 means the role changed since the session was stored (REV-207): take the current one, so the dashboard stops offering it
  if (res.status === 403) void refreshSessionContext();
  return res;
}

let refreshingToken: string | null = null;

/**
 * Asks the server who the user is now and updates the session; one at a time per token, and a failure changes
 * nothing. An answer for a session that was replaced meanwhile (an invitation switched the studio) is dropped, so it
 * never lands on the new session's token.
 */
export async function refreshSessionContext(): Promise<void> {
  const token = getAuthToken();
  if (!token || refreshingToken === token) return;
  refreshingToken = token;
  try {
    const context = await authApi.me();
    if (getAuthToken() === token) useAuthStore.getState().updateSession(context);
  } catch {
    // A 401 already signed out; anything else leaves the stored session as it is
  } finally {
    if (refreshingToken === token) refreshingToken = null;
  }
}

/** The dashboard's language when the request is made: the model writes its design changes in it (REV-162) */
export const operatorLocale = () => useLanguageStore.getState().language;

/** An error response from the API, with its `error.code` for callers that branch on it (REV-63) */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: ApiErrorCode,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** A page of a list answered with `pagination` (the admin lists) */
export interface IPaged<T> {
  items: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

/** A query string from the values that are set; empty text and undefined are left out */
export const queryString = (params: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    const text = String(value).trim();
    if (text) search.set(key, text);
  }
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const jsonInit = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

/** A record without its id is a malformed response, never given a made-up one (REV-67) */
export function requireIds<T>(rows: T[], key: keyof T & string, what: string): T[] {
  if (!Array.isArray(rows) || rows.some((row) => !row || !(row as Record<string, unknown>)[key])) {
    throw new Error(`Malformed server response: ${what} without an id`);
  }
  return rows;
}

/** Throws the `ApiError` of a non-2xx answer; the server's own message wins over the status text */
async function throwApiError(res: Response, error: Partial<IApiError> | undefined): Promise<never> {
  throw new ApiError(
    error?.message || `Server error (${res.status})`,
    res.status,
    error?.code,
    error?.details,
  );
}

export async function readPaged<T>(
  res: Response,
  key: keyof T & string,
  what: string,
): Promise<IPaged<T>> {
  let body: {
    error?: Partial<IApiError>;
    data?: T[];
    pagination?: IPaged<T>['pagination'];
  } | null = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON body; fall through to the status-based message
  }
  if (!res.ok) await throwApiError(res, body?.error);
  if (!body || !Array.isArray(body.data) || !body.pagination)
    throw new Error('Malformed server response');
  return { items: requireIds(body.data, key, what), pagination: body.pagination };
}

/** For calls that answer `{ success: true }` and no data */
export async function readOkOrThrow(res: Response): Promise<void> {
  if (res.ok) return;
  let error: Partial<IApiError> | undefined;
  try {
    error = ((await res.json()) as { error?: Partial<IApiError> }).error;
  } catch {
    // Non-JSON body; fall through to the status-based message
  }
  await throwApiError(res, error);
}

/** Returns the `data` of a JSON API response, turning non-2xx responses into an `ApiError` with the server's message */
export async function readDataOrThrow<T>(res: Response): Promise<T> {
  let body: { error?: Partial<IApiError>; data?: T } | null = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON body; fall through to the status-based message
  }
  if (!res.ok) await throwApiError(res, body?.error);
  if (body?.data === undefined) {
    throw new Error('Malformed server response');
  }
  return body.data;
}
