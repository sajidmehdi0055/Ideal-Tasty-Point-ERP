import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { isUniqueViolation } from '../../platform/pg-errors.js';
import type { BranchNamedListRepository } from '../application/branch-named-list-service.js';
import type { NamedListErrors, NamedListInput, NamedListPatch, NamedListQuery } from '../domain/branch-named-list.js';
import { likePattern } from '../domain/paging.js';
import { readerFor, withTransaction } from './transaction.js';

/**
 * The tables of one branch named list (contract 3.1). Every value is a constant of the code, never input:
 * `table` (id, branch_id, name, active, created_at, updated_at), `audit` with its key column `auditKey`
 * (id, <key>, branch_id, actor_id, actor_role, action, before_data, after_data), and `count`, the SQL of the
 * usage count of entry `c` answered as `countColumn`.
 */
export interface NamedListTables {
  table: string;
  audit: string;
  auditKey: string;
  countColumn: string;
  count: string;
  errors: NamedListErrors;
}

interface EntryShape { id: string; name: string; active: boolean; created_at: string; updated_at: string }
type EntryRow = Record<string, unknown> & { id: string; name: string; active: boolean; created_at: Date; updated_at: Date };

/**
 * A branch named list on PostgreSQL (item categories 4.1, recipe groups 5.2): the brand master's audit pattern
 * (CREATE / UPDATE, before / after) with the branch (ADR-0026); the same values write nothing.
 */
export class PgBranchNamedList<Entry extends EntryShape> implements BranchNamedListRepository<Entry> {
  private readonly columns: string;

  constructor(private readonly pool: Pool, private readonly tables: NamedListTables) {
    this.columns = `c.id, c.name, c.active, c.created_at, c.updated_at, (${tables.count})::int AS ${tables.countColumn}`;
  }

  private toEntry(row: EntryRow): Entry {
    return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() } as unknown as Entry;
  }

  private async readEntry(client: PoolClient, id: string): Promise<Entry> {
    const result = await client.query<EntryRow>(`SELECT ${this.columns} FROM ${this.tables.table} c WHERE c.id = $1`, [id]);
    return this.toEntry(result.rows[0]!);
  }

  private async appendAudit(client: PoolClient, auth: AuthContext, action: 'CREATE' | 'UPDATE', before: Entry | null, after: Entry): Promise<void> {
    await client.query(
      `INSERT INTO ${this.tables.audit} (id, ${this.tables.auditKey}, branch_id, actor_id, actor_role, action, before_data, after_data)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
      [randomUUID(), after.id, auth.branchId, auth.userId, auth.role, action,
        before === null ? null : JSON.stringify(before), JSON.stringify(after)],
    );
  }

  /** The id of the branch's entry with this name (any case), for the 409 duplicate answer. */
  private async duplicate(name: string, auth: AuthContext, exceptId: string | null): Promise<Error> {
    const found = await readerFor(this.pool).query<{ id: string }>(
      `SELECT id FROM ${this.tables.table} WHERE branch_id = $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3)`,
      [auth.branchId, name, exceptId],
    );
    return this.tables.errors.duplicate(found.rows[0]?.id);
  }

  async create(input: NamedListInput, auth: AuthContext): Promise<Entry> {
    try {
      return await withTransaction(this.pool, async (client) => {
        const taken = await client.query<{ id: string }>(
          `SELECT id FROM ${this.tables.table} WHERE branch_id = $1 AND lower(name) = lower($2)`, [auth.branchId, input.name],
        );
        if (taken.rows[0]) throw this.tables.errors.duplicate(taken.rows[0].id);
        const id = randomUUID();
        await client.query(`INSERT INTO ${this.tables.table} (id, branch_id, name) VALUES ($1, $2, $3)`, [id, auth.branchId, input.name]);
        const entry = await this.readEntry(client, id);
        await this.appendAudit(client, auth, 'CREATE', null, entry);
        return entry;
      });
    } catch (error) {
      // A concurrent insert of the same name (unique index race): the same answer as the check above.
      if (isUniqueViolation(error)) throw await this.duplicate(input.name, auth, null);
      throw error;
    }
  }

  async update(id: string, patch: NamedListPatch, auth: AuthContext): Promise<Entry | null> {
    try {
      return await withTransaction(this.pool, async (client) => {
        const existing = await client.query<EntryRow>(
          `SELECT ${this.columns} FROM ${this.tables.table} c WHERE c.id = $1 AND c.branch_id = $2 FOR UPDATE OF c`, [id, auth.branchId],
        );
        const row = existing.rows[0];
        if (!row) return null;
        const before = this.toEntry(row);
        const name = patch.name ?? before.name;
        const active = patch.active ?? before.active;
        // The same values: nothing is written (no audit row, no new updated_at).
        if (name === before.name && active === before.active) return before;
        if (name.toLowerCase() !== before.name.toLowerCase()) {
          const taken = await client.query<{ id: string }>(
            `SELECT id FROM ${this.tables.table} WHERE branch_id = $1 AND lower(name) = lower($2) AND id <> $3`, [auth.branchId, name, id],
          );
          if (taken.rows[0]) throw this.tables.errors.duplicate(taken.rows[0].id);
        }
        await client.query(
          `UPDATE ${this.tables.table} SET name = $3, active = $4, updated_at = clock_timestamp() WHERE id = $1 AND branch_id = $2`,
          [id, auth.branchId, name, active],
        );
        const after = await this.readEntry(client, id);
        await this.appendAudit(client, auth, 'UPDATE', before, after);
        return after;
      });
    } catch (error) {
      if (isUniqueViolation(error) && patch.name !== undefined) throw await this.duplicate(patch.name, auth, id);
      throw error;
    }
  }

  async list(query: NamedListQuery, auth: AuthContext): Promise<Entry[]> {
    const result = await readerFor(this.pool).query<EntryRow>(
      `SELECT ${this.columns} FROM ${this.tables.table} c
       WHERE c.branch_id = $1 AND ($2::boolean IS NULL OR c.active = $2)
         AND ($3::text IS NULL OR c.name ILIKE $3 ESCAPE '\\')
       ORDER BY lower(c.name), c.id`,
      [auth.branchId, query.active ?? null, query.search === undefined ? null : likePattern(query.search)],
    );
    return result.rows.map(row => this.toEntry(row));
  }
}
