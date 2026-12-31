import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { buildCart, cartReferences, type BuiltLine } from '../domain/cart.js';
import type { AddLinesInput, CreateOrderInput } from '../domain/order-schemas.js';
import { isDeliveryLike, type KdsTicket, type OrderLine, type OrderTicket, type OrderType, type PosOrder, type PosOrderRow } from '../domain/order-types.js';
import { paisa } from '../domain/schemas.js';
import { readCartMenu } from './order-menu-read.js';
import { readCreditRequest } from './credit-request-sql.js';
import { assertCustomerMayTakeCredit, customerBlacklisted } from './customer-store.js';
import { insertRiderPlan } from './rider-store.js';
import { waiterNotFound } from './setup-store.js';
import { writeChargeChange } from './delivery-charge.js';
import { readCards, readOrder, ticketOrder, ts } from './order-sql.js';
import { AREA_COLUMNS } from './rider-sql.js';
import { applyCreateDiscount } from './discount-write.js';
import { readOrderFigures } from './pos5-sql.js';
import type { DeliveryArea } from '../domain/rider-types.js';
import { createStockFromSales, type SaleCause, type SaleConsumeInput, type SaleTakeBackInput } from '../../inventory/application/stock-from-sales.js';

/**
 * Order creation and "add items" (docs/engineering/pos-2-contract.md 2.4,
 * 6.5, 6.6, 12.4) as transaction bodies on a client they are given: steps
 * (2) – (10) of 2.4, WITHOUT committing and WITHOUT the live writer, so POS-3
 * can put its payment between them and appendPosChanges under the same
 * Idempotency-Key. The unit of work (pg-pos-order-repository.ts) is
 * idempotency lock -> body -> appendPosChanges -> COMMIT.
 */

/** What a body created: the answer (live_version filled in after the writer) and the live rows to publish. */
export interface CreatedOrder {
  order: PosOrder;
  menuVersion: string;
  live: { order: PosOrderRow; tickets: KdsTicket[] };
}

/** The retry identity of a create or add-items request (6.1). */
export interface RetryIdentity { key: string; hash: string }

const isUuid = (value: string | undefined): value is string => !!value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
/** The session an audit row names: the caller's login (a test provider without one gives null). */
export const sessionOf = (auth: AuthContext): string | null => (isUuid(auth.sessionId) ? auth.sessionId : null);

/**
 * Step (1): the retry identity (branch, user, key) under a transaction
 * advisory lock. Returns the order id of a stored identical request (replay),
 * null when the key is new; 409 IDEMPOTENCY_CONFLICT for the same key with
 * another body.
 */
export async function claimRetryIdentity(client: PoolClient, auth: AuthContext, retry: RetryIdentity): Promise<string | null> {
  await client.query({
    name: 'pos2-idempotency-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    values: [`pos-order:${auth.branchId}:${auth.userId}:${retry.key}`],
  });
  return findRetryIdentity(client, auth, retry);
}

/**
 * Mahir 1.8 (B-6): the order id of a stored identical request of (branch,
 * user, key), read-only (no lock), or null; another body -> 409
 * IDEMPOTENCY_CONFLICT. Used before a counter approval's password is required.
 */
export async function findRetryIdentity(client: Pick<PoolClient, 'query'>, auth: AuthContext, retry: RetryIdentity): Promise<string | null> {
  const stored = (await client.query<{ request_hash: string; order_id: string }>({
    name: 'pos2-idempotency-read',
    text: 'SELECT request_hash, order_id FROM pos_order_request WHERE branch_id = $1 AND actor_id = $2 AND request_key = $3',
    values: [auth.branchId, auth.userId, retry.key],
  })).rows[0];
  if (!stored) return null;
  assertSameRequest(stored.request_hash, retry.hash);
  return stored.order_id;
}

interface InsertedTicket { id: string; department_id: string; department_name: string; created_at: string }
interface InsertedLine extends BuiltLine { id: string; line_no: number; parent_line_id: string | null; ticket_id: string | null }

