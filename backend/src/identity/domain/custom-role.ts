import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../errors.js';
import { freeText, nameText, plainSpaces } from '../../platform/text/plain-text.js';
import { EDITABLE_ROLES, type EditableRole } from './permissions.js';
import type { Role } from './user.js';

/**
 * Custom roles (Mahir 7.1, docs/engineering/mahir-7.1-custom-roles-contract.md):
 * a name, a note, one built-in role as the base and an own permission list.
 * app_user.role holds the base; the list replaces the base's list, the two are
 * never added together. Not OWNER, not the retired PURCHASER, not STATION (Q-6).
 */
export const CUSTOM_ROLE_BASES = ['MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT'] as const satisfies readonly EditableRole[];
export type CustomRoleBase = typeof CUSTOM_ROLE_BASES[number];

export interface CustomRole {
  id: string;
  name: string;
  description: string | null;
  base_role: CustomRoleBase;
  active: boolean;
}

/** The labels of the built-in roles as the screens show them (frontend lib/auth-types.ts); no custom role may take one. */
export const BUILT_IN_ROLE_LABELS: Readonly<Record<Role, string>> = {
  OWNER: 'Owner', MANAGER: 'Manager', STORE_KEEPER: 'Store Keeper', KITCHEN: 'Kitchen', CASHIER: 'Cashier', ACCOUNTANT: 'Accountant',
  STATION: 'Department screen', PURCHASER: 'Purchaser',
};
const nameKey = (name: string) => plainSpaces(name).trim().toLowerCase();
const BUILT_IN_NAME_KEYS: ReadonlySet<string> = new Set(Object.values(BUILT_IN_ROLE_LABELS).map(nameKey));

export const roleNameTaken = () => new AppError(409, 'ROLE_NAME_TAKEN', 'Another role already has this name');
export function checkNotBuiltInName(name: string): void {
  if (BUILT_IN_NAME_KEYS.has(nameKey(name))) throw roleNameTaken();
}

const codesSchema = z.array(z.string().min(1).max(100)).max(200)
  .refine(codes => new Set(codes).size === codes.length, 'Each permission may appear only once');
const revisionSchema = z.string().min(1).max(100);
const nameSchema = nameText(60);
const descriptionSchema = freeText(300, 'Note').nullable();

export const builtInRoleSchema = z.object({ permissions: codesSchema, revision: revisionSchema.optional() }).strict();
export const createCustomRoleSchema = z.object({
  name: nameSchema,
  description: descriptionSchema.optional(),
  base_role: z.enum(CUSTOM_ROLE_BASES),
  permissions: codesSchema,
}).strict();
/** The complete role; `base_role` is refused (strict): the base never changes. */
export const updateCustomRoleSchema = z.object({
  name: nameSchema,
  description: descriptionSchema,
  active: z.boolean(),
  permissions: codesSchema,
  revision: revisionSchema,
}).strict();
export const previewRoleSchema = z.object({ permissions: codesSchema }).strict();

export function isEditableRole(value: string): value is EditableRole {
  return (EDITABLE_ROLES as readonly string[]).includes(value);
}

const hash = (state: unknown) => createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 32);

/**
 * The stored state an editor was opened on (contract 5 "Stale editor"): the
 * codes as stored, also those no longer in the catalog, so codes added by an
 * update while the editor was open count as a change too.
 */
export function builtInRevision(role: string, codes: readonly string[]): string {
  return hash([role, [...codes].sort()]);
}
export function customRevision(role: CustomRole, codes: readonly string[]): string {
  return hash([role.id, role.name, role.description, role.active, [...codes].sort()]);
}

export const roleNotFound = () => new AppError(404, 'ROLE_NOT_FOUND', 'Role not found');
export const roleInactive = (name: string) =>
  new AppError(409, 'ROLE_INACTIVE', `The role ${name} is switched off; choose an active role`);
export const roleChanged = () =>
  new AppError(409, 'ROLE_CHANGED', 'Someone else changed this role in the meantime; nothing was saved. Load it again');
export function roleInUse(users: string[]): AppError {
  return new AppError(409, 'ROLE_IN_USE', `Active users still have this role: ${users.join(', ')}. Give them another role first`, { users });
}
