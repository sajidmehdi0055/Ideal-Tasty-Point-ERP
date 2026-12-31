import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { withCustomerLabels } from './helpers/customer-label-schema.js';
import { withCustomRoleColumns } from './helpers/custom-role-schema.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 1.11, migration 202612310340 (docs/engineering/mahir-1.11-customer-delivery-contract.md 4.5 "Proof"),
 * on a disposable per-run schema: Down / Up over earlier orders and a legacy blacklisted customer (flag only) restores the
 * three order guard functions and the audit checks exactly and applies again (re-run no-op, grants applied twice); the
 * blacklist, no-credit, no-Market-Delivery and pay-first rules, the planned rider and the delivery correction hold in the
 * database for the owner and the runtime role; Down refuses (and changes nothing) once a 1.11 record exists.
 */
const h = createHarness('mahir111m');
const f = pos3(h);
let m: Menu;
const MIGRATION = '202612310340_pos_customer_delivery';
const url = () => process.env.TEST_DATABASE_URL!;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const latest = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name as string;
const constraintDef = async (table: string, constraint: string) => (await h.admin.query<{ d: string }>(
  'SELECT pg_get_constraintdef(c.oid) AS d FROM pg_constraint c WHERE c.conrelid = $1::regclass AND c.conname = $2', [table, constraint])).rows[0]?.d ?? '';
const fn = async (name: string) => (await h.admin.query<{ d: string | null }>(
  'SELECT CASE WHEN to_regproc($1) IS NULL THEN NULL ELSE pg_get_functiondef(to_regproc($1)) END AS d', [name])).rows[0]!.d;
