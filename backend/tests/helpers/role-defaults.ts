import type { AuthContext } from '../../src/auth/context.js';
import { defaultRolePermissions } from '../../src/identity/domain/permissions.js';

/**
 * Test-only: gives an injected context the ADR-0015 starting permissions of
 * its role (Owner all, Manager every grantable code, others none). Production
 * never does this: a context without permissions has none (fail closed).
 * Always recomputed from `role`, so `{ ...owner, role: 'STAFF' }` gets none.
 */
export function withRoleDefaults<T extends Pick<AuthContext, 'role'> | null>(context: T): T {
  if (context === null || typeof context !== 'object') return context;
  return { ...context, permissions: new Set(defaultRolePermissions(context.role)) };
}
