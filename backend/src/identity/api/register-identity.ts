import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { AuthService, type ResolvedSession } from '../application/auth-service.js';
import type { IdentityRepository } from '../application/identity-repository.js';
import { UserService } from '../application/user-service.js';
import { PermissionService } from '../application/permission-service.js';
import type { IdentityConfig } from '../config.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerUserRoutes } from './user-routes.js';
import { registerPermissionRoutes } from './permission-routes.js';

export interface IdentityOptions {
  repository: IdentityRepository;
  config: IdentityConfig;
  clock?: () => Date;
}

/**
 * Registers /api/auth/*, /api/users/* and /api/permissions* and returns the real AuthContext
 * provider. That provider is the one central place that enforces
 * must_change_password: for such a user it answers 403
 * PASSWORD_CHANGE_REQUIRED on every route that uses it (all Inventory and
 * user-management routes). Only /api/auth/me, change-password and logout
 * bypass it, through the ungated session resolver.
 */
export function registerIdentity(app: FastifyInstance, options: IdentityOptions): AuthContextProvider {
  const clock = options.clock ?? (() => new Date());
  const auth = new AuthService(options.repository, options.config, clock);
  const users = new UserService(options.repository, options.config, clock);

  // One verification per request, however many times it is asked for.
  const resolved = new WeakMap<FastifyRequest, Promise<ResolvedSession | null>>();
  const resolveSession = (request: FastifyRequest): Promise<ResolvedSession | null> => {
    let pending = resolved.get(request);
    if (!pending) {
      pending = auth.resolveAccess(request.headers.authorization);
      resolved.set(request, pending);
    }
    return pending;
  };

  const provider: AuthContextProvider = async request => {
    const session = await resolveSession(request);
    if (!session) return null;
    if (session.user.must_change_password) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your password before continuing');
    }
    return session.context;
  };

  registerAuthRoutes(app, auth, resolveSession, options.config.cookieSecure);
  registerUserRoutes(app, users, provider);
  registerPermissionRoutes(app, new PermissionService(options.repository, clock), provider);
  return provider;
}
