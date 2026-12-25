import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { ALREADY_DONE_CODES, NOTIFICATION_CHANNELS } from '../domain/notification.js';
import type { ActionRecord, NotificationRepository } from '../application/ports.js';

/**
 * Links an Approve / Reject made from a notification to that notification
 * (P1 notifications design 4.2 "Linking the action to the notification").
 * The notification UI adds `X-Notification-Id` and `X-Notification-Channel`
 * to the NORMAL business call; after the response, one notification_action
 * row is written in its own short transaction. The business call is never
 * affected: a foreign, unknown or malformed link is ignored and logged.
 */
interface ActionRoute {
  method: string;
  url: string;
  entityType: 'REQUISITION' | 'POS_CREDIT_REQUEST' | 'RECIPE_CHANGE' | 'POS_APPROVAL_REQUEST' | 'WASTAGE' | 'SUPPLIER_PAYMENT' | 'STOCK_ADJUSTMENT';
  /** The path parameter holding the entity id (`id` when absent). */
  idParam?: string;
  /** APPROVE / REJECT read from the business body; null = no action (not recorded). */
  actionOf: (body: unknown) => 'APPROVE' | 'REJECT' | null;
  /** Error codes that mean "already handled by someone" (ALREADY_DONE) for this route. */
  alreadyDone: ReadonlySet<string>;
}

/** APPROVE or REJECT when every line of the body has the same decision (the notification UI never mixes them). */
function linesActionOf(body: unknown): 'APPROVE' | 'REJECT' | null {
  if (typeof body !== 'object' || body === null || !('lines' in body) || !Array.isArray(body.lines) || body.lines.length === 0) return null;
  const decisions = new Set(body.lines.map((line: unknown) => (typeof line === 'object' && line !== null && 'decision' in line ? line.decision : null)));
  if (decisions.size !== 1) return null;
  const [decision] = [...decisions];
  return decision === 'APPROVE' || decision === 'REJECT' ? decision : null;
}

/** POS-3 credit decision body `{ decision }` (pos-3-contract.md 6.10). */
function decisionActionOf(body: unknown): 'APPROVE' | 'REJECT' | null {
  if (typeof body !== 'object' || body === null || !('decision' in body)) return null;
  return body.decision === 'APPROVE' || body.decision === 'REJECT' ? body.decision : null;
}

/**
 * Routes registered as notification actions (P1: the demand decisions route;
 * POS-3: the credit request decision, 6.10: ALREADY_DONE for ALREADY_DECIDED
 * and ORDER_ALREADY_PAID, REFUSED otherwise; RCP-1, rcp-1-prd-0-contract.md
 * 8.4: the recipe change decision, ALREADY_DONE for ALREADY_DECIDED).
 */
