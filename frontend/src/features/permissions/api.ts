import { apiClient } from '../../lib/api-client';
import type { PermissionCode } from '../../lib/auth-types';
import type { EditableRole, PermissionMatrix, PermissionOverride, UserPermissions } from './types';

/** Identity 1B permission endpoints (Owner only) — docs/engineering/identity-1b-contract.md. */

export function getPermissionMatrix(): Promise<PermissionMatrix> {
  return apiClient.get<PermissionMatrix>('/api/permissions');
}

/** Sends the complete new list for the role. */
export function putRolePermissions(role: EditableRole, permissions: PermissionCode[]): Promise<PermissionMatrix> {
  return apiClient.put<PermissionMatrix>(`/api/permissions/roles/${role}`, { permissions });
}

export function getUserPermissions(userId: string): Promise<UserPermissions> {
  return apiClient.get<UserPermissions>(`/api/users/${encodeURIComponent(userId)}/permissions`);
}

/** Sends the complete new override list (empty clears all). */
export function putUserPermissions(userId: string, overrides: PermissionOverride[]): Promise<UserPermissions> {
  return apiClient.put<UserPermissions>(`/api/users/${encodeURIComponent(userId)}/permissions`, { overrides });
}