/** Steps (6) – (8): one ticket per department of the batch, the lines in line_no order (a deal before its parts), the add-ons. */
async function insertBatch(
  client: PoolClient, auth: AuthContext, orderId: string, batchNo: number, firstLineNo: number, built: BuiltLine[],
): Promise<{ tickets: InsertedTicket[]; lines: InsertedLine[] }> {
  const departments = [...new Set(built.filter(line => line.department_id !== null).map(line => line.department_id!))];
  const ticketIds = departments.map(() => randomUUID());
  const tickets = (await client.query<InsertedTicket>({
    name: 'pos2-insert-tickets',
    text: `WITH inserted AS (
             INSERT INTO kds_ticket (id, branch_id, order_id, department_id, batch_no)
             SELECT t.id, $1, $2, t.department_id, $3 FROM unnest($4::uuid[], $5::uuid[]) AS t(id, department_id)
             RETURNING id, department_id, created_at)
           SELECT i.id, i.department_id, d.name AS department_name, ${ts('i.created_at')} AS created_at
           FROM inserted i JOIN pos_department d ON d.id = i.department_id`,
    values: [auth.branchId, orderId, batchNo, ticketIds, departments],
  })).rows;
  for (const ticket of tickets) markRecordLocked(client, 'KDS_TICKET', ticket.id);
  const ticketOf = new Map(tickets.map(ticket => [ticket.department_id, ticket.id]));
  const ids = built.map(() => randomUUID());
  const lines: InsertedLine[] = built.map((line, index) => ({
    ...line, id: ids[index]!, line_no: firstLineNo + index, parent_line_id: line.parent === null ? null : ids[line.parent]!,
    ticket_id: line.department_id === null ? null : ticketOf.get(line.department_id)!,
  }));
  const column = <K extends keyof InsertedLine>(key: K) => lines.map(line => line[key]);
  await client.query({
    name: 'pos2-insert-lines',
    text: `INSERT INTO pos_order_line (id, branch_id, order_id, batch_no, line_no, line_kind, parent_line_id, menu_item_id, menu_item_size_id,
             deal_part_id, department_id, ticket_id, item_name, item_name_ur, size_name, size_name_ur, part_label, quantity, unit_price,
             addons_unit_total, line_total, instruction, status)
           SELECT l.id, $1, $2, $3, l.line_no, l.kind, l.parent_id, l.item_id, l.size_id, l.part_id, l.department_id, l.ticket_id, l.item_name,
                  l.item_name_ur, l.size_name, l.size_name_ur, l.part_label, l.quantity, l.unit_price, l.addons_unit_total, l.line_total,
                  l.instruction, CASE WHEN l.kind = 'DEAL' THEN NULL ELSE 'NEW' END
           FROM unnest($4::uuid[], $5::int[], $6::text[], $7::uuid[], $8::uuid[], $9::uuid[], $10::uuid[], $11::uuid[], $12::uuid[],
                       $13::text[], $14::text[], $15::text[], $16::text[], $17::text[], $18::int[], $19::numeric[], $20::numeric[],
                       $21::numeric[], $22::text[])
                WITH ORDINALITY AS l(id, line_no, kind, parent_id, item_id, size_id, part_id, department_id, ticket_id, item_name,
                                     item_name_ur, size_name, size_name_ur, part_label, quantity, unit_price, addons_unit_total, line_total,
                                     instruction, ord)
           ORDER BY l.ord`,
    values: [auth.branchId, orderId, batchNo, column('id'), column('line_no'), column('kind'), column('parent_line_id'), column('menu_item_id'),
      column('menu_item_size_id'), column('deal_part_id'), column('department_id'), column('ticket_id'), column('item_name'),
      column('item_name_ur'), column('size_name'), column('size_name_ur'), column('part_label'), column('quantity'), column('unit_price'),
      column('addons_unit_total'), column('line_total'), column('instruction')],
  });
  const addons = lines.flatMap(line => line.addons.map(addon => ({ ...addon, line_id: line.id })));
  if (addons.length > 0) {
    await client.query({
      name: 'pos2-insert-addons',
      text: `INSERT INTO pos_order_line_addon (id, branch_id, line_id, addon_id, name, name_ur, unit_price, sort_order)
             SELECT a.id, $1, a.line_id, a.addon_id, a.name, a.name_ur, a.unit_price, a.sort_order
             FROM unnest($2::uuid[], $3::uuid[], $4::uuid[], $5::text[], $6::text[], $7::numeric[], $8::int[])
                  AS a(id, line_id, addon_id, name, name_ur, unit_price, sort_order)`,
      values: [auth.branchId, addons.map(() => randomUUID()), addons.map(a => a.line_id), addons.map(a => a.addon_id), addons.map(a => a.name),
        addons.map(a => a.name_ur), addons.map(a => a.unit_price), addons.map(a => a.sort_order)],
    });
  }
  return { tickets, lines };
}

