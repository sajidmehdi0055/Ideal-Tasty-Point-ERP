import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../errors.js';
import { isKnownPermission } from '../identity/domain/permissions.js';

export interface AuthContext {
  userId: string;
  role: string;
  branchId: string;
  /**
   * Effective permission codes (ADR-0015), loaded from the database with the
   * session. Fail closed: a context without this set has no permissions at
   * all, whatever its role.
   */
  permissions?: ReadonlySet<string>;
  /**
   * ADR-0019 D-02: the KITCHEN location a Kitchen user is linked to, read from
   * the database with role and branch on every request (never from the JWT).
   * Null / absent for other roles. See inventory kitchen scoping.
   */
  kitchenLocationId?: string | null;
  /** POS-2 (pos-2-contract.md 5.3): the login (session) of every resolved request; audits store it. */
  sessionId?: string;
  /**
   * ADR-0023 D-01: the POS department a STATION user (department screen) is
   * linked to, read from the database with role and branch on every request
   * (never from the JWT). Null / absent for other roles.
   */
  posDepartmentId?: string | null;
}

/** Trusted composition boundary. Never populate this from unverified client headers. */
export type AuthContextProvider = (request: FastifyRequest) => Promise<AuthContext | null>;

const contextSchema = z.object({
  userId: z.string().trim().min(1),
  role: z.string().min(1),
  branchId: z.string().trim().min(1),
  permissions: z.custom<ReadonlySet<string>>(value => value instanceof Set).optional(),
  kitchenLocationId: z.string().min(1).nullable().optional(),
  sessionId: z.string().min(1).optional(),
  posDepartmentId: z.string().min(1).nullable().optional(),
}).strict();

/** Any valid, trusted AuthContext (401 otherwise). Permission checks use requirePermission. */
export function requireAuthenticated(value: unknown): AuthContext {
  const result = contextSchema.safeParse(value);
  if (!result.success) throw new AppError(401, 'UNAUTHENTICATED', 'Valid authorization context required');
  const { permissions, kitchenLocationId, sessionId, posDepartmentId, ...rest } = result.data;
  return {
    ...rest,
    ...(permissions === undefined ? {} : { permissions }),
    ...(kitchenLocationId === undefined ? {} : { kitchenLocationId }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(posDepartmentId === undefined ? {} : { posDepartmentId }),
  };
}

export function hasPermission(context: AuthContext, code: string): boolean {
  return context.permissions?.has(code) ?? false;
}

/** 401 without a valid context; 403 FORBIDDEN unless the caller's effective permissions contain `code`. */
export function requirePermission(value: unknown, code: string): AuthContext {
  if (!isKnownPermission(code)) throw new Error(`Unknown permission code ${code}`);
  const context = requireAuthenticated(value);
  if (!hasPermission(context, code)) {
    throw new AppError(403, 'FORBIDDEN', `This action needs the permission "${code}"`);
  }
  return context;
}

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
 * Wraps a provider so the context it gave for a request can be read again
 * later in that request (e.g. an onResponse hook) without asking the provider
 * a second time. `contextOf` is undefined when the route never authenticated
 * (or the provider threw).
 */
export function rememberContexts(provider: AuthContextProvider): {
  provider: AuthContextProvider;
  contextOf: (request: FastifyRequest) => AuthContext | null | undefined;
} {
  const seen = new WeakMap<FastifyRequest, AuthContext | null>();
  return {
    provider: async request => {
      const context = await provider(request);
      seen.set(request, context);
      return context;
    },
    contextOf: request => seen.get(request),
  };
}
