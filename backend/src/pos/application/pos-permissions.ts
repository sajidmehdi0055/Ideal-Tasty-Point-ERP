import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { isKnownPermission } from '../../identity/domain/permissions.js';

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