async function insertRetryIdentity(client: PoolClient, auth: AuthContext, retry: RetryIdentity, kind: 'CREATE' | 'ADD_LINES', orderId: string, batchNo: number) {
  await client.query({
    name: 'pos2-insert-request',
    text: `INSERT INTO pos_order_request (branch_id, actor_id, request_key, request_hash, kind, order_id, batch_no)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    values: [auth.branchId, auth.userId, retry.key, retry.hash, kind, orderId, batchNo],
  });
}

/** One pos_order_audit row (append-only, same transaction; actor, role and session). */
export async function appendOrderAudit(client: PoolClient, auth: AuthContext, entry: {
  entityType: 'ORDER' | 'DAY' | 'SETTING'; entityId: string | null; action: string; before: unknown; after: unknown;
}): Promise<void> {
  await client.query({
    name: 'pos2-order-audit',
    text: `INSERT INTO pos_order_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, session_id, before_data, after_data)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)`,
    values: [randomUUID(), auth.branchId, entry.entityType, entry.entityId, entry.action, auth.userId, auth.role, sessionOf(auth),
      entry.before === null ? null : JSON.stringify(entry.before), JSON.stringify(entry.after)],
  });
}

const auditLines = (lines: InsertedLine[]) => lines.map(line => ({
  line_no: line.line_no, kind: line.kind, size_id: line.menu_item_size_id, quantity: line.quantity, unit_price: line.unit_price,
  addon_ids: line.addons.map(addon => addon.addon_id),
  // Mahir 3.4 (D-7): sold outside its timing with the override (who and when: this audit row).
  ...(line.sold_outside_time ? { sold_outside_time: true } : {}),
}));

/** Mahir 3.4 (D-6, D-8): selling outside an item's timing reuses menu.availability (Owner / Manager by default). */
const cartAccess = (auth: AuthContext) => ({ maySellOutsideTime: hasPermission(auth, 'menu.availability') });

function orderNotFound(): AppError {
  return new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');
}

/** Steps (2) – (10) of "Create order" (2.4) on the caller's transaction. */
export async function createOrderInTransaction(
  client: PoolClient, input: { body: CreateOrderInput; retry: RetryIdentity; approvedBy?: string | null; paysNow?: boolean }, auth: AuthContext,
): Promise<CreatedOrder> {
  const body = input.body;
  const branch = auth.branchId;
  // Counter, table and the taker's name (one statement); 404 / 409 before anything is written.
  // Mahir 1.3 (6.1, D-8): + the branch's Car Service switch (no setting row = off; plain read, the guard re-checks).
  // Mahir 1.4 (5.2): + the waiter (plain read, the guard re-checks); the table only when one is sent (D-1).
  const refs = (await client.query<{
    counter: { id: string; name: string; active: boolean } | null; table: { id: string; name: string; active: boolean } | null;
    waiter: WaiterRef | null; user_name: string | null; car_service_enabled: boolean;
  }>({
    name: 'mahir14-order-refs',
    text: `SELECT (SELECT jsonb_build_object('id', id, 'name', name, 'active', active) FROM pos_counter WHERE id = $2 AND branch_id = $1) AS counter,
                  (SELECT jsonb_build_object('id', id, 'name', name, 'active', active) FROM pos_table WHERE id = $3 AND branch_id = $1) AS "table",
                  (SELECT jsonb_build_object('id', id, 'name', name, 'active', active) FROM pos_waiter WHERE id = $5 AND branch_id = $1) AS waiter,
                  (SELECT display_name FROM app_user WHERE id = $4) AS user_name,
                  COALESCE((SELECT car_service_enabled FROM pos_setting WHERE branch_id = $1), false) AS car_service_enabled`,
    values: [branch, body.pos_counter_id, body.pos_table_id ?? null, auth.userId, body.waiter_id ?? null],
  })).rows[0]!;
  if (!refs.counter) throw new AppError(404, 'POS_COUNTER_NOT_FOUND', 'POS counter not found');
  if (!refs.counter.active) throw new AppError(409, 'COUNTER_INACTIVE', `${refs.counter.name} is switched off`);
  if (body.order_type === 'CAR_SERVICE' && !refs.car_service_enabled) throw orderTypeOff('CAR_SERVICE');
  const hasTable = body.order_type === 'DINE_IN' && body.pos_table_id != null;
  if (hasTable) {
    if (!refs.table) throw new AppError(404, 'POS_TABLE_NOT_FOUND', 'Table not found');
    if (!refs.table.active) throw new AppError(409, 'TABLE_INACTIVE', `${refs.table.name} is switched off`);
  }
  const waiter = body.waiter_id == null ? null : checkWaiter(refs.waiter);
  const covers = body.covers ?? null;
  // POS-4 (pos-4-contract.md 2.4 "Order create", 6.4): a delivery(-like) order's area (no lock; the guard re-checks) and its charge now.
  const area = isDeliveryLike(body.order_type) ? await readDeliveryAreaForOrder(client, branch, body) : null;
  // (2) the menu rows of the cart in one statement; every price from the menu.
  const menu = await readCartMenu(client, branch, cartReferences(body.lines), body.order_type);
  const cart = buildCart(body.lines, menu, { expectedTotal: body.expected_total, totalField: 'expected_total' }, cartAccess(auth));
  // (3) the day (and its token), (4) the order number: lock order day -> counter.
  // The day row is taken FOR NO KEY UPDATE (as the takeaway's token UPDATE does), never FOR UPDATE: the live writer of
  // any other transaction re-checks pos_order's foreign keys (KEY SHARE on this day row) AFTER it drew data_change_cursor,
  // so a FOR UPDATE here waiting for that cursor closed a deadlock cycle (pos-5-contract.md 21, QA F4).
  // Mahir 1.4 (D-2): a dine-in order without a table draws the day's token like takeaway (pos_order_token_by_type).
  const tokenOrder = body.order_type !== 'DINE_IN' || !hasTable;
  const day = (await client.query<{ id: string; last_token: number | null }>(tokenOrder
    ? { name: 'pos2-draw-token', text: `UPDATE pos_business_day SET last_token = last_token + 1 WHERE branch_id = $1 AND status = 'OPEN' RETURNING id, last_token`, values: [branch] }
    : { name: 'pos2-lock-day', text: `SELECT id, NULL::int AS last_token FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN' FOR NO KEY UPDATE`, values: [branch] },
  )).rows[0];
  if (!day) throw new AppError(409, 'NO_OPEN_DAY', 'The business day is not started; start the day first');
  // Mahir parity 1.2 (contract 3 A9): the customer record of the order; its name and phone are the order's snapshot.
  // Locked AFTER the day row (lock order day -> customer, as refund-to-credit and settle take it; re-check MAJOR: a
  // customer-first lock deadlocked against refunds to credit).
  const customer = body.customer_id === undefined ? null
    : await readCustomerForOrder(client, branch, body.customer_id, body.order_type, input.paysNow === true);
  const customerName = customer ? customer.name : body.customer_name ?? null;
  const customerPhone = customer ? customer.phone : body.customer_phone ?? null;
  const orderNumber = (await client.query<{ last_order_number: string }>({
    name: 'pos2-draw-order-number',
    text: `INSERT INTO pos_order_counter AS c (branch_id, last_order_number) VALUES ($1, 1)
           ON CONFLICT (branch_id) DO UPDATE SET last_order_number = c.last_order_number + 1 RETURNING last_order_number::text`,
    values: [branch],
  })).rows[0]!.last_order_number;
  // (5) the order.
  const orderId = randomUUID();
  const orderReference = body.order_reference ?? null;
  // Mahir 1.5 (5.2, D-8): the order's kitchen and bill remarks, written here once and never changed.
  const kitchenRemark = body.kitchen_remark ?? null;
  const billRemark = body.bill_remark ?? null;
  // CRM-6 (R-3): the kept allergy is written by the database (pos_guard_order_customer), never by this statement.
  const inserted = (await client.query<{ created_at: string; customer_allergy: string | null }>({
    name: 'mahir15-insert-order',
    text: `INSERT INTO pos_order (id, branch_id, order_number, business_day_id, token_no, order_type, pos_table_id, customer_name, customer_phone,
             delivery_address, pos_counter_id, taken_by, items_total, delivery_area_id, area_delivery_charge, customer_id, order_reference,
             waiter_id, covers, kitchen_remark, bill_remark)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21) RETURNING ${ts('created_at')} AS created_at, customer_allergy`,
    values: [orderId, branch, orderNumber, day.id, tokenOrder ? day.last_token : null, body.order_type, body.pos_table_id ?? null,
      customerName, customerPhone, body.delivery_address ?? null, body.pos_counter_id, auth.userId, cart.total,
      area?.id ?? null, area?.delivery_charge ?? '0.00', customer?.id ?? null, orderReference, waiter?.id ?? null, covers,
      kitchenRemark, billRemark],
  })).rows[0]!;
  markRecordLocked(client, 'POS_ORDER', orderId);
  // Mahir 1.11 (D-10, A9): the planned rider sent with the order (no money, no Done, no hand-over).
  const plannedRiderId = body.planned_rider_id
    ? await insertRiderPlan(client, auth, { orderId, orderNumber: Number(orderNumber), riderId: body.planned_rider_id, previous: null })
    : null;
  // PKQ-41 (6.4): the cashier's change of the charge, right after the order insert (the order is locked by its own insert).
  const change = area && body.delivery_charge_change
    ? await writeChargeChange(client, auth, {
      orderId, orderNumber: Number(orderNumber), area, areaCharge: area.delivery_charge, oldCharge: area.delivery_charge,
      newCharge: body.delivery_charge_change.delivery_charge, reason: body.delivery_charge_change.reason,
    })
    : null;
  // (6) – (8) tickets, lines, add-ons; (9) the retry identity; (10) the audit.
  const { tickets, lines } = await insertBatch(client, auth, orderId, 1, 1, cart.lines);
  await insertRetryIdentity(client, auth, input.retry, 'CREATE', orderId, 1);
  const tableName = hasTable ? refs.table!.name : null;
  await appendOrderAudit(client, auth, {
    entityType: 'ORDER', entityId: orderId, action: 'CREATE', before: null,
    after: {
      order_number: Number(orderNumber), token_no: tokenOrder ? day.last_token : null, order_type: body.order_type,
      table: hasTable ? { id: refs.table!.id, name: tableName } : null,
      counter: { id: refs.counter.id, name: refs.counter.name }, items_total: cart.total, lines: auditLines(lines),
      ...(area ? { delivery_area: { id: area.id, name: area.name }, area_delivery_charge: area.delivery_charge } : {}),
      ...(customer ? { customer_id: customer.id } : {}),
      ...(orderReference !== null ? { order_reference: orderReference } : {}),
      ...(waiter ? { waiter: { id: waiter.id, name: waiter.name } } : {}),
      ...(covers !== null ? { covers } : {}),
      ...(kitchenRemark !== null ? { kitchen_remark: kitchenRemark } : {}),
      ...(billRemark !== null ? { bill_remark: billRemark } : {}),
    },
  });

  // The answer and the live rows, from the save's own data (no re-read).
  const orderTickets: OrderTicket[] = tickets.map(ticket => ({
    id: ticket.id, department_id: ticket.department_id, department_name: ticket.department_name, batch_no: 1, status: 'NEW' as const,
    created_at: ticket.created_at, ready_at: null, ready_by_name: null, live_version: '0',
  })).sort(ticketOrder);
  const orderLines: (OrderLine & { cancelled_quantity: number; left_quantity: number })[] = lines.map(line => ({
    id: line.id, batch_no: 1, line_no: line.line_no, kind: line.kind, parent_line_id: line.parent_line_id, menu_item_id: line.menu_item_id,
    menu_item_size_id: line.menu_item_size_id, deal_part_id: line.deal_part_id, department_id: line.department_id, ticket_id: line.ticket_id,
    item_name: line.item_name, item_name_ur: line.item_name_ur, size_name: line.size_name, size_name_ur: line.size_name_ur,
    part_label: line.part_label, quantity: line.quantity, unit_price: line.unit_price, addons_unit_total: line.addons_unit_total,
    line_total: line.line_total, addons: line.addons.map(a => ({ addon_id: a.addon_id, name: a.name, name_ur: a.name_ur, unit_price: a.unit_price })),
    instruction: line.instruction, status: line.kind === 'DEAL' ? null : 'NEW', ready_at: null, ready_by_name: null,
    cancelled_quantity: 0, left_quantity: line.quantity,
  }));
  // POS-5 (pos-5-contract.md 5.2): an order discount given with the order (a holder of pos.discount.approve), right after the insert;
  // Mahir 1.8 (D-3): or a Cashier's, approved at the counter (approvedBy, checked by Identity before this transaction).
  const discounts = body.discount ? [await applyCreateDiscount(client, auth, {
    orderId, itemsTotal: cart.total, orderNumber: Number(orderNumber), discount: body.discount, approvedBy: input.approvedBy ?? null,
  })] : [];
  // POS-5 (10.2, 14.5): the cards carry the cancel and spare fields; read in this transaction (its own writes).
  const cards: KdsTicket[] = await readCards(client, tickets.map(ticket => ticket.id));
  const figures = await readOrderFigures(client, orderId);
  const row: PosOrderRow = {
    id: orderId, order_number: Number(orderNumber), business_day_id: day.id, token_no: tokenOrder ? day.last_token : null,
    order_type: body.order_type, table_name: tableName, customer_name: customerName, counter_name: refs.counter.name,
    kitchen_status: 'IN_KITCHEN', tickets_total: tickets.length, tickets_ready: 0, items_total: cart.total,
    grand_total: figures.bill_total,
    created_at: inserted.created_at, ready_at: null, done_at: null, payment_state: 'UNPAID', rider_id: null, pending_approval: null,
    order_reference: orderReference, customer_id: customer?.id ?? null, waiter_id: waiter?.id ?? null, waiter_name: waiter?.name ?? null, covers,
    planned_rider_id: plannedRiderId, live_version: '0',
  };
  return {
    order: {
      ...row, pos_table_id: body.pos_table_id ?? null, pos_counter_id: body.pos_counter_id, customer_phone: customerPhone,
      delivery_address: body.delivery_address ?? null, kitchen_remark: kitchenRemark, bill_remark: billRemark,
      customer_allergy: inserted.customer_allergy, taken_by: auth.userId, taken_by_name: refs.user_name ?? '', done_by_name: null,
      last_batch_no: 1, lines: orderLines, tickets: orderTickets, bill: null, credit_request: null,
      delivery_area: area ? { id: area.id, name: area.name, name_ur: area.name_ur } : null,
      area_delivery_charge: area?.delivery_charge ?? '0.00', delivery_charge: change?.new_charge ?? area?.delivery_charge ?? '0.00',
      delivery_charge_changes: change ? [change] : [], delivery_corrections: [], rider_handover: null,
      figures, discounts, cancellations: [], refunds: [], approval_request: null, unpaid_bill_printed: null,
    },
    menuVersion: cart.menuVersion,
    live: { order: row, tickets: cards },
  };
}

