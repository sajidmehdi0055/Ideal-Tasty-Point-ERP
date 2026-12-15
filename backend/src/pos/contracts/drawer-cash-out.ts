import type { PoolClient } from 'pg';
import { requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { cashOutInShift, readOwnOpenShift } from '../persistence/shift-sql.js';

/**
 * POS drawer cash-out write contract (docs/engineering/pur-2-contract.md 5.2;
 * MODULE-BOUNDARIES.md B-1). POS defines and implements it; the Purchaser
 * module consumes it (drawer advance, PKQ-15 / PKQ-83) and imports only the
 * type. POS imports no Purchaser code. Purchaser never writes pos_* tables.
 */
export interface DrawerCashOutContract {
  /**
   * Inside the CALLER's transaction (client). A CASH_OUT of `amount` from the
   * caller's OWN OPEN shift (pos_shift.cashier_id = auth.userId), with the same
   * rules, locks and audit as POST /api/pos/shifts/:id/cash-entries (pos-3 2.4,
   * 6.7): needs pos.cash.inout (403 FORBIDDEN); no open shift -> 409 NO_OPEN_SHIFT;
   * the shift found but closed before its row lock was taken (a concurrent
   * close) -> 409 SHIFT_NOT_OPEN; amount > drawer -> 409 CASH_OUT_EXCEEDS_DRAWER
   * { expected_cash }; pos_money_audit SHIFT / CASH_OUT. Throws AppError to
   * refuse: the caller's whole transaction rolls back. requestKey / requestHash
   * fill the CASH_OUT's own retry columns (unique per cashier).
   */
  cashOutForPurchaserAdvance(client: PoolClient, auth: AuthContext, input: {
    amount: string;          // "20000.00", positive
    reason: string;          // "Advance to purchaser Aslam" (POS reason rules, 3 ... 200)
    requestKey: string;      // "pur-adv-<purchaser cash entry id>"
    requestHash: string;     // sha256 hex of "PURCHASER_ADVANCE:<entry id>:<amount>"
  }): Promise<{ cashEntryId: string; shiftId: string; counterName: string; drawerAfter: string }>;
  /**
   * Read only (PUR-2 8.2 CashEntry.pos_counter_name, MoneyResult.pos on a
   * replay): per CASH_OUT written by this contract, its shift, the counter's
   * name and the drawer right after it. Cash entries of another branch are
   * left out.
   */
  drawerParts(client: Pick<PoolClient, 'query'>, branchId: string, cashEntryIds: readonly string[]):
    Promise<Map<string, { shiftId: string; counterName: string; drawerAfter: string }>>;
}

/** The request key prefix reserved for this contract; the cash in / out route refuses it from a client. */
export const PURCHASER_ADVANCE_KEY_PREFIX = 'pur-adv-';

const REQUEST_KEY = /^pur-adv-[0-9a-f-]{36}$/;
const REQUEST_HASH = /^[0-9a-f]{64}$/;
const AMOUNT = /^[1-9]\d{0,7}\.\d{2}$|^0\.(0[1-9]|[1-9]\d)$/;

/** The POS implementation: one code path with the cash in / out route (shift-sql.ts cashOutInShift). */
export class PosDrawerCashOut implements DrawerCashOutContract {
  async cashOutForPurchaserAdvance(client: PoolClient, auth: AuthContext, input: {
    amount: string; reason: string; requestKey: string; requestHash: string;
  }): Promise<{ cashEntryId: string; shiftId: string; counterName: string; drawerAfter: string }> {
    requirePermission(auth, 'pos.cash.inout');
    // Programming errors of the caller, never a client's input.
    if (!REQUEST_KEY.test(input.requestKey) || !REQUEST_HASH.test(input.requestHash) || !AMOUNT.test(input.amount)) {
      throw new Error('Drawer cash-out contract called with an invalid key, hash or amount');
    }
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 200) throw new Error('Drawer cash-out contract called with an invalid reason');
    const shift = await readOwnOpenShift(client, auth);
    if (!shift) throw new AppError(409, 'NO_OPEN_SHIFT', 'Open your shift first');
    // POS's own retry lock (pos-3 2.4), with the key unique per purchaser advance.
    await client.query({
      name: 'pos3-cash-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', values: [`pos-cash:${auth.branchId}:${auth.userId}:${input.requestKey}`],
    });
    const written = await cashOutInShift(client, auth, shift.id, { kind: 'CASH_OUT', amount: input.amount, reason },
      { key: input.requestKey, hash: input.requestHash });
    return { cashEntryId: written.entryId, shiftId: shift.id, counterName: shift.counter_name, drawerAfter: written.drawerAfter };
  }

  async drawerParts(client: Pick<PoolClient, 'query'>, branchId: string, cashEntryIds: readonly string[]):
    Promise<Map<string, { shiftId: string; counterName: string; drawerAfter: string }>> {
    if (cashEntryIds.length === 0) return new Map();
    const rows = (await client.query<{ id: string; shift_id: string; counter_name: string; drawer_after: string }>({
      name: 'pur2-pos-drawer-parts',
      text: `SELECT e.id, e.shift_id, c.name AS counter_name,
                    (SELECT COALESCE(sum(x.amount), 0) FROM pos_cash_entry x
                     WHERE x.shift_id = e.shift_id AND (x.created_at, x.id) <= (e.created_at, e.id))::numeric(14,2)::text AS drawer_after
             FROM pos_cash_entry e JOIN pos_shift s ON s.id = e.shift_id JOIN pos_counter c ON c.id = s.pos_counter_id
             WHERE e.id = ANY($1::uuid[]) AND e.branch_id = $2 AND e.kind = 'CASH_OUT'`,
      values: [[...new Set(cashEntryIds)], branchId],
    })).rows;
    return new Map(rows.map(r => [r.id, { shiftId: r.shift_id, counterName: r.counter_name, drawerAfter: r.drawer_after }]));
  }
}
