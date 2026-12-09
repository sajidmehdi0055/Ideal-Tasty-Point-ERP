import type { PermissionCode } from '../../lib/auth-types';
import type { PermissionInfo } from './types';

/*
 * ADR-0015 "Required permissions" closure rules, shared by the matrix screen
 * and the per-user dialog. `requires` comes from the server's catalog.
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