/** Steps (2) – (10) of "Add items" (2.4, 6.6) on the caller's transaction: a new batch with new tickets only (R-37). */
export async function addLinesInTransaction(
  client: PoolClient, input: { orderId: string; body: AddLinesInput; retry: RetryIdentity }, auth: AuthContext,
): Promise<CreatedOrder> {
  const branch = auth.branchId;
  // Mahir 3.6b (S-3): added lines are priced for the order's own type (fixed once sent).
  const exists = await orderOfBranch(client, branch, input.orderId);
  const menu = await readCartMenu(client, branch, cartReferences(input.body.lines), exists.order_type);
  const cart = buildCart(input.body.lines, menu, { expectedTotal: input.body.expected_batch_total, totalField: 'expected_batch_total' },
    cartAccess(auth));
  const locked = await lockOpenOrder(client, branch, input.orderId);
  if (locked.last_batch_no >= 99) throw new AppError(409, 'BATCH_LIMIT', 'An order can have at most 99 batches of added items');
  // Mahir 1.4 (5.3, D-6): the waiter and covers of a dine-in order, changed only with "Add items" (absent = unchanged, null = cleared).
  // CRM-6 (R-2): its customer too. The guard writes the name, phone and allergy of a changed customer, and the allergy
  // of this moment for the new batch of an order with a customer (R-3).
  const header = await dineInChange(client, branch, input.body, locked);
  const batchNo = locked.last_batch_no + 1;
  const after = (await client.query<{ items_total: string; customer_allergy: string | null }>({
    name: 'crm6-raise-batch',
    text: `UPDATE pos_order SET last_batch_no = last_batch_no + 1, items_total = items_total + $2::numeric, kitchen_status = 'IN_KITCHEN', ready_at = NULL,
             waiter_id = CASE WHEN $3::boolean THEN $4::uuid ELSE waiter_id END, covers = CASE WHEN $5::boolean THEN $6::smallint ELSE covers END,
             customer_id = CASE WHEN $7::boolean THEN $8::uuid ELSE customer_id END
           WHERE id = $1 RETURNING items_total::text AS items_total, customer_allergy`,
    values: [input.orderId, cart.total, header.waiterChanged, header.waiterId, header.coversChanged, header.covers, header.customerChanged, header.customerId],
  })).rows[0]!;
  const allergyChanged = after.customer_allergy !== locked.customer_allergy;
  const maxLine = (await client.query<{ n: number }>({
    name: 'pos2-max-line', text: 'SELECT COALESCE(max(line_no), 0)::int AS n FROM pos_order_line WHERE order_id = $1', values: [input.orderId],
  })).rows[0]!.n;
  const { tickets, lines } = await insertBatch(client, auth, input.orderId, batchNo, maxLine + 1, cart.lines);
  await insertRetryIdentity(client, auth, input.retry, 'ADD_LINES', input.orderId, batchNo);
  await appendOrderAudit(client, auth, {
    entityType: 'ORDER', entityId: input.orderId, action: 'ADD_LINES',
    before: {
      items_total: locked.items_total, last_batch_no: locked.last_batch_no,
      ...(header.waiterChanged ? { waiter_id: locked.waiter_id } : {}), ...(header.coversChanged ? { covers: locked.covers } : {}),
      ...(header.customerChanged ? { customer_id: locked.customer_id } : {}), ...(allergyChanged ? { allergy: locked.customer_allergy } : {}),
    },
    after: {
      items_total: after.items_total, last_batch_no: batchNo, lines: auditLines(lines),
      ...(header.waiterChanged ? { waiter_id: header.waiterId } : {}), ...(header.coversChanged ? { covers: header.covers } : {}),
      ...(header.customerChanged ? { customer_id: header.customerId } : {}), ...(allergyChanged ? { allergy: after.customer_allergy } : {}),
    },
  });
  // The whole order is the answer (6.6); read in this transaction, it is the save's own state.
  const order = (await readOrder(client, branch, input.orderId))!;
  const newTicketIds = new Set(tickets.map(ticket => ticket.id));
  // Mahir 1.4 (5.3): a changed waiter / covers re-publishes the order's other tickets that are not CANCELLED (the KDS
  // card shows them); lock order orders -> tickets (POS-4 2.4). CRM-6: a changed customer or kept allergy too.
  const others = header.waiterChanged || header.coversChanged || header.customerChanged || allergyChanged
    ? (await openTicketIds(client, input.orderId)).filter(id => !newTicketIds.has(id))
    : [];
  const cards = await readCards(client, [...newTicketIds, ...others]);
  return { order, menuVersion: cart.menuVersion, live: { order: rowOf(order), tickets: cards } };
}

