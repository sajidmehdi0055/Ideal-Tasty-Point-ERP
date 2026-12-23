import type { PermissionCode } from '../../lib/auth-types';
import { blockedFor, type EditableRole, type PermissionInfo } from './types';

/*
 * ADR-0015 "Required permissions" closure rules, shared by the matrix screen,
 * the role editor and the per-user dialog. `requires` comes from the server's catalog.
 */

type Catalog = readonly Pick<PermissionInfo, 'code' | 'requires'>[];

function requiresOf(catalog: Catalog, code: PermissionCode): PermissionCode[] {
  return catalog.find(item => item.code === code)?.requires ?? [];
}

/** `codes` plus everything they require, transitively (ticking a code ticks what it needs). */
export function withRequirements(codes: Iterable<PermissionCode>, catalog: Catalog): Set<PermissionCode> {
  const result = new Set<PermissionCode>();
  const queue = [...codes];
  while (queue.length > 0) {
    const code = queue.pop()!;
    if (result.has(code)) continue;
    result.add(code);
    queue.push(...requiresOf(catalog, code));
  }
  return result;
}

/** `codes` plus every code that requires one of them, transitively (unticking a code unticks what depends on it). */
export function withDependents(codes: Iterable<PermissionCode>, catalog: Catalog): Set<PermissionCode> {
  const result = new Set<PermissionCode>(codes);
  let grew = true;
  while (grew) {
    grew = false;
    for (const item of catalog) {
      if (!result.has(item.code) && item.requires.some(code => result.has(code))) {
        result.add(item.code);
        grew = true;
      }
    }
  }
  return result;
}

/** Effective permissions: repeatedly drop any code whose requirements are not all present. */
export function closeUnderRequirements(codes: Iterable<PermissionCode>, catalog: Catalog): Set<PermissionCode> {
  const result = new Set(codes);
  let dropped = true;
  while (dropped) {
    dropped = false;
    for (const code of [...result]) {
      if (requiresOf(catalog, code).some(required => !result.has(required))) {
        result.delete(code);
        dropped = true;
      }
    }
  }
  return result;
}

/** Direct requirements of `code` that are not in `present`. */
export function missingRequirements(code: PermissionCode, present: ReadonlySet<PermissionCode>, catalog: Catalog): PermissionCode[] {
  return requiresOf(catalog, code).filter(required => !present.has(required));
}

const RECEIVE = 'transfer.receive';
export const RECEIVE_EXCESS = 'transfer.receive_excess';

/**
 * The ticks of `role` (or of a custom role based on it) after ticking or unticking `codes`.
 * ADR-0015 "Required permissions": ticking also ticks what the codes require;
 * unticking also unticks every code that requires them (both transitively).
 * A code the role can never hold is never ticked.
 */
export function withTicks(
  role: EditableRole,
  current: ReadonlySet<PermissionCode>,
  codes: readonly PermissionCode[],
  checked: boolean,
  catalog: readonly PermissionInfo[],
): Set<PermissionCode> {
  const next = new Set(current);
  if (!checked) {
    for (const code of withDependents(codes, catalog)) next.delete(code);
    return next;
  }
  const ownerOnly = new Set(catalog.filter(item => item.owner_only).map(item => item.code));
  for (const code of withRequirements(codes, catalog)) {
    if (!blockedFor(role, { code, owner_only: ownerOnly.has(code) })) next.add(code);
  }
  // ADR-0018 update: giving a role "Receive a transfer" also pre-ticks
  // "Receive more than was sent" (the Owner can untick it before saving).
  // Not for Kitchen: its starting set leaves it out (design 1.4a). Never for a Department screen (kds.* only).
  if (role !== 'KITCHEN' && role !== 'STATION' && codes.includes(RECEIVE) && !current.has(RECEIVE)
    && catalog.some(item => item.code === RECEIVE_EXCESS)) {
    next.add(RECEIVE_EXCESS);
  }
  return next;
}

export function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every(code => b.has(code));
}
