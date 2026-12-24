import type { SetupKind } from '../domain/schemas.js';

/** Moved to auth/context.ts (Mahir 4.4: Inventory uses them too); POS imports them from here as before. */
export { requireAllPermissions, requireAnyPermission } from '../../auth/context.js';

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
