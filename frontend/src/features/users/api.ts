import { apiClient } from '../../lib/api-client';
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
  session_class: 'STANDARD' | 'APPROVAL_PHONE';
  device_label: string | null;
  push_on: boolean;
  lock_screen_ack: boolean;
  /** The login ended by itself (unused too long) but its device still receives alerts until ended here. Older servers: absent. */
  login_expired?: boolean;
  user_agent: string | null;
  created_at: string;
  last_used_at: string;
  idle_expires_at: string;
  absolute_expires_at: string;
}

export function listUserSessions(id: string): Promise<UserSessionView[]> {
  return apiClient.get<UserSessionView[]>(`${BASE_PATH}/${encodeURIComponent(id)}/sessions`);
}

/** "End session": that one login is logged out now and its phone notifications stop (204). */
export function endUserSession(id: string, sessionId: string): Promise<void> {
  return apiClient.post<void>(`${BASE_PATH}/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}/revoke`);
}
