import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { requireAuthenticated, type AuthContext, type AuthContextProvider } from '../../auth/context.js';
import { nodeId } from '../../platform/node.js';
import { NotificationService } from '../application/notification-service.js';
import type { RecipientDirectory, StreamAuthenticator } from '../application/ports.js';
import { NotificationStreamHub, type StreamHubOptions } from '../application/stream-hub.js';
import { NotificationWorkerRunner } from '../application/worker-runner.js';
import { NotificationEventProcessor, type WorkerHooks } from '../persistence/notification-worker.js';
import { PgChannelListener } from '../persistence/pg-listener.js';
import { PgLiveDataSource } from '../../platform/live/pg-live-source.js';
import { PgNotificationRepository } from '../persistence/pg-notification-repository.js';
import { registerActionAudit } from './action-audit.js';

export interface NotificationModuleOptions {
  /** The same pool as the Inventory repositories (the outbox is written in their transactions). */
  pool: Pool;
  directory: RecipientDirectory;
  /** Defaults to the identity module's stream authenticator (or, without identity, the injected provider). */
  streamAuth?: StreamAuthenticator;
  /** NODE_ID; default from the environment ('main'). */
  node?: string;
  /** NOTIFICATION_WORKER: false = this process does not process the outbox (streams still work). */
  worker?: boolean;
  stream?: Omit<StreamHubOptions, 'node'>;
  workerPollMs?: number;
  workerHooks?: WorkerHooks;
}

export interface NotificationRuntime {
  hub: NotificationStreamHub;
  runner: NotificationWorkerRunner;
  processor: NotificationEventProcessor;
  listener: PgChannelListener;
}

/** Without identity (tests with an injected provider): the stream trusts the provider and lives 15 minutes. */
function providerStreamAuth(authProvider: AuthContextProvider): StreamAuthenticator {
  return {
    open: async request => ({
      context: requireAuthenticated(await authProvider(request)), sessionId: null, expiresAt: new Date(Date.now() + 15 * 60_000),
    }),
    recheck: async principal => principal.context,
  };
}

/**
 * Registers /api/notifications* (P1 notifications design 8.2), the action
 * link on the decisions route (4.2), and starts the LISTEN connection and the
 * worker when the app is ready (5.3); stops them when it closes.
 */
export function registerNotifications(
  app: FastifyInstance, options: NotificationModuleOptions, authProvider: AuthContextProvider,
  contextOf: (request: FastifyRequest) => AuthContext | null | undefined, identityStreamAuth?: StreamAuthenticator,
): NotificationRuntime {
  const node = options.node ?? nodeId();
  const repository = new PgNotificationRepository(options.pool);
  const service = new NotificationService(repository, node);
  const hub = new NotificationStreamHub(repository, options.streamAuth ?? identityStreamAuth ?? providerStreamAuth(authProvider),
    { ...options.stream, node }, new PgLiveDataSource(options.pool));
  const processor = new NotificationEventProcessor(options.pool, options.directory, node, app.log, options.workerHooks);
  const runner = new NotificationWorkerRunner(processor, app.log, options.workerPollMs);
  // Live data (ADR-0021 D-02): data_change '<branch>' and identity_changed '<kind>:<id>' on the same connection.
  const listener = new PgChannelListener(options.pool, ['outbox', 'notification_user', 'data_change', 'identity_changed'], (channel, payload) => {
    if (channel === 'outbox') runner.wake();
    else if (channel === 'notification_user') hub.notifyUser(payload);
    else if (channel === 'data_change') hub.dataChanged(payload);
    else if (channel === 'identity_changed') hub.identityChanged(payload);
  }, () => {
    hub.notifyAll();
    runner.wake();
  }, app.log);

  app.get('/api/notifications', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.list(request.query, context);
  });
  app.get('/api/notifications/stream', async (request, reply) => hub.handle(request, reply));
  app.get<{ Params: { id: string } }>('/api/notifications/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });
  app.post('/api/notifications/read', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.markRead(request.body, context);
  });
  app.post('/api/notifications/delivered', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    await service.markDelivered(request.body, context);
    return reply.code(204).send();
  });
  registerActionAudit(app, repository, contextOf);

  app.addHook('onReady', async () => {
    await listener.start();
    if (options.worker !== false) runner.start();
  });
  // Shutdown order: before the server waits for open connections, end every
  // stream; then stop the worker (an event in flight commits or rolls back) and
  // release the LISTEN connection, so the owner of the pool can end it.
  app.addHook('preClose', async () => { hub.closeAll(); });
  app.addHook('onClose', async () => {
    await runner.stop();
    await listener.stop();
  });
  return { hub, runner, processor, listener };
}
