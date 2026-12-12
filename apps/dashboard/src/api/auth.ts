import type { IAuthContext, IAuthSession, IInvitationPreview } from '@revamp/shared-types';
import { API_BASE_URL, authFetch, loggedFetch, readDataOrThrow } from './http.js';

/** Register and login need no token, so they use `loggedFetch` rather than `authFetch`: a 401 here is a wrong password, not an expired session */
export const authApi = {
  async register(body: {
    email: string;
    password: string;
    organizationName?: string;
    name?: string;
    /** Joins the invited organization instead of creating one (REV-207) */
    invitationToken?: string;
  }): Promise<IAuthSession> {
    const res = await loggedFetch(`${API_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readDataOrThrow<IAuthSession>(res);
  },

  /** The user, organization and role as they are now (REV-207) */
  async me(): Promise<IAuthContext> {
    const res = await authFetch(`${API_BASE_URL}/auth/me`, {
      headers: { Accept: 'application/json' },
    });
    return readDataOrThrow<IAuthContext>(res);
  },

  async login(body: { email: string; password: string }): Promise<IAuthSession> {
    const res = await loggedFetch(`${API_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readDataOrThrow<IAuthSession>(res);
  },
};

export const invitationApi = {
  /** Public: the token in the link is the secret, so the join page needs no session */
  async preview(token: string): Promise<IInvitationPreview> {
    const res = await loggedFetch(`${API_BASE_URL}/invitations/${encodeURIComponent(token)}`, {
      headers: { Accept: 'application/json' },
    });
    return readDataOrThrow<IInvitationPreview>(res);
  },

  /** The invitee has an account: its password proves it, and the invitation is accepted (REV-207); public like the preview */
  async join(token: string, password: string): Promise<IAuthSession> {
    const res = await loggedFetch(`${API_BASE_URL}/invitations/${encodeURIComponent(token)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    return readDataOrThrow<IAuthSession>(res);
  },

  /** A signed-in user joins the invited organization; returns the session for it */
  async accept(token: string): Promise<IAuthSession> {
    const res = await authFetch(`${API_BASE_URL}/invitations/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
    });
    return readDataOrThrow<IAuthSession>(res);
  },
};
