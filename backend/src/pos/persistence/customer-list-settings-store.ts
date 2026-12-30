import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { CUSTOMER_LIST_LIMITS_AT_START, LIMIT_KEYS, type CustomerListLimits, type CustomerListLimitsPatch } from '../domain/customer-lists.js';
import { appendOrderAudit } from './order-write.js';
import { validationError } from './pos-errors.js';

/** CRM-2 (docs/engineering/crm-2-customer-lists-contract.md 3, 4): the limits of the customer lists, on the branch's POS setting row. */
export async function readListLimits(db: Pick<PoolClient, 'query'>, branchId: string): Promise<CustomerListLimits> {
  return (await db.query<CustomerListLimits>({
    name: 'crm2-list-limits', text: `SELECT ${LIMIT_KEYS.join(', ')} FROM pos_setting WHERE branch_id = $1`, values: [branchId],
  })).rows[0] ?? CUSTOMER_LIST_LIMITS_AT_START;
}

/** PATCH: only what changes is written and audited (SETTING / UPDATE); the same values write nothing, not even the row. */
export async function patchListLimits(pool: Pool, auth: AuthContext, patch: CustomerListLimitsPatch): Promise<CustomerListLimits> {
  return withRetriedTransaction(pool, async client => {
    const pick = (limits: CustomerListLimits, keys: (keyof CustomerListLimits)[]) => Object.fromEntries(keys.map(key => [key, limits[key]]));
    const merge = (before: CustomerListLimits) => {
      const after = { ...before };
      for (const key of LIMIT_KEYS) after[key] = patch[key] ?? before[key];
      if (after.crm_lost_days <= after.crm_not_seen_days) {
        throw validationError(['crm_lost_days'], `crm_lost_days must be above crm_not_seen_days (${after.crm_not_seen_days})`);
      }
      return { after, changed: LIMIT_KEYS.filter(key => after[key] !== before[key]) };
    };
    if (merge(await readListLimits(client, auth.branchId)).changed.length === 0) return readListLimits(client, auth.branchId);
    await client.query({ name: 'pos3-setting-row', text: 'INSERT INTO pos_setting (branch_id) VALUES ($1) ON CONFLICT (branch_id) DO NOTHING', values: [auth.branchId] });
    await client.query({ name: 'pos3-lock-setting', text: 'SELECT 1 FROM pos_setting WHERE branch_id = $1 FOR UPDATE', values: [auth.branchId] });
    const before = await readListLimits(client, auth.branchId);
    const { after, changed } = merge(before);
    if (changed.length === 0) return before;
    await client.query(`UPDATE pos_setting SET ${changed.map((key, index) => `${key} = $${index + 3}`).join(', ')}, updated_by = $2 WHERE branch_id = $1`,
      [auth.branchId, auth.userId, ...changed.map(key => after[key])]);
    await appendOrderAudit(client, auth, { entityType: 'SETTING', entityId: null, action: 'UPDATE', before: pick(before, changed), after: pick(after, changed) });
    return after;
  });
}
