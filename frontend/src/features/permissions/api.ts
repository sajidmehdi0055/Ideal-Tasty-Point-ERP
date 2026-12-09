import { apiClient } from '../../lib/api-client';
import { forgetMaster, getMaster } from '../../lib/master-data';
import type { PermissionCode } from '../../lib/auth-types';
import type { EditableRole, PermissionMatrix, PermissionOverride, UserPermissions } from './types';

/** Identity 1B permission endpoints (Owner only) — docs/engineering/identity-1b-contract.md. */

/** Session-cached, revalidated with its ETag on every read (ADR-0021 D, lib/master-data.ts). */
export function getPermissionMatrix(): Promise<PermissionMatrix> {
  return getMaster<PermissionMatrix>('permissions');
}

/** Sends the complete new list for the role. */
export async function putRolePermissions(role: EditableRole, permissions: PermissionCode[]): Promise<PermissionMatrix> {
  const matrix = await apiClient.put<PermissionMatrix>(`/api/permissions/roles/${role}`, { permissions });
  forgetMaster('permissions');
  return matrix;
}

export function getUserPermissions(userId: string): Promise<UserPermissions> {
  return apiClient.get<UserPermissions>(`/api/users/${encodeURIComponent(userId)}/permissions`);
}

/** Sends the complete new override list (empty clears all). */
export function putUserPermissions(userId: string, overrides: PermissionOverride[]): Promise<UserPermissions> {
  return apiClient.put<UserPermissions>(`/api/users/${encodeURIComponent(userId)}/permissions`, { overrides });
}
