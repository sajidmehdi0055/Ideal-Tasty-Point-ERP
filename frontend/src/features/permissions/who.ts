import { roleNameOf, type PermissionCode } from '../../lib/auth-types';
import { missingRequirements } from './requires';
import { blockedFor, type PermissionInfo, type PersonPermissions } from './types';

/*
 * Mahir 7.2 (mahir-7.2-who-can-do-what-contract.md 2): where a permission comes from, one rule for "One person" and
 * "One permission". Whether he has it is always the server's own answer (`effective`), never worked out here.
 */

export interface PermissionSource {
  has: boolean;
  text: string;
}

export function sourceOf(person: PersonPermissions, item: PermissionInfo, catalog: readonly PermissionInfo[]): PermissionSource {
  const has = person.effective.includes(item.code);
  if (person.role === 'OWNER') return { has, text: 'Owner, always' };
  const personal = person.overrides.find(override => override.code === item.code)?.effect;
  if (has) return { has, text: personal === 'GRANT' ? 'Allowed for this person' : `Role: ${roleNameOf(person)}` };
  if (personal === 'DENY') return { has, text: 'Blocked for this person' };
  // A login of the removed Purchaser role never holds anything, whatever is stored; said before "needs", which would send the Owner to give
  // a permission that changes nothing.
  if (person.role === 'PURCHASER' || blockedFor(person.role, item)) return { has, text: 'Not possible for this role' };
  if (personal === 'GRANT' || person.role_permissions.includes(item.code)) {
    const missing = missingRequirements(item.code, new Set(person.effective), catalog);
    if (missing.length > 0) return { has, text: `Off: needs ${missing.map(code => `"${labelOf(code, catalog)}"`).join(', ')}` };
  }
  return { has, text: 'Not in the role' };
}

function labelOf(code: PermissionCode, catalog: readonly PermissionInfo[]): string {
  return catalog.find(item => item.code === code)?.label ?? code;
}

/** The line above a person's table: "from the role" + "allowed personally" = what he has. */
export function summaryOf(person: PersonPermissions, catalog: readonly PermissionInfo[]): string {
  const held = catalog.filter(item => person.effective.includes(item.code)).map(item => item.code);
  const total = `${held.length} ${held.length === 1 ? 'permission' : 'permissions'}`;
  if (person.role === 'OWNER') return `${total}: an Owner always has every permission.`;
  const allowed = new Set(person.overrides.filter(override => override.effect === 'GRANT').map(override => override.code));
  const personally = held.filter(code => allowed.has(code)).length;
  // A Block of something he would not have anyway takes nothing away, so it is not counted.
  const blocked = person.overrides.filter(override => override.effect === 'DENY' && person.role_permissions.includes(override.code)).length;
  return `${total}: ${held.length - personally} from the role, ${personally} allowed personally. ${blocked} blocked personally.`;
}
