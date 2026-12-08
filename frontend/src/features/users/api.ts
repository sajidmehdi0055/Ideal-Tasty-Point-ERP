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