/** The order's tickets that are not CANCELLED, locked (lock order orders -> tickets, POS-4 2.4): the cards a changed order header re-publishes. */
async function openTicketIds(client: PoolClient, orderId: string): Promise<string[]> {
  return (await lockOrderTickets(client, [orderId])).filter(ticket => ticket.status !== 'CANCELLED').map(ticket => ticket.id);
}

/** The order of the caller's branch (another branch's or an unknown id: 404), before it is locked. */
async function orderOfBranch(client: PoolClient, branchId: string, orderId: string): Promise<{ id: string; order_type: OrderType }> {
  const order = (await client.query<{ id: string; order_type: OrderType }>({
    name: 'mahir36b-order-exists', text: 'SELECT id, order_type FROM pos_order WHERE id = $1 AND branch_id = $2', values: [orderId, branchId],
  })).rows[0];
  if (!order) throw orderNotFound();
  return order;
}

interface LockedOrder {
  kitchen_status: string; last_batch_no: number; items_total: string; paid: boolean; order_type: OrderType; waiter_id: string | null; covers: number | null;
  customer_id: string | null; customer_allergy: string | null;
}

/**
 * The lock and the checks "Add items" and the change of a dine-in order's customer (CRM-6) share, in this order: the
 * order FOR UPDATE, 409 ORDER_PAID, CREDIT_APPROVAL_PENDING, ORDER_DONE. The caller found the order in its branch.
 */
async function lockOpenOrder(client: PoolClient, branchId: string, orderId: string): Promise<LockedOrder> {
  const locked = (await client.query<LockedOrder>({
    name: 'crm6-lock-order', text: `SELECT kitchen_status, last_batch_no, items_total::text AS items_total, paid_at IS NOT NULL AS paid,
                                      order_type, waiter_id, covers::int AS covers, customer_id, customer_allergy
                                    FROM pos_order WHERE id = $1 FOR UPDATE`,
    values: [orderId],
  })).rows[0]!;
  markRecordLocked(client, 'POS_ORDER', orderId);
  // POS-3 (pos-3-contract.md 6.6, R-49, PKQ-27): a paid order gets no items; none while a credit approval waits.
  if (locked.paid) throw new AppError(409, 'ORDER_PAID', 'This order is paid; take a new order for the extra item');
  const pending = (await client.query<{ id: string }>({
    name: 'pos3-order-pending-request', text: `SELECT id FROM pos_credit_request WHERE order_id = $1 AND status = 'PENDING'`, values: [orderId],
  })).rows[0];
  if (pending) {
    throw new AppError(409, 'CREDIT_APPROVAL_PENDING', 'A credit approval of this order is waiting; no items can be added now', {
      credit_request: await readCreditRequest(client, branchId, pending.id),
    });
  }
  if (locked.kitchen_status === 'DONE') throw new AppError(409, 'ORDER_DONE', 'This order is Done; take a new order instead');
  return locked;
}

/**
 * CRM-6 (crm-6-counter-kitchen-contract.md 4, R-2): the customer of a sent dine-in order set, changed or removed without
 * new items, through the lock and checks of "Add items" (dineInChange). No batch, line or ticket is made; the same
 * customer again writes nothing (`live` null). The guard copies the name, phone and allergy; the audit is ORDER / SET_CUSTOMER.
 */
