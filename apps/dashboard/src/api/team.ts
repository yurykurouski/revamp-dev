import type {
  ICreatedInvitation,
  IOrganizationMembers,
  OrganizationRole,
} from '@revamp/shared-types';
import { API_BASE_URL, authFetch, readDataOrThrow, readOkOrThrow } from './http.js';

/** Members and invitations (REV-207); owners only, the API answers 403 FORBIDDEN to other roles */
export const organizationApi = {
  async getMembers(): Promise<IOrganizationMembers> {
    return readDataOrThrow<IOrganizationMembers>(
      await authFetch(`${API_BASE_URL}/organization/members`, {
        headers: { Accept: 'application/json' },
      }),
    );
  },

  /** The token comes back once, here; the link to send is built from it */
  async createInvitation(body: {
    email: string;
    role: OrganizationRole;
  }): Promise<ICreatedInvitation> {
    const res = await authFetch(`${API_BASE_URL}/organization/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readDataOrThrow<ICreatedInvitation>(res);
  },

  async revokeInvitation(id: string): Promise<void> {
    await readOkOrThrow(
      await authFetch(`${API_BASE_URL}/organization/invitations/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    );
  },

  async changeMemberRole(userId: string, role: OrganizationRole): Promise<void> {
    const res = await authFetch(
      `${API_BASE_URL}/organization/members/${encodeURIComponent(userId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      },
    );
    await readOkOrThrow(res);
  },

  async removeMember(userId: string): Promise<void> {
    await readOkOrThrow(
      await authFetch(`${API_BASE_URL}/organization/members/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
      }),
    );
  },
};
