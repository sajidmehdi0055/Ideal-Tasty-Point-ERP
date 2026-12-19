import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { isKnownPermission } from '../../identity/domain/permissions.js';
import type { SetupKind } from '../domain/schemas.js';

/** 401 without a valid context; 403 FORBIDDEN unless the caller holds at least one of `codes` (contract 5.4: departments). */
export function requireAnyPermission(value: unknown, codes: readonly [string, ...string[]]): AuthContext {
  for (const code of codes) if (!isKnownPermission(code)) throw new Error(`Unknown permission code ${code}`);
  const context = requireAuthenticated(value);
  if (!codes.some(code => hasPermission(context, code))) {
    throw new AppError(403, 'FORBIDDEN', `This action needs one of the permissions ${codes.map(code => `"${code}"`).join(', ')}`);
  }
  return context;
}

/** 403 unless the caller holds every one of `codes`, checked in order (contract 5.7: a create with a price needs both). */
export function requireAllPermissions(value: unknown, codes: readonly [string, ...string[]]): AuthContext {
  let context = requirePermission(value, codes[0]);
  for (const code of codes.slice(1)) context = requirePermission(context, code);
  return context;
}

/**
 * Who edits a setup record (contract 5.4, Mahir 3.1 D-2, RCP-1 8.6): pos.setup, variants menu.manage; changing a
 * department's `stock_location_id` also needs location.view. `fields` = the fields the edit writes. One rule for the
 * edit route (SetupService) and for Undo (Mahir 3.5 D-9).
 */
export function setupEditPermissions(kind: SetupKind, fields: readonly string[]): [string, ...string[]] {
  const base = kind === 'VARIANT' ? 'menu.manage' : 'pos.setup';
  return kind === 'DEPARTMENT' && fields.includes('stock_location_id') ? [base, 'location.view'] : [base];
}

/**
 * Mahir 3.5 D-9: the rights an undo needs. The source's own right first (a price row: menu.price, an audit row:
 * menu.manage), then what the record's edit route needs for the fields the undo writes back (`group` = the UNDO_FIELDS
 * key; null = not undoable, the source's right only): categories, items, add-on links, sizes, add-on groups, add-ons and
 * variants menu.manage; departments also pos.setup (+ location.view for stock_location_id).
 */
export function undoPermissions(source: 'AUDIT' | 'PRICE', group: string | null, fields: readonly string[]): [string, ...string[]] {
  if (source === 'PRICE') return ['menu.price'];
  const codes: [string, ...string[]] = ['menu.manage'];
  if (group === 'VARIANT' || group === 'DEPARTMENT') for (const code of setupEditPermissions(group, fields)) if (!codes.includes(code)) codes.push(code);
  return codes;
}
