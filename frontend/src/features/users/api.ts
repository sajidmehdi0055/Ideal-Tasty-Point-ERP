import { apiClient } from '../../lib/api-client';
import type { Role } from '../../lib/auth-types';
import type { CreateUserInput, UpdateUserInput, UserSummary } from './types';

/** User management (Owner only) — docs/engineering/identity-1a-contract.md. */
const BASE_PATH = '/api/users';

export function listUsers(): Promise<UserSummary[]> {
  return apiClient.get<UserSummary[]>(BASE_PATH);
}

export function createUser(input: CreateUserInput): Promise<UserSummary> {
  return apiClient.post<UserSummary>(BASE_PATH, input);
}

export function updateUser(id: string, patch: UpdateUserInput): Promise<UserSummary> {
  return apiClient.patch<UserSummary>(`${BASE_PATH}/${encodeURIComponent(id)}`, patch);
}

export function resetUserPassword(id: string, temporaryPassword: string): Promise<UserSummary> {
  return apiClient.post<UserSummary>(`${BASE_PATH}/${encodeURIComponent(id)}/reset-password`, {
    temporary_password: temporaryPassword,
  });
}

export function revokeUserSessions(id: string): Promise<void> {
  return apiClient.post<void>(`${BASE_PATH}/${encodeURIComponent(id)}/revoke-sessions`);
}

/** Devices and logins (P1b, design 8.3a): a user's active logins, never a token or hash. */
export interface UserSessionView {
  id: string;
  /** POS-2 5.4: STATION_SCREEN = a Department screen login (no end time). */
  session_class: 'STANDARD' | 'APPROVAL_PHONE' | 'STATION_SCREEN';
  device_label: string | null;
  push_on: boolean;
  lock_screen_ack: boolean;
  /** The login ended by itself (unused too long) but its device still receives alerts until ended here. Older servers: absent. */
  login_expired?: boolean;
  user_agent: string | null;
  created_at: string;
  last_used_at: string;
  /** POS-2 5.4: null = no end (a Department screen stays signed in until it signs out or an Owner ends it). */
  idle_expires_at: string | null;
  absolute_expires_at: string | null;
}

export function listUserSessions(id: string): Promise<UserSessionView[]> {
  return apiClient.get<UserSessionView[]>(`${BASE_PATH}/${encodeURIComponent(id)}/sessions`);
}

/** Mahir 7.3: a login in the list of all users (mahir-7.3-devices-and-logins-contract.md 1). */
export type UserSessionRow = UserSessionView & {
  user: { id: string; display_name: string; role: Role; custom_role: { id: string; name: string } | null };
  /** The login this browser is using. */
  current: boolean;
};

export async function listAllSessions(): Promise<UserSessionRow[]> {
  return (await apiClient.get<{ sessions: UserSessionRow[] }>(`${BASE_PATH}/sessions`)).sessions;
}

/** POS-2 11.5: the active departments a Department screen login can belong to (the Owner holds the code). */
export async function listStationDepartments(): Promise<{ id: string; name: string }[]> {
  const rows = await apiClient.get<{ id: string; name: string; active: boolean }[]>('/api/pos/departments?active=true&limit=500');
  return rows.filter(row => row.active).map(row => ({ id: row.id, name: row.name }));
}

/** "End session": that one login is logged out now and its phone notifications stop (204). */
export function endUserSession(id: string, sessionId: string): Promise<void> {
  return apiClient.post<void>(`${BASE_PATH}/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}/revoke`);
}