export async function setOrderCustomerInTransaction(
  client: PoolClient, input: { orderId: string; customerId: string | null }, auth: AuthContext,
): Promise<{ order: PosOrder; live: CreatedOrder['live'] | null }> {
  const branch = auth.branchId;
  await orderOfBranch(client, branch, input.orderId);
  const locked = await lockOpenOrder(client, branch, input.orderId);
  const header = await dineInChange(client, branch, { customer_id: input.customerId }, locked);
  if (!header.customerChanged) return { order: (await readOrder(client, branch, input.orderId))!, live: null };
  const after = (await client.query<{ customer_allergy: string | null }>({
    name: 'crm6-set-order-customer', text: 'UPDATE pos_order SET customer_id = $2 WHERE id = $1 RETURNING customer_allergy', values: [input.orderId, header.customerId],
  })).rows[0]!;
  await appendOrderAudit(client, auth, {
    entityType: 'ORDER', entityId: input.orderId, action: 'SET_CUSTOMER',
    before: { customer_id: locked.customer_id, allergy: locked.customer_allergy },
    after: { customer_id: header.customerId, allergy: after.customer_allergy },
  });
  const order = (await readOrder(client, branch, input.orderId))!;
  const cards = await readCards(client, await openTicketIds(client, input.orderId));
  return { order, live: { order: rowOf(order), tickets: cards } };
}

/** The board row (POS_ORDER live fields) of an order detail. */
export function rowOf(order: PosOrder): PosOrderRow {
  return {
    id: order.id, order_number: order.order_number, business_day_id: order.business_day_id, token_no: order.token_no, order_type: order.order_type,
    table_name: order.table_name, customer_name: order.customer_name, counter_name: order.counter_name, kitchen_status: order.kitchen_status,
    tickets_total: order.tickets_total, tickets_ready: order.tickets_ready, items_total: order.items_total, grand_total: order.grand_total,
    created_at: order.created_at,
    ready_at: order.ready_at, done_at: order.done_at, payment_state: order.payment_state, rider_id: order.rider_id,
    pending_approval: order.pending_approval, order_reference: order.order_reference, customer_id: order.customer_id,
    waiter_id: order.waiter_id, waiter_name: order.waiter_name, covers: order.covers, planned_rider_id: order.planned_rider_id,
    live_version: order.live_version,
  };
}

/* ---------- Mahir parity 1.4: waiter and covers (mahir-1.4-waiter-covers-contract.md 5.2, 5.3) ---------- */

interface WaiterRef { id: string; name: string; active: boolean }

/** The 409 of a switched-off waiter (with the waiter), shared with the guard's race mapping. */
export const waiterInactive = (waiter: { id: string; name: string } | null) =>
  new AppError(409, 'WAITER_INACTIVE', waiter ? `${waiter.name} is switched off; choose another waiter` : 'This waiter is switched off; choose another waiter',
    waiter ? { waiter: { id: waiter.id, name: waiter.name } } : undefined);

/** A waiter read for an order: unknown / another branch's -> 404, switched off -> 409 (before anything is written). */
function checkWaiter(waiter: WaiterRef | null): WaiterRef {
  if (!waiter) throw waiterNotFound();
  if (!waiter.active) throw waiterInactive(waiter);
  return waiter;
}

/**
 * Add items (5.3): after the existing checks, either key on a non-dine-in order -> 409 NOT_A_DINE_IN_ORDER; a waiter
 * changed to a non-null value is read (plain read, the guard re-checks) -> 404 / 409. What changed is returned.
 * CRM-6 (R-2): the same for `customer_id` (also the body of PUT /api/pos/orders/:id/customer): another type -> 409; a
 * changed, non-null customer is read without a lock (the guard re-checks and writes his name, phone and allergy).
 */
async function dineInChange(
  client: PoolClient, branchId: string, body: Pick<AddLinesInput, 'waiter_id' | 'covers' | 'customer_id'>,
  locked: { order_type: OrderType; waiter_id: string | null; covers: number | null; customer_id: string | null },
): Promise<{ waiterChanged: boolean; waiterId: string | null; coversChanged: boolean; covers: number | null; customerChanged: boolean; customerId: string | null }> {
  if (locked.order_type !== 'DINE_IN') {
    if (body.waiter_id !== undefined || body.covers !== undefined) throw new AppError(409, 'NOT_A_DINE_IN_ORDER', 'Only a dine-in order has a waiter and covers');
    if (body.customer_id !== undefined) throw new AppError(409, 'NOT_A_DINE_IN_ORDER', 'Only a dine-in order\'s customer can be changed');
  }
  const waiterId = body.waiter_id === undefined ? locked.waiter_id : body.waiter_id;
  const covers = body.covers === undefined ? locked.covers : body.covers;
  const waiterChanged = waiterId !== locked.waiter_id;
  if (waiterChanged && waiterId !== null) {
    const waiter = (await client.query<WaiterRef>({
      name: 'mahir14-order-waiter', text: 'SELECT id, name, active FROM pos_waiter WHERE id = $1 AND branch_id = $2', values: [waiterId, branchId],
    })).rows[0] ?? null;
    checkWaiter(waiter);
  }
  const customerId = body.customer_id === undefined ? locked.customer_id : body.customer_id;
  const customerChanged = customerId !== locked.customer_id;
  if (customerChanged && customerId !== null) await readCustomerForOrder(client, branchId, customerId, locked.order_type, false, false);
  return { waiterChanged, waiterId, coversChanged: covers !== locked.covers, covers, customerChanged, customerId };
}

/** The 409 of a switched-off customer, shared with the guard's race mapping (CRM-6). */
export const customerInactive = (name: string | null) =>
  new AppError(409, 'CUSTOMER_INACTIVE', name ? `${name} is switched off; choose another customer` : 'This customer is switched off; choose another customer');

