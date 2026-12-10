import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { requireAuthenticated, type AuthContext, type AuthContextProvider } from '../../auth/context.js';
import { nodeId } from '../../platform/node.js';
import { NotificationService } from '../application/notification-service.js';
import type { RecipientDirectory, StreamAuthenticator, StreamPrincipal } from '../application/ports.js';
import { NotificationStreamHub, type StreamHubOptions } from '../application/stream-hub.js';
import { NotificationWorkerRunner } from '../application/worker-runner.js';
import { NotificationEventProcessor, type WorkerHooks } from '../persistence/notification-worker.js';
import { PgChannelListener } from '../persistence/pg-listener.js';
import { PgLiveDataSource } from '../../platform/live/pg-live-source.js';
import { PgNotificationRepository } from '../persistence/pg-notification-repository.js';
import { registerActionAudit } from './action-audit.js';
import { PgPushStore } from '../persistence/pg-push-store.js';
import { PushSender, type PushTransport } from '../application/push-sender.js';
import { PushService } from '../application/push-service.js';
import { PushActionService, type Decider, type SessionCheck } from '../application/push-actions.js';
import { PushActionLimiter } from '../push/rate-limit.js';
import { PUSH_OFF, type PushConfig } from '../push/config.js';
import { AppError } from '../../errors.js';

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
  /** Phone push (P1b). Without it (or without VAPID keys) push is off and everything else works. */
  push?: {
    config: PushConfig;
    /** The HTTPS client for push services; tests inject a local push-service stub. Default: global fetch. */
    transport?: PushTransport;
    pollMs?: number;
  };
}

/** What the push routes need from Identity and Inventory (wired by app.ts). */
export interface PushDependencies {
  sessionOf: (request: FastifyRequest) => Promise<{ context: AuthContext; sessionId: string } | null>;
  sessionById: SessionCheck;
  standard: { idleMinutes: number; maxHours: number };
  decide: Decider;
}

export interface NotificationRuntime {
  hub: NotificationStreamHub;
  runner: NotificationWorkerRunner;
  processor: NotificationEventProcessor;
  listener: PgChannelListener;
  /** Phone push loop (null without push dependencies). */
  pushSender: PushSender | null;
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
  pushDeps?: PushDependencies,
  /** POS-2 (pos-2-contract.md 9.2): logs a refused department-screen stream (STATION_ACCESS_REFUSED, rate-limited). */
  stationRefused?: (principal: StreamPrincipal) => Promise<void>,
): NotificationRuntime {
  const node = options.node ?? nodeId();
  const repository = new PgNotificationRepository(options.pool);
  const service = new NotificationService(repository, node);
  const hub = new NotificationStreamHub(repository, options.streamAuth ?? identityStreamAuth ?? providerStreamAuth(authProvider),
    { ...options.stream, node }, new PgLiveDataSource(options.pool), stationRefused);
  const pushConfig = pushDeps ? options.push?.config ?? PUSH_OFF : PUSH_OFF;
  const processor = new NotificationEventProcessor(options.pool, options.directory, node, app.log, options.workerHooks,
    pushConfig.enabled ? { delaySeconds: pushConfig.delaySeconds } : null);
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

  // Phone push (P1b, design 8.3).
  let pushSender: PushSender | null = null;
  if (pushDeps) {
    const store = new PgPushStore(options.pool, pushDeps.standard);
    pushSender = new PushSender(options.pool, pushConfig, store, options.directory, app.log, options.push?.transport, options.push?.pollMs);
    const push = new PushService(store, pushConfig, pushSender);
    const actions = new PushActionService(options.pool, new PushActionLimiter(pushConfig.ratePerMinute, pushConfig.invalidPer10Minutes),
      pushDeps.sessionById, pushDeps.decide);
    const caller = async (request: FastifyRequest) => {
      const found = await pushDeps.sessionOf(request);
      if (!found) throw new AppError(401, 'UNAUTHENTICATED', 'Valid authorization context required');
      return found;
    };
    const userAgent = (request: FastifyRequest) => (typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null);
    app.get('/api/notifications/push/config', async (request) => {
      await caller(request);
      return push.publicConfig();
    });
    app.get('/api/notifications/push/subscriptions', async request => push.list(await caller(request)));
    app.post('/api/notifications/push/subscriptions', async (request, reply) => {
      const result = await push.subscribe(await caller(request), request.body, userAgent(request));
      return reply.code(result.created ? 201 : 200).send(result.device);
    });
    app.post<{ Params: { id: string } }>('/api/notifications/push/subscriptions/:id/lock-screen-ack',
      async request => push.setLockScreenAck(await caller(request), request.params.id, request.body));
    app.post<{ Params: { id: string } }>('/api/notifications/push/subscriptions/:id/disable', async (request, reply) => {
      await push.disable(await caller(request), request.params.id, request.body);
      return reply.code(200).send({ disabled: true });
    });
    app.post('/api/notifications/push/test', async (request, reply) => {
      const devices = await push.test(await caller(request));
      return reply.code(202).send({ devices });
    });
    // No Authorization header: authorised only by the single-use action token (4.4).
    app.post('/api/notifications/push-actions', async (request, reply) => {
      const answer = await actions.redeem(request.ip, request.body);
      if (answer.retryAfter !== undefined) reply.header('retry-after', String(answer.retryAfter));
      return reply.code(answer.status).send(answer.body);
    });
  }

  app.addHook('onReady', async () => {
    await listener.start();
    if (options.worker !== false) {
      runner.start();
      pushSender?.start();
    }
  });
  // Shutdown order: before the server waits for open connections, end every
  // stream; then stop the worker (an event in flight commits or rolls back) and
  // release the LISTEN connection, so the owner of the pool can end it.
  app.addHook('preClose', async () => { hub.closeAll(); });
  app.addHook('onClose', async () => {
    await runner.stop();
    await pushSender?.stop();
    await listener.stop();
  });
  return { hub, runner, processor, listener, pushSender };
}
