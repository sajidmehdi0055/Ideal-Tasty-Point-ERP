import type { FastifyInstance } from 'fastify';
import { requireAuthenticated, type AuthContextProvider } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { CopyState } from './copy-state.js';

/** On every API answer of the copy: seconds since the last change arrived, or "none". Its presence tells the web app that this is the copy. */
export const COPY_AGE_HEADER = 'x-itp-copy-age';

/** What the VPS writes into its own tables (scripts/sync/copy.sql). Everything else that is not a read is refused. */
const LOCAL_WRITES: readonly RegExp[] = [
  /^\/api\/auth\/(login|refresh|logout)$/,
  /^\/api\/notifications\/push\/(subscriptions|test)$/,
  /^\/api\/notifications\/push\/subscriptions\/[0-9a-f-]{36}\/disable$/,
];

/**
 * The copy only shows (ADR-0028 D-01). The database login of the copy could not change a business row either; this
 * gives the clear answer before any work is done. Installed before every route, so no route can forget it.
 */
export function registerCopyGuard(app: FastifyInstance, state: Pick<CopyState, 'current'>): void {
  app.addHook('onRequest', async request => {
    if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return;
    const path = request.url.split('?', 1)[0]!;
    if (LOCAL_WRITES.some(allowed => allowed.test(path))) return;
    throw new AppError(503, 'COPY_READ_ONLY', 'Yahan sirf dekh sakte hain. Tabdeeli dukaan ke andar se hogi. (This copy only shows; changes are made at the restaurant.)', {
      last_update_at: state.current().last_update_at,
    });
  });
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.url.startsWith('/api/')) reply.header(COPY_AGE_HEADER, String(state.current().age_seconds ?? 'none'));
    return payload;
  });
}

export function registerCopyStatus(app: FastifyInstance, state: Pick<CopyState, 'current'>, authProvider: AuthContextProvider): void {
  app.get('/api/sync/status', async (request, reply) => {
    requireAuthenticated(await authProvider(request));
    reply.header('cache-control', 'no-store');
    return state.current();
  });
}
