import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import type { InventorySettingsRepository } from '../application/inventory-settings-repository.js';
import {
  INVENTORY_SETTING_DEFAULTS, INVENTORY_SETTING_KEYS, type InventorySettings, type InventorySettingsPatch, type InventorySettingValues,
} from '../domain/inventory-settings.js';
import { readActor } from './actor-row.js';
import { sessionIdOf } from './recipe-audit.js';
import { readerFor, withRetriedTransaction } from './transaction.js';

type Db = Pick<PoolClient, 'query'>;

interface SettingDbRow extends InventorySettingValues { updated_at: Date; updated_by: string; updated_by_name: string }

const SELECT_SETTING = `SELECT s.expiry_label_enabled, s.updated_at, s.updated_by, u.display_name AS updated_by_name
  FROM inventory_setting s JOIN app_user u ON u.id = s.updated_by WHERE s.branch_id = $1`;

function toSettings(row: SettingDbRow | undefined): InventorySettings {
  if (!row) return { ...INVENTORY_SETTING_DEFAULTS, updated_at: null, updated_by: null };
  return {
    expiry_label_enabled: row.expiry_label_enabled, updated_at: row.updated_at.toISOString(),
    updated_by: { id: row.updated_by, name: row.updated_by_name },
  };
}

const valuesOf = (row: InventorySettingValues | undefined): InventorySettingValues => ({
  expiry_label_enabled: row?.expiry_label_enabled ?? INVENTORY_SETTING_DEFAULTS.expiry_label_enabled,
});

async function lockedValues(db: Db, branchId: string): Promise<InventorySettingValues | undefined> {
  return (await db.query<InventorySettingValues>(
    'SELECT expiry_label_enabled FROM inventory_setting WHERE branch_id = $1 FOR UPDATE', [branchId],
  )).rows[0];
}

/**
 * Mahir 5.6 (contract 2, 4): one inventory_setting row per branch (no row = defaults, never deleted) and its
 * append-only audit. The update takes the shape of the POS settings update (1.3 contract 6.3): the row locked, the
 * changed keys only written and audited (before / after: those keys), the same values -> nothing written.
 */
export class PgInventorySettingsRepository implements InventorySettingsRepository {
  constructor(private readonly pool: Pool) {}

  async get(auth: AuthContext): Promise<InventorySettings> {
    return toSettings((await readerFor(this.pool).query<SettingDbRow>(SELECT_SETTING, [auth.branchId])).rows[0]);
  }

  async update(patch: InventorySettingsPatch, auth: AuthContext): Promise<InventorySettings> {
    return withRetriedTransaction(this.pool, async client => {
      // The acting user's row (an inactive or moved user: 403, as every Inventory write); the database stamps the role from it.
      await readActor(client, auth, { lock: true });
      let row = await lockedValues(client, auth.branchId);
      let before = valuesOf(row);
      const after = (): InventorySettingValues => ({ expiry_label_enabled: patch.expiry_label_enabled ?? before.expiry_label_enabled });
      let changed = INVENTORY_SETTING_KEYS.filter(key => after()[key] !== before[key]);
      if (changed.length === 0) return this.read(client, auth.branchId);
      if (!row) {
        const inserted = await client.query(
          `INSERT INTO inventory_setting (branch_id, expiry_label_enabled, updated_by) VALUES ($1, $2, $3)
           ON CONFLICT (branch_id) DO NOTHING RETURNING branch_id`,
          [auth.branchId, after().expiry_label_enabled, auth.userId],
        );
        if (inserted.rowCount === 0) {
          // A concurrent first change won: compare again with its committed values.
          row = await lockedValues(client, auth.branchId);
          before = valuesOf(row);
          changed = INVENTORY_SETTING_KEYS.filter(key => after()[key] !== before[key]);
          if (changed.length === 0) return this.read(client, auth.branchId);
        }
      }
      const next = after();
      if (row) {
        await client.query('UPDATE inventory_setting SET expiry_label_enabled = $2, updated_by = $3 WHERE branch_id = $1',
          [auth.branchId, next.expiry_label_enabled, auth.userId]);
      }
      const pick = (values: InventorySettingValues) => Object.fromEntries(changed.map(key => [key, values[key]]));
      await client.query(
        `INSERT INTO inventory_setting_audit (id, branch_id, actor_id, session_id, before_data, after_data)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
        [randomUUID(), auth.branchId, auth.userId, sessionIdOf(auth), JSON.stringify(pick(before)), JSON.stringify(pick(next))],
      );
      return this.read(client, auth.branchId);
    });
  }

  private async read(db: Db, branchId: string): Promise<InventorySettings> {
    return toSettings((await db.query<SettingDbRow>(SELECT_SETTING, [branchId])).rows[0]);
  }
}