/**
 * The order's customer (contract 3 A9): another branch's or an unknown id is "not found".
 * Locked FOR UPDATE, the same lock as lockCustomer (bill-write.ts), so a concurrent edit waits instead of failing the order
 * trigger with a 500, and pay-and-send (which locks the customer again in settle) cannot deadlock on a shared lock (re-check MAJOR).
 * Mahir 1.3 (D-3, PKQ-104): a Market Delivery order's customer is allowed credit (409 CREDIT_NOT_ALLOWED, as settle answers).
 * Mahir 1.11 (D-1, D-3, D-4, PKQ-62 (b)): a blacklisted customer may order, but has no Market Delivery (409
 * CUSTOMER_BLACKLISTED NO_MARKET_DELIVERY) and his DELIVERY is sent only paid in this request (PAY_FIRST otherwise).
 * CRM-6 (contract 3, 4): `lock` false for the change of a sent dine-in order's customer: a plain read, because the guard
 * writes the name, phone and allergy itself (a switch-off meanwhile is mapped from the guard, mapWaiterRace).
 */
async function readCustomerForOrder(client: PoolClient, branchId: string, customerId: string, orderType: OrderType, paysNow: boolean, lock = true):
  Promise<{ id: string; name: string; phone: string }> {
  const customer = (await client.query<{ id: string; name: string; phone: string; active: boolean; credit_allowed: boolean; blacklisted: boolean;
    blacklist_reason: string | null }>({
    name: lock ? 'mahir111-order-customer' : 'crm6-order-customer',
    text: `SELECT id, name, phone, active, credit_allowed, blacklisted, blacklist_reason FROM pos_customer WHERE id = $1 AND branch_id = $2${lock ? ' FOR UPDATE' : ''}`,
    values: [customerId, branchId],
  })).rows[0];
  if (!customer) throw new AppError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
  if (!customer.active) throw customerInactive(customer.name);
  if (orderType === 'MARKET_DELIVERY') {
    await assertCustomerMayTakeCredit(client, branchId, customer, `${customer.name} is not allowed credit`, 'NO_MARKET_DELIVERY');
  }
  if (orderType === 'DELIVERY' && customer.blacklisted && !paysNow) throw customerBlacklisted(customer, 'PAY_FIRST');
  return { id: customer.id, name: customer.name, phone: customer.phone };
}

/** Mahir 1.3 (6.1, D-8): an order type switched off for the branch (Car Service). */
export const orderTypeOff = (orderType: OrderType) => new AppError(409, 'ORDER_TYPE_OFF', 'Car Service is switched off for this branch', { order_type: orderType });

/**
 * POS-4 (2.4 "Order create", 6.4): the area of a delivery order, read without
 * a lock (review MINOR-2: an edit committed meanwhile is mapped from the guard,
 * mapDeliveryAreaRace); 404 / 409 before anything is written.
 */
async function readDeliveryAreaForOrder(client: PoolClient, branchId: string, body: CreateOrderInput): Promise<DeliveryArea> {
  const area = (await client.query<DeliveryArea>({
    name: 'pos4-order-area', text: `SELECT ${AREA_COLUMNS} FROM pos_delivery_area WHERE id = $1 AND branch_id = $2`, values: [body.delivery_area_id, branchId],
  })).rows[0];
  if (!area) throw new AppError(404, 'DELIVERY_AREA_NOT_FOUND', 'Delivery area not found');
  if (!area.active) throw new AppError(409, 'DELIVERY_AREA_INACTIVE', `${area.name} is switched off; choose another area`, { delivery_area: area });
  if (paisa(area.delivery_charge) !== paisa(body.expected_delivery_charge!)) {
    throw new AppError(409, 'DELIVERY_CHARGE_CHANGED', `The delivery charge of ${area.name} is now Rs ${area.delivery_charge}`, { delivery_area: area });
  }
  const change = body.delivery_charge_change;
  if (change && paisa(change.delivery_charge) > paisa(area.delivery_charge)) {
    throw new AppError(409, 'DELIVERY_CHARGE_ABOVE_AREA', `The delivery charge can be at most ${area.name}'s Rs ${area.delivery_charge}`, {
      area_delivery_charge: area.delivery_charge,
    });
  }
  return area;
}

/* ---------- Done (POS-2 6.7), shared with the POS-4 hand-over (pos-4-contract.md 7.1) ---------- */

export interface LockedTicket { id: string; order_id: string; status: string; department_name: string; batch_no: number; lines_not_ready: number }

/** The tickets of the orders, locked FOR UPDATE in id order (each marked for the live writer). */
export async function lockOrderTickets(client: PoolClient, orderIds: string[]): Promise<LockedTicket[]> {
  const tickets = (await client.query<LockedTicket>({
    name: 'pos4-lock-orders-tickets',
    text: `SELECT t.id, t.order_id, t.status, d.name AS department_name, t.batch_no,
                  (SELECT count(*)::int FROM pos_order_line l WHERE l.ticket_id = t.id AND l.status = 'NEW') AS lines_not_ready
           FROM kds_ticket t JOIN pos_department d ON d.id = t.department_id
           WHERE t.order_id = ANY($1::uuid[]) ORDER BY t.id FOR UPDATE OF t`,
    values: [orderIds],
  })).rows;
  for (const ticket of tickets) markRecordLocked(client, 'KDS_TICKET', ticket.id);
  return tickets;
}

/** The ORDER_NOT_READY ticket shape of POS-2 (6.7). */
export const openTicketsOf = (tickets: LockedTicket[]) => tickets.filter(t => t.status === 'NEW')
  .map(t => ({ id: t.id, department_name: t.department_name, batch_no: t.batch_no, lines_not_ready: t.lines_not_ready }));

export async function appendTicketAudit(client: PoolClient, auth: AuthContext, ticketId: string, orderId: string,
  action: 'READY' | 'RECALL' | 'HANDOVER_READY', lineIds: string[]): Promise<void> {
  await client.query({
    name: 'pos2-ticket-audit',
    text: `INSERT INTO kds_ticket_audit (id, branch_id, ticket_id, order_id, action, line_ids, actor_id, actor_role, session_id)
           VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8, $9)`,
    values: [randomUUID(), auth.branchId, ticketId, orderId, action, lineIds, auth.userId, auth.role, sessionOf(auth)],
  });
}

/**
 * POS-2 Done of one locked order (the only code that marks an order Done):
 * the open lines and tickets Ready stamped with the caller (R-39), the order
 * DONE, the audit ORDER / DONE (`via` RIDER_HANDOVER for a hand-over).
 */
