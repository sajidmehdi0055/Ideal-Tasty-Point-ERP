import { apiClient } from '../../lib/api-client';
import { forgetMaster, getMaster } from '../../lib/master-data';
import type { PermissionCode } from '../../lib/auth-types';
import type {
  CreateRoleInput,
  EditableRole,
  PermissionMatrix,
  PermissionOverride,
  PersonPermissions,
  RolePreview,
  UpdateCustomRoleInput,
  UserPermissions,
} from './types';

/** Identity 1B permission endpoints (Owner only) — docs/engineering/identity-1b-contract.md. */

/** Session-cached, revalidated with its ETag on every read (ADR-0021 D, lib/master-data.ts). */
export function getPermissionMatrix(): Promise<PermissionMatrix> {
  return getMaster<PermissionMatrix>('permissions');
}

/** Every role write answers with the whole matrix; the held copy is dropped so the next screen reads it again. */
async function roleWrite(request: Promise<PermissionMatrix>): Promise<PermissionMatrix> {
  const matrix = await request;
  forgetMaster('permissions');
  return matrix;
}

const rolePath = (key: string) => `/api/permissions/roles/${encodeURIComponent(key)}`;

/** Sends the complete new list for a built-in role; with `revision` a change by someone else is refused (409 ROLE_CHANGED). */
export function putRolePermissions(role: EditableRole, permissions: PermissionCode[], revision?: string): Promise<PermissionMatrix> {
  return roleWrite(apiClient.put<PermissionMatrix>(rolePath(role), { permissions, ...(revision === undefined ? {} : { revision }) }));
}

/** Mahir 7.1 (mahir-7.1-custom-roles-contract.md 5): a new custom role; a copy is the same call. */
export function createRole(input: CreateRoleInput): Promise<PermissionMatrix> {
  return roleWrite(apiClient.post<PermissionMatrix>('/api/permissions/roles', input));
}

export function putCustomRole(id: string, input: UpdateCustomRoleInput): Promise<PermissionMatrix> {
  return roleWrite(apiClient.put<PermissionMatrix>(rolePath(id), input));
}

/** What saving `permissions` would change; writes nothing. */
export function previewRole(key: string, permissions: PermissionCode[]): Promise<RolePreview> {
  return apiClient.post<RolePreview>(`${rolePath(key)}/preview`, { permissions });
}

export function getUserPermissions(userId: string): Promise<UserPermissions> {
  return apiClient.get<UserPermissions>(`/api/users/${encodeURIComponent(userId)}/permissions`);
}

/** Sends the complete new override list (empty clears all). */
export function putUserPermissions(userId: string, overrides: PermissionOverride[]): Promise<UserPermissions> {
  return apiClient.put<UserPermissions>(`/api/users/${encodeURIComponent(userId)}/permissions`, { overrides });
}

/** Mahir 7.2: every active person with his permissions; read anew each time, rights change at any moment. */
export async function getWhoCanDoWhat(): Promise<PersonPermissions[]> {
  return (await apiClient.get<{ people: PersonPermissions[] }>('/api/permissions/who')).people;
}