const columns = async (table: string) => (await h.admin.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2
  ORDER BY ordinal_position`, [h.schema, table])).rows.map(r => r.column_name as string);
const shapes = async () => ({
  guard_order: await fn('pos_guard_order'), guard_delivery: await fn('pos_guard_order_delivery'), guard_customer: await fn('pos_guard_order_customer'),
  planned: await fn('pos_order_planned_rider'), corrected: await fn('pos_order_delivery_corrected'),
  action: await constraintDef('pos_money_audit', 'pos_money_audit_action'), entity: await constraintDef('pos_money_audit', 'pos_money_audit_entity_type_check'),
  customer: await columns('pos_customer'), charge_change: await columns('pos_delivery_charge_change'),
  tables: (await h.admin.query(`SELECT to_regclass('pos_order_rider_plan')::text AS p, to_regclass('pos_order_delivery_correction')::text AS c`)).rows[0],
  // Amendment 1 (contract 13.3): the BLACKLIST kind, the basis function, the three re-created approval functions.
  guard_blacklist: await fn('pos_guard_customer_blacklist'), guard_approval: await fn('pos_guard_approval_request'),
  approval_state: await fn('pos_check_approval_request_state'), day_approvals: await fn('pos_guard_business_day_approvals'),
  basis: await fn('pos_approval_basis'), approval: await columns('pos_approval_request'),
  kind: await constraintDef('pos_approval_request', 'pos_approval_request_kind_check'),
  subject: await constraintDef('pos_approval_request', 'pos_approval_request_subject'),
  order_nullable: (await h.admin.query(`SELECT is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'pos_approval_request'
    AND column_name = 'order_id'`, [h.schema])).rows[0].is_nullable as string,
  approval_indexes: (await h.admin.query(`SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = 'pos_approval_request' ORDER BY indexname`,
    [h.schema])).rows.map(r => r.indexname as string),
  triggers: (await h.admin.query(`SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND NOT t.tgisinternal AND (t.tgname LIKE '%blacklist%' OR t.tgname LIKE '%reset_guard%') ORDER BY t.tgname`, [h.schema]))
    .rows.map(r => r.tgname as string),
});
const row = async (table: string, id: string) => (await h.admin.query(`SELECT to_jsonb(t) AS r FROM ${table} t WHERE id = $1`, [id])).rows[0]!.r as Json;

/** One statement (after `before`), rolled back, as the owner or the runtime role; returns the error message or null. */
async function attempt(sql: string, params: unknown[], options: { runtime?: boolean; before?: string[] } = {}): Promise<string | null> {
  const client = await (options.runtime ? h.runtime : h.admin).connect();
  try {
    await client.query('BEGIN');
    for (const statement of options.before ?? []) await client.query(statement);
    try {
      await client.query(sql, params);
    } catch (error) {
      return (error as Error).message;
    }
    return null;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}
/** Inserts a copy of order `id` (new id and number, a fresh first batch) with `changes`; the deferred checks run at once. */
const copyOrder = (id: string, changes: Json, immediate: string[] = []) => attempt(
  `INSERT INTO pos_order SELECT (jsonb_populate_record(o, to_jsonb(o) || $2::jsonb)).* FROM pos_order o WHERE o.id = $1`,
  [id, JSON.stringify({ id: randomUUID(), order_number: 900_000 + Math.floor(Math.random() * 90_000), token_no: 20_000 + Math.floor(Math.random() * 10_000), kitchen_status: 'IN_KITCHEN',
    last_batch_no: 1, live_version: 0, paid_at: null, ready_at: null, done_by: null, done_at: null, ...changes })],
  { before: immediate.map(name => `SET CONSTRAINTS ${name} IMMEDIATE`) });
const insertRow = (table: string, values: Json, options: { runtime?: boolean; before?: string[] } = {}) => {
  const names = Object.keys(values);
  return attempt(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map(n => values[n]), options);
};

let phoneSeq = 6_000_000;
const nextPhone = () => { phoneSeq += 1; return `0333${String(phoneSeq).padStart(7, '0')}`; };
const creditCustomer = async () =>
  (await h.ok('Manager', 'POST', '/api/pos/customers', { name: uniq('Credit'), phone: nextPhone(), credit_allowed: true, credit_limit: '5000' })).json() as Json;
const blacklist = async (id: string) => {
  const response = await h.call('Manager', 'PUT', `/api/pos/customers/${id}/blacklist`, { blacklisted: true, reason: 'Fake orders' });
  expect(response.statusCode, response.body).toBe(200);
};
let gulberg: Json;
let dha: Json;
let asif: string;
let offRider: string;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  gulberg = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('Gulberg'), delivery_charge: '150', return_minutes: 45 })).json();
  dha = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('DHA'), delivery_charge: '250', return_minutes: 90 })).json();
  asif = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Asif'), phone: '0300 1112223' })).json().id;
  offRider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Off'), phone: '0300 1112225' })).json().id;
  await h.ok('Manager', 'PATCH', `/api/pos/riders/${offRider}`, { active: false }, 200);
  await f.openShift('Cashier', m.counter, '5000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

const deliveryTo = (area: Json) => ({ ...f.delivery(f.burger(), '850.00'), delivery_area_id: area.id, expected_delivery_charge: area.delivery_charge });

describe(`migration ${MIGRATION}`, () => {
  it('Down / Up over earlier orders and a legacy blacklisted customer: exact restore, re-widen, re-run no-op, rows unchanged', async () => {
    // Earlier data: an unpaid delivery order, a credit customer (made through today's API at the latest migration, before
    // the later slices are stepped back).
    const order = await f.send('Cashier', deliveryTo(gulberg));
    const legacy = await creditCustomer();
    const orderBefore = await row('pos_order', order.id);
    delete orderBefore.customer_allergy; // CRM-6 (202612310880) is stepped back with the later slices
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    expect(await latest()).toBe(MIGRATION);
    const widened = await shapes();
    expect(widened.customer.slice(-5)).toEqual(['blacklist_reason', 'blacklisted_by', 'blacklisted_at', 'blacklist_approved_by', 'blacklist_request_id']);
    expect(widened.approval.at(-1)).toBe('customer_id');
    expect([widened.order_nullable, widened.basis !== null, widened.kind, widened.subject]).toEqual(['YES', true, expect.stringContaining(`'BLACKLIST'::text`),
      expect.stringContaining('BLACKLIST')]);
    expect(widened.approval_indexes).toContain('pos_approval_request_one_pending_customer');
    expect(widened.guard_approval).toContain('pos_approval_basis(NEW.kind, NEW.order_id, NEW.customer_id)');
    expect(widened.day_approvals).toContain(`kind <> 'BLACKLIST'`);
    expect(widened.approval_state).toContain('blacklist_request_id = NEW.id');
    expect(widened.charge_change.at(-1)).toBe('correction_id');
    expect(widened.tables).toEqual({ p: 'pos_order_rider_plan', c: 'pos_order_delivery_correction' });
    expect(widened.guard_order).toContain('pos_order_delivery_corrected(OLD, NEW)');
    expect(widened.guard_delivery).toContain('pos_order_delivery_corrected(OLD, NEW)');
    expect(widened.guard_customer).toContain('A blacklisted customer has no Market Delivery (PKQ-62)');
    expect(widened.action).toContain(`'RIDER_PLAN'::text`);
    expect(widened.action).toContain(`'DELIVERY_CORRECTION'::text`);

    // Down without 1.11 records: no tables, columns, triggers or helpers; the guards and audit checks of before.
    await runAuthoritativeMigrateDown(url(), h.schema);
    const restored = await shapes();
    expect(restored.customer).toEqual(widened.customer.slice(0, -5));
    expect(restored.approval).toEqual(widened.approval.slice(0, -1));
    expect([restored.order_nullable, restored.basis, restored.subject, restored.guard_blacklist]).toEqual(['NO', null, '', null]);
    expect(restored.kind).not.toMatch(/BLACKLIST/);
    expect(restored.approval_indexes).not.toContain('pos_approval_request_one_pending_customer');
    for (const body of [restored.guard_approval, restored.approval_state, restored.day_approvals]) expect(body).not.toMatch(/BLACKLIST|pos_approval_basis/);
    // The three approval functions are the 202612200010 texts exactly (their source compared as written).
    expect(restored.guard_approval).toContain(`IF NEW.basis <> pos_order_fingerprint(NEW.order_id, NEW.kind <> 'DISCOUNT') THEN`);
    expect(restored.charge_change).toEqual(widened.charge_change.slice(0, -1));
    expect([restored.tables, restored.triggers, restored.planned, restored.corrected]).toEqual([{ p: null, c: null }, [], null, null]);
    for (const guard of [restored.guard_order, restored.guard_delivery, restored.guard_customer]) {
      expect(guard).not.toMatch(/pos_order_delivery_corrected|blacklisted/);
    }
    expect(restored.action).not.toMatch(/RIDER_PLAN|DELIVERY_CORRECTION/);
    expect(restored.entity).toBe(widened.entity);

    // A legacy blacklisted customer (flag only, 1.2) made before 1.11.
    await h.admin.query('UPDATE pos_customer SET blacklisted = true WHERE id = $1', [legacy.id]);

    // Up again (a re-run is a no-op), the shipped grants applied twice: the same objects; the rows untouched.
    await runAuthoritativeMigrate(url(), h.schema);
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    // Later slices (e.g. 4.3) sit on top: the grants need them; step back to 1.11 for its checks.
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    expect([await latest(), await shapes()]).toEqual([MIGRATION, widened]);
    expect(await row('pos_order', order.id)).toEqual(orderBefore);
    expect(await row('pos_customer', legacy.id)).toMatchObject({ blacklisted: true, blacklist_reason: null, blacklisted_by: null, blacklisted_at: null });
    // The legacy row stays editable outside the blacklist columns (no backfill, no reason needed).
    expect(await attempt('UPDATE pos_customer SET credit_limit = 6000 WHERE id = $1', [legacy.id])).toBeNull();
    expect(await attempt('UPDATE pos_customer SET credit_limit = 6000 WHERE id = $1', [legacy.id], { runtime: true })).toBeNull();

    // A legacy flag alone does not block Down; Down restores exactly the same texts again; Up again.
    await runAuthoritativeMigrateDown(url(), h.schema);
    expect(await shapes()).toEqual(restored);
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    expect(await shapes()).toEqual(widened);

    // Amendment 1: a BLACKLIST request (of any status; here withdrawn, no customer touched) refuses Down, which changes nothing.
    await withCustomRoleColumns(h.admin, () => withCustomerLabels(h.admin, async () => {
      const target = (await h.ok('Cashier', 'POST', '/api/pos/customers/counter', { name: uniq('Asked'), phone: nextPhone() })).json();
      const request = await h.call('Cashier', 'PUT', `/api/pos/customers/${target.id}/blacklist`, { blacklisted: true, reason: 'Fake orders' });
      expect(request.statusCode, request.body).toBe(202);
      await h.ok('Cashier', 'POST', `/api/pos/approval-requests/${request.json().approval_request.id}/withdraw`, {}, 200);
    }));
    expect(await h.count(`SELECT count(*) AS n FROM pos_customer WHERE blacklist_reason IS NOT NULL OR blacklisted_by IS NOT NULL`)).toBe(0);
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({
      stderr: expect.stringMatching(/^error: Rollback of slice 1\.11 refused: blacklist reasons or requests, planned riders or delivery corrections exist$/m) });
    expect([await latest(), await shapes()]).toEqual([MIGRATION, widened]);
    // Back to the latest schema (later slices) for the tests below.
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
  }, 300_000);

  it('blacklist columns: set with a reason and by whom, never edited in place, CHECKed; the runtime role cannot stamp the time', async () => {
    const c = await creditCustomer();
    const manager = h.users.Manager!.id;
    expect(await attempt('UPDATE pos_customer SET blacklisted = true WHERE id = $1', [c.id])).toMatch(/blacklisted with a reason and by whom/);
    expect(await attempt(`UPDATE pos_customer SET blacklisted = true, blacklist_reason = 'Fake orders' WHERE id = $1`, [c.id]))
      .toMatch(/blacklisted with a reason and by whom/);
    expect(await attempt(`UPDATE pos_customer SET blacklisted = true, blacklist_reason = 'ab', blacklisted_by = $2 WHERE id = $1`, [c.id, manager]))
      .toMatch(/blacklist_reason/);
    expect(await attempt(`UPDATE pos_customer SET blacklisted = true, blacklist_reason = ' Fake ', blacklisted_by = $2 WHERE id = $1`, [c.id, manager]))
      .toMatch(/blacklist_reason/);
    expect(await attempt(`UPDATE pos_customer SET blacklisted_at = now() WHERE id = $1`, [c.id], { runtime: true })).toMatch(/permission denied/);
    await blacklist(c.id);
    const set = await row('pos_customer', c.id);
    expect(set).toMatchObject({ blacklisted: true, blacklist_reason: 'Fake orders', blacklisted_by: manager, blacklisted_at: expect.any(String) });
    for (const change of [`blacklist_reason = 'Other words'`, `blacklisted_by = '${h.users.Cashier!.id}'`, `blacklisted_at = now() - interval '1 day'`]) {
      expect([change, await attempt(`UPDATE pos_customer SET ${change} WHERE id = $1`, [c.id])]).toEqual([change, expect.stringMatching(/not edited/)]);
    }
    expect(await attempt(`UPDATE pos_customer SET blacklist_reason = 'Other words' WHERE id = $1`, [c.id], { runtime: true })).toMatch(/not edited/);
    // Removal clears the three (the money audit keeps the before / after).
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE pos_customer SET blacklisted = false WHERE id = $1', [c.id]);
      expect((await client.query('SELECT blacklist_reason, blacklisted_by, blacklisted_at FROM pos_customer WHERE id = $1', [c.id])).rows[0])
        .toEqual({ blacklist_reason: null, blacklisted_by: null, blacklisted_at: null });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('a blacklisted customer: no Market Delivery, no credit part, no credit request; a DELIVERY order is paid at COMMIT', async () => {
    const c = await creditCustomer();
    const clean = await creditCustomer();
    const base = await f.send('Cashier', deliveryTo(gulberg));
    const as = (x: Json) => ({ customer_id: x.id, customer_name: x.name, customer_phone: x.phone });
    // The copy itself is accepted for a customer who is not blacklisted (so each refusal below is the 1.11 rule).
    expect(await copyOrder(base.id, as(clean), ['pos_order_blacklist_pay_first'])).toBeNull();
    expect(await copyOrder(base.id, { ...as(clean), order_type: 'MARKET_DELIVERY' })).toBeNull();
    await blacklist(c.id);
    expect(await copyOrder(base.id, { ...as(c), order_type: 'MARKET_DELIVERY' })).toMatch(/A blacklisted customer has no Market Delivery \(PKQ-62\)/);
    expect(await copyOrder(base.id, as(c), ['pos_order_blacklist_pay_first'])).toMatch(/sent paid \(Pay & Send\) \(PKQ-62\)/);
    // An unpaid delivery sent before the blacklist is not touched; its customer may still be updated.
    const sentBefore = await f.send('Cashier', { ...deliveryTo(gulberg), customer_id: clean.id });
    await blacklist(clean.id);
    expect(await row('pos_order', sentBefore.id)).toMatchObject({ paid_at: null, customer_id: clean.id });

    const payment = { id: randomUUID(), branch_id: 'branch-main', bill_id: randomUUID(), part_no: 1, shift_id: randomUUID(), method_id: randomUUID(),
      method_kind: 'CREDIT', method_name: 'Credit', amount: '10', received_by: h.users.Cashier!.id, customer_id: c.id };
    expect(await insertRow('pos_payment', payment)).toMatch(/A blacklisted customer gets no credit \(PKQ-62\)/);
    expect(await insertRow('pos_payment', payment, { runtime: true })).toMatch(/A blacklisted customer gets no credit \(PKQ-62\)/);
    expect(await insertRow('pos_payment', { ...payment, method_kind: 'CASH', customer_id: null })).not.toMatch(/blacklisted/);
    const request = { id: randomUUID(), branch_id: 'branch-main', request_number: 1, order_id: base.id, customer_id: c.id, shift_id: randomUUID(),
      requested_by: h.users.Cashier!.id, bill_total: '10', credit_amount: '10', outstanding_before: '0', credit_limit: '5000', parts: '[]' };
    expect(await insertRow('pos_credit_request', request)).toMatch(/A blacklisted customer gets no credit \(PKQ-62\)/);
  });

  it('pos_order_rider_plan: delivery only, active rider, a change, not after hand-over; append-only for the owner and the runtime role', async () => {
    const order = await f.send('Cashier', deliveryTo(gulberg));
    const takeaway = await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    const plan = (orderId: string, rider: string | null, options = {}) =>
      insertRow('pos_order_rider_plan', { id: randomUUID(), branch_id: 'branch-main', order_id: orderId, rider_id: rider, planned_by: h.users.Cashier!.id }, options);
    expect(await plan(takeaway.id, asif)).toMatch(/Only a delivery order has a planned rider/);
    expect(await plan(order.id, offRider)).toMatch(/active rider of the branch/);
    expect(await plan(order.id, null)).toMatch(/changes the planned rider/);
    expect(await plan(order.id, asif, { runtime: true })).toBeNull();
    const planned = await h.call('Cashier', 'PUT', `/api/pos/orders/${order.id}/planned-rider`, { rider_id: asif, expected_rider_id: null });
    expect(planned.statusCode, planned.body).toBe(200);
    expect(await plan(order.id, asif)).toMatch(/changes the planned rider/);
    const id = (await h.admin.query('SELECT id FROM pos_order_rider_plan WHERE order_id = $1', [order.id])).rows[0].id as string;
    expect(await attempt('UPDATE pos_order_rider_plan SET rider_id = NULL WHERE id = $1', [id])).toMatch(/./);
    expect(await attempt('DELETE FROM pos_order_rider_plan WHERE id = $1', [id])).toMatch(/./);
    expect(await attempt('TRUNCATE pos_order_rider_plan CASCADE', [])).toMatch(/./);
    expect(await attempt('UPDATE pos_order_rider_plan SET rider_id = NULL WHERE id = $1', [id], { runtime: true })).toMatch(/permission denied/);
    expect(await attempt('DELETE FROM pos_order_rider_plan WHERE id = $1', [id], { runtime: true })).toMatch(/permission denied/);
    expect(await attempt('UPDATE pos_order_rider_plan SET plan_no = 9 WHERE id = $1', [id], { runtime: true })).toMatch(/permission denied/);
    const handed = await h.call('Cashier', 'POST', `/api/pos/riders/${asif}/handovers`, { order_ids: [order.id], change_amount: '0', confirm_not_ready: true },
      { 'idempotency-key': key() });
    expect(handed.statusCode, handed.body).toBe(201);
    expect(await plan(order.id, null)).toMatch(/hand-over; the plan does not change/);
  });

  it('pos_order_delivery_correction and the order: only through a matching correction of the same transaction; append-only', async () => {
    const order = await f.send('Cashier', deliveryTo(gulberg));
    const now = await row('pos_order', order.id);
    const body = { id: randomUUID(), branch_id: 'branch-main', order_id: order.id, old_area_id: gulberg.id, new_area_id: dha.id, old_area_charge: '150',
      new_area_charge: '250', old_delivery_charge: '150', old_address: now.delivery_address, new_address: 'House 9, DHA', reason: 'Wrong area typed',
      corrected_by: h.users.Cashier!.id };
    // The order's three delivery columns are refused without a correction, for the owner and the runtime role.
    for (const runtime of [false, true]) {
      expect(await attempt(`UPDATE pos_order SET delivery_address = 'Elsewhere' WHERE id = $1`, [order.id], { runtime })).toMatch(/An order keeps/);
      expect(await attempt('UPDATE pos_order SET delivery_area_id = $2, area_delivery_charge = 250 WHERE id = $1', [order.id, dha.id], { runtime }))
        .toMatch(/keeps its delivery area/);
    }
    expect(await insertRow('pos_order_delivery_correction', { ...body, old_area_charge: '100' })).toMatch(/starts from the order's area/);
    expect(await insertRow('pos_order_delivery_correction', { ...body, old_address: 'Somewhere' })).toMatch(/starts from the order's area/);
    expect(await insertRow('pos_order_delivery_correction', { ...body, new_area_charge: '200' })).toMatch(/new area's delivery charge of this moment \(250\.00\)/);
    expect(await insertRow('pos_order_delivery_correction', { ...body, new_area_id: gulberg.id, new_area_charge: '150', new_address: now.delivery_address }))
      .toMatch(/pos_order_delivery_correction_changes/);
    expect(await insertRow('pos_order_delivery_correction', body, { before: ['SET CONSTRAINTS pos_order_delivery_correction_applied IMMEDIATE'] }))
      .toMatch(/applied to its order in the same transaction/);
    // Correction + matching update in one transaction: accepted for the runtime role; a different address is not.
    const apply = async (address: string) => {
      const client = await h.runtime.connect();
      try {
        await client.query('BEGIN');
        const names = Object.keys(body);
        await client.query(`INSERT INTO pos_order_delivery_correction (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
          names.map(n => (body as Json)[n]));
        await client.query('UPDATE pos_order SET delivery_area_id = $2, area_delivery_charge = 250, delivery_address = $3 WHERE id = $1', [order.id, dha.id, address]);
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        return null;
      } catch (error) {
        return (error as Error).message;
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    };
    expect(await apply('House 9, DHA')).toBeNull();
    expect(await apply('Another house')).toMatch(/./);

    // Through the API (B4); then the correction row is append-only, and a charge reset row needs its own correction's transaction.
    const corrected = await h.call('Cashier', 'PUT', `/api/pos/orders/${order.id}/delivery`, {
      delivery_area_id: dha.id, delivery_address: 'House 9, DHA', reason: 'Wrong area typed', expected_new_area_charge: '250.00',
      expected: { delivery_area_id: gulberg.id, delivery_address: now.delivery_address, delivery_charge: '150.00' } });
    expect(corrected.statusCode, corrected.body).toBe(200);
    const id = corrected.json().correction.id as string;
    expect(await row('pos_order', order.id)).toMatchObject({ delivery_area_id: dha.id, area_delivery_charge: 250, delivery_address: 'House 9, DHA' });
    expect(await attempt(`UPDATE pos_order_delivery_correction SET reason = 'Changed' WHERE id = $1`, [id])).toMatch(/./);
    expect(await attempt('DELETE FROM pos_order_delivery_correction WHERE id = $1', [id])).toMatch(/./);
    expect(await attempt('DELETE FROM pos_order_delivery_correction WHERE id = $1', [id], { runtime: true })).toMatch(/permission denied/);
    expect(await attempt('UPDATE pos_order_delivery_correction SET corrected_at = now() WHERE id = $1', [id], { runtime: true })).toMatch(/permission denied/);
    expect(await insertRow('pos_delivery_charge_change', { id: randomUUID(), branch_id: 'branch-main', order_id: order.id, old_charge: '250', new_charge: '250',
      reason: 'Reset to area', changed_by: h.users.Cashier!.id, correction_id: id })).toMatch(/./);
    const other = await f.send('Cashier', deliveryTo(gulberg));
    expect(await insertRow('pos_delivery_charge_change', { id: randomUUID(), branch_id: 'branch-main', order_id: other.id, old_charge: '150', new_charge: '100',
      reason: 'Reset to area', changed_by: h.users.Cashier!.id, correction_id: id })).toMatch(/resets the charge to the new area's charge/);
  });

  it('Amendment 1 proofs (13.3): the BLACKLIST request and the customer link hold in the database; a waiting one does not block the day close', async () => {
    const cashier = h.users.Cashier!.id;
    const manager = h.users.Manager!.id;
    const c = (await h.ok('Cashier', 'POST', '/api/pos/customers/counter', { name: uniq('Proof'), phone: nextPhone() })).json() as Json;
    const other = (await h.ok('Cashier', 'POST', '/api/pos/customers/counter', { name: uniq('Proof'), phone: nextPhone() })).json() as Json;
    const order = await f.send('Cashier', deliveryTo(gulberg));
    /** Statements in one transaction (rolled back), as the owner or the runtime role; the error message of the first failing one, or null. */
    const tx = async (steps: [string, unknown[]][], runtime = false): Promise<string | null> => {
      const client = await (runtime ? h.runtime : h.admin).connect();
      try {
        await client.query('BEGIN');
        try {
          for (const [sql, params] of steps) await client.query(sql, params);
          await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        } catch (error) {
          return (error as Error).message;
        }
        return null;
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    };
    let number = 900_000 + Math.floor(Math.random() * 50_000);
    const ask = (customer: string | null, extra: Json = {}, id: string = randomUUID()): [string, unknown[]] => {
      const values: Json = { id, branch_id: 'branch-main', request_number: (number += 1), kind: 'BLACKLIST', order_id: null, customer_id: customer,
        requested_by: cashier, action: JSON.stringify({ reason: 'Fake orders' }), amount: '0', bill_total_before: '0', bill_total_after: '0',
        reason: 'Fake orders', ...extra };
      const names = Object.keys(values);
      const at = names.length;
      return [`INSERT INTO pos_approval_request (${names.join(', ')}, basis) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')},
        COALESCE(pos_approval_basis($${at + 1}, $${at + 2}::uuid, $${at + 3}::uuid), md5('x')))`,
      [...names.map(n => values[n]), values.kind, values.order_id, values.customer_id]];
    };
    const decide = (id: string, status = 'APPROVED', by = manager): [string, unknown[]] =>
      ['UPDATE pos_approval_request SET status = $2, decided_by = $3 WHERE id = $1', [id, status, by]];
    const set = (customer: string, extra: Json = {}): [string, unknown[]] => {
      const values: Json = { blacklisted: true, blacklist_reason: 'Fake orders', blacklisted_by: cashier, blacklist_approved_by: manager, ...extra };
      const names = Object.keys(values);
      return [`UPDATE pos_customer SET ${names.map((n, i) => `${n} = $${i + 2}`).join(', ')} WHERE id = $1`, [customer, ...names.map(n => values[n])]];
    };

    // A valid request, approved with its one effect: accepted, also for the runtime role (grants).
    const id = randomUUID();
    expect(await tx([ask(c.id, {}, id), decide(id), set(c.id, { blacklist_request_id: id })])).toBeNull();
    expect(await tx([ask(c.id, {}, id), decide(id), set(c.id, { blacklist_request_id: id })], true)).toBeNull();
    // The request: a customer of its branch who is not blacklisted; one waiting per customer; no order, bill, shift or money; order kinds keep their order.
    expect(await tx([ask(randomUUID())])).toMatch(/customer of its branch who is not blacklisted/);
    expect(await tx([set(c.id, { blacklist_approved_by: null }), ask(c.id)])).toMatch(/customer of its branch who is not blacklisted/);
    expect(await tx([ask(c.id), ask(c.id)])).toMatch(/pos_approval_request_one_pending_customer/);
    expect(await tx([ask(c.id, { order_id: order.id })])).toMatch(/pos_approval_request_subject/);
    expect(await tx([ask(c.id, { amount: '10' })])).toMatch(/pos_approval_request_subject/);
    expect(await tx([ask(c.id, { kind: 'DISCOUNT' })])).toMatch(/pos_approval_request_subject/);
    expect(await tx([ask(null, { kind: 'DISCOUNT', order_id: null })])).toMatch(/pos_approval_request_subject/);
    // APPROVED without its effect -> refused at COMMIT; the effect must be exactly the approved request's.
    expect(await tx([ask(c.id, {}, id), decide(id)])).toMatch(/exactly what was asked/);
    expect(await tx([ask(c.id, {}, id), decide(id), set(other.id, { blacklist_request_id: id })])).toMatch(/set by its approval/);
    expect(await tx([ask(c.id, {}, id), decide(id), set(c.id, { blacklist_request_id: id, blacklist_reason: 'Other words' })])).toMatch(/set by its approval/);
    expect(await tx([ask(c.id, {}, id), decide(id), set(c.id, { blacklist_request_id: id, blacklisted_by: h.users.Owner!.id })]))
      .toMatch(/set by its approval/);
    expect(await tx([ask(c.id, {}, id), decide(id, 'REJECTED'), set(c.id, { blacklist_request_id: id })])).toMatch(/set by its approval/);
    expect(await tx([ask(c.id, {}, id), set(c.id, { blacklist_request_id: id })])).toMatch(/set by its approval/);
    // While one waits, no other set (E-6 backstop); approver = requester refused; a request link needs an approver.
    expect(await tx([ask(c.id), set(c.id, { blacklisted_by: manager, blacklist_approved_by: null })])).toMatch(/waiting for approval: decide it first/);
    expect(await tx([set(c.id, { blacklist_approved_by: cashier })])).toMatch(/pos_customer_blacklist_not_self/);
    expect(await tx([ask(c.id, {}, id), decide(id), set(c.id, { blacklist_request_id: id, blacklist_approved_by: null })]))
      .toMatch(/pos_customer_blacklist_request_approved|set by its approval/);
    // Stays blacklisted: the approval is not edited either.
    expect(await tx([set(c.id), ['UPDATE pos_customer SET blacklist_approved_by = NULL WHERE id = $1', [c.id]]])).toMatch(/not edited/);
    // A waiting BLACKLIST request does not block a day close (DEFAULT (Master)): the approvals guard (first by name) lets it pass.
    const day = (await h.admin.query(`SELECT id FROM pos_business_day WHERE status = 'OPEN' AND branch_id = 'branch-main'`)).rows[0].id as string;
    const close = await tx([ask(c.id), ["UPDATE pos_business_day SET status = 'CLOSED', closed_by = $2 WHERE id = $1", [day, manager]]]);
    expect(close ?? '').not.toMatch(/requests waiting for approval/);
  });

  it('Down refuses (and changes nothing) once a 1.11 record exists', async () => {
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    const widened = await shapes();
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({
      stderr: expect.stringMatching(/^error: Rollback of slice 1\.11 refused: blacklist reasons or requests, planned riders or delivery corrections exist$/m) });
    expect([await latest(), await shapes()]).toEqual([MIGRATION, widened]);
  }, 120_000);
});