export async function markDoneInTransaction(client: PoolClient, auth: AuthContext, input: {
  orderId: string; kitchenStatusBefore: string; tickets: LockedTicket[]; via?: 'RIDER_HANDOVER' | 'CANCEL';
}): Promise<{ forcedLineIds: string[] }> {
  // POS-5: only NEW tickets are forced Ready (a CANCELLED ticket stays CANCELLED).
  const open = input.tickets.filter(ticket => ticket.status === 'NEW');
  const forcedLineIds: string[] = [];
  if (open.length > 0) {
    const lines = (await client.query<{ id: string; ticket_id: string }>({
      name: 'pos2-handover-lines',
      text: `UPDATE pos_order_line SET status = 'READY', ready_seq = ready_seq + 1, ready_at = clock_timestamp(), ready_by = $2
             WHERE order_id = $1 AND status = 'NEW' RETURNING id, ticket_id`,
      values: [input.orderId, auth.userId],
    })).rows;
    await client.query({
      name: 'pos2-handover-tickets',
      text: `UPDATE kds_ticket SET status = 'READY', ready_at = clock_timestamp(), ready_by = $2 WHERE order_id = $1 AND status = 'NEW'`,
      values: [input.orderId, auth.userId],
    });
    forcedLineIds.push(...lines.map(line => line.id));
    for (const ticket of open) {
      const lineIds = lines.filter(line => line.ticket_id === ticket.id).map(line => line.id).sort();
      await appendTicketAudit(client, auth, ticket.id, input.orderId, 'HANDOVER_READY', lineIds);
    }
  }
  await client.query({
    name: 'pos2-order-done',
    text: `UPDATE pos_order SET kitchen_status = 'DONE', ready_at = COALESCE(ready_at, clock_timestamp()), done_by = $2, done_at = clock_timestamp()
           WHERE id = $1`,
    values: [input.orderId, auth.userId],
  });
  await appendOrderAudit(client, auth, {
    entityType: 'ORDER', entityId: input.orderId, action: 'DONE', before: { kitchen_status: input.kitchenStatusBefore },
    after: { kitchen_status: 'DONE', forced_ticket_ids: open.map(ticket => ticket.id).sort(), ...(input.via ? { via: input.via } : {}) },
  });
  // POS-6 (6, C3 / C4): the lines forced Ready; the caller makes the one stock call (HANDOVER) before it publishes.
  return { forcedLineIds };
}

/** The answer and live rows with the versions the writer drew (6.1: answers carry live_version). */
export function withVersions(created: CreatedOrder, versions: Map<string, string>): CreatedOrder {
  const version = (id: string, current: string) => versions.get(id) ?? current;
  const order = {
    ...created.order, live_version: version(created.order.id, created.order.live_version),
    tickets: created.order.tickets.map(ticket => ({ ...ticket, live_version: version(ticket.id, ticket.live_version) })),
  };
  return {
    order, menuVersion: created.menuVersion,
    live: {
      order: { ...created.live.order, live_version: version(created.live.order.id, created.live.order.live_version) },
      tickets: created.live.tickets.map(card => ({ ...card, live_version: version(card.id, card.live_version) })),
    },
  };
}

/**
 * POS-6 (docs/engineering/pos-6-contract.md 6): the stock-from-sales contract,
 * called once per transaction after POS changed its lines and before its
 * audits and live rows. POS passes what Inventory needs and never puts a
 * result in an answer or a live row (C.0.4).
 */
export const stockFromSales = createStockFromSales();

const saleActor = (auth: AuthContext) => ({ userId: auth.userId, sessionId: sessionOf(auth) });

/**
 * The consume inputs of lines just made Ready (their new ready_seq): size,
 * quantity left (POS-5), the add-ons (one each per unit) and the stock link
 * of the line's department now (P6-3: the department of the line's ticket).
 * A DEAL parent line is never passed (rule 11).
 */
export async function saleConsumeInputs(client: PoolClient, auth: AuthContext, lineIds: string[], cause: SaleCause): Promise<SaleConsumeInput[]> {
  if (lineIds.length === 0) return [];
  const rows = (await client.query<{ id: string; menu_item_size_id: string; ready_seq: number; quantity: number; location_id: string | null; addons: string[];
    order_type: SaleConsumeInput['orderType'] }>({
    name: 'pos6-sale-lines',
    text: `SELECT l.id, l.menu_item_size_id, l.ready_seq, (l.quantity - pos_line_cancelled_quantity(l.id))::int AS quantity,
                  d.stock_location_id AS location_id, o.order_type,
                  ARRAY(SELECT a.addon_id::text FROM pos_order_line_addon a WHERE a.line_id = l.id ORDER BY a.sort_order, a.addon_id) AS addons
           FROM pos_order_line l JOIN pos_order o ON o.id = l.order_id LEFT JOIN pos_department d ON d.id = l.department_id
           WHERE l.id = ANY($1::uuid[]) AND l.line_kind <> 'DEAL'
           ORDER BY l.id`,
    values: [lineIds],
  })).rows;
  return rows.map(row => ({
    branchId: auth.branchId, orderLineId: row.id, readySeq: row.ready_seq, locationId: row.location_id, menuItemSizeId: row.menu_item_size_id,
    orderType: row.order_type, addons: row.addons.map(addonId => ({ addonId, quantity: 1 })), quantity: row.quantity, actor: saleActor(auth), cause,
  }));
}

/** C1, C3, C4: one consume call for the lines made Ready in this transaction. */
export async function consumeReadyLines(client: PoolClient, auth: AuthContext, lineIds: string[], cause: 'READY' | 'HANDOVER'): Promise<void> {
  const inputs = await saleConsumeInputs(client, auth, lineIds, cause);
  if (inputs.length > 0) await stockFromSales.consumeOnReadyBatch(client, inputs);
}

/** C2: the take-back of lines just put back to NEW (a recall keeps ready_seq). */
export async function reverseTakenBackLines(client: PoolClient, auth: AuthContext, lineIds: string[]): Promise<void> {
  if (lineIds.length === 0) return;
  const rows = (await client.query<{ id: string; ready_seq: number }>({
    name: 'pos6-takeback-lines', text: 'SELECT id, ready_seq FROM pos_order_line WHERE id = ANY($1::uuid[]) ORDER BY id', values: [lineIds],
  })).rows;
  const inputs: SaleTakeBackInput[] = rows.map(row => ({ branchId: auth.branchId, orderLineId: row.id, readySeq: row.ready_seq, actor: saleActor(auth) }));
  await stockFromSales.reverseOnTakeBackBatch(client, inputs);
}