export const NOTIFICATION_ACTION_ROUTES: readonly ActionRoute[] = [
  { method: 'POST', url: '/api/inventory/requisitions/:id/decisions', entityType: 'REQUISITION', actionOf: linesActionOf, alreadyDone: ALREADY_DONE_CODES },
  {
    method: 'POST', url: '/api/pos/credit-requests/:id/decision', entityType: 'POS_CREDIT_REQUEST', actionOf: decisionActionOf,
    alreadyDone: new Set(['ALREADY_DECIDED', 'ORDER_ALREADY_PAID']),
  },
  {
    method: 'POST', url: '/api/inventory/recipe-versions/:id/decision', entityType: 'RECIPE_CHANGE', actionOf: decisionActionOf,
    alreadyDone: new Set(['ALREADY_DECIDED']),
  },
  // POS-5 (pos-5-contract.md 6.7): ALREADY_DONE for ALREADY_DECIDED; REFUSED for APPROVAL_STALE and the action's 409s.
  {
    method: 'POST', url: '/api/pos/approval-requests/:id/decision', entityType: 'POS_APPROVAL_REQUEST', actionOf: decisionActionOf,
    alreadyDone: new Set(['ALREADY_DECIDED']),
  },
  // Mahir 5.5 (mahir-5.5-wastage-contract.md 4): a decision made after opening the wastage notification; ALREADY_DONE for WASTAGE_NOT_PENDING.
  {
    method: 'POST', url: '/api/inventory/wastage/:id/decision', entityType: 'WASTAGE', actionOf: decisionActionOf,
    alreadyDone: new Set(['WASTAGE_NOT_PENDING']),
  },
  // Mahir 4.4 (mahir-4.4-supplier-ledger-contract.md 5): the Owner's decision on a supplier payment, or on a reversal (entity = the reversal).
  {
    method: 'POST', url: '/api/inventory/supplier-payments/:id/decision', entityType: 'SUPPLIER_PAYMENT', actionOf: decisionActionOf,
    alreadyDone: new Set(['SUPPLIER_PAYMENT_NOT_WAITING']),
  },
  {
    method: 'POST', url: '/api/inventory/supplier-payments/:id/reversal/:reversalId/decision', entityType: 'SUPPLIER_PAYMENT', idParam: 'reversalId',
    actionOf: decisionActionOf, alreadyDone: new Set(['SUPPLIER_PAYMENT_NOT_WAITING']),
  },
  // Mahir 4.6 (mahir-4.6-adjustment-contract.md 5): a decision made after opening the stock adjustment notification (one route per decision).
  {
    method: 'POST', url: '/api/inventory/stock-adjustments/:id/approve', entityType: 'STOCK_ADJUSTMENT', actionOf: () => 'APPROVE',
    alreadyDone: new Set(['ADJUSTMENT_ALREADY_DECIDED']),
  },
  {
    method: 'POST', url: '/api/inventory/stock-adjustments/:id/reject', entityType: 'STOCK_ADJUSTMENT', actionOf: () => 'REJECT',
    alreadyDone: new Set(['ADJUSTMENT_ALREADY_DECIDED']),
  },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function routeOf(request: FastifyRequest): ActionRoute | undefined {
  return NOTIFICATION_ACTION_ROUTES.find(r => r.method === request.method && r.url === request.routeOptions.url);
}

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** `contextOf`: the AuthContext the route itself resolved for this request (never a second lookup). */
export function registerActionAudit(
  app: FastifyInstance, repository: NotificationRepository, contextOf: (request: FastifyRequest) => AuthContext | null | undefined,
): void {
  const errorCodes = new WeakMap<FastifyRequest, string>();

  app.addHook('onError', async (request, _reply, error) => {
    if (!routeOf(request)) return;
    if (error instanceof AppError) errorCodes.set(request, error.code);
    else if (error instanceof ZodError) errorCodes.set(request, 'VALIDATION_ERROR');
    else errorCodes.set(request, 'INTERNAL_ERROR');
  });

  app.addHook('onResponse', async (request, reply) => {
    const route = routeOf(request);
    if (!route) return;
    const notificationId = header(request, 'x-notification-id');
    const channel = header(request, 'x-notification-channel');
    if (notificationId === undefined && channel === undefined) return;
    const ignore = (reason: string) => request.log.info({ requestId: request.id, reason }, 'NOTIFICATION_LINK_IGNORED');
    try {
      const entityId = String((request.params as Record<string, unknown>)[route.idParam ?? 'id'] ?? '').toLowerCase();
      const action = route.actionOf(request.body);
      if (!notificationId || !UUID.test(notificationId) || !UUID.test(entityId)) return ignore('INVALID_ID');
      if (!channel || !(NOTIFICATION_CHANNELS as readonly string[]).includes(channel)) return ignore('INVALID_CHANNEL');
      if (!action) return ignore('NO_ACTION');
      const context = contextOf(request);
      if (!context) return ignore('NO_CALLER');
      const status = reply.statusCode;
      const code = errorCodes.get(request) ?? null;
      const outcome: ActionRecord['outcome'] = status >= 200 && status < 300 ? 'APPLIED'
        : code !== null && route.alreadyDone.has(code) ? 'ALREADY_DONE' : 'REFUSED';
      const written = await repository.recordAction({
        notificationId: notificationId.toLowerCase(), userId: context.userId, role: context.role, action,
        channel: channel as ActionRecord['channel'], entityType: route.entityType, entityId, outcome, httpStatus: status,
        errorCode: outcome === 'APPLIED' ? null : code,
      });
      if (written === 'IGNORED') ignore('NOT_THE_CALLERS_NOTIFICATION');
    } catch (error) {
      // Never changes the business response; ids only in the log.
      request.log.error({ requestId: request.id, errorName: error instanceof Error ? error.name : 'UnknownError' }, 'NOTIFICATION_ACTION_NOT_RECORDED');
    }
  });
}
