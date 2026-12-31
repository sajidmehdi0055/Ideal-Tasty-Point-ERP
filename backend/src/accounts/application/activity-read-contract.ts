import type { PoolClient } from 'pg';
import { readNameRows, SEARCH_MAX_IDS, type SearchTerm } from '../../platform/db/name-rows.js';

/** Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 11): what the Activity composer reads of Accounts. Read only, the branch's own entries. */
type Db = Pick<PoolClient, 'query'>;
/** "JV-000012", as domain/ledger.ts formatEntryNumber writes it. */
const NAMES: Readonly<Record<string, string>> = {
  acc_account: "SELECT c.id, c.code || ' ' || c.name AS name FROM acc_account c WHERE c.branch_id = $1 AND c.id = ANY($2::uuid[])",
  acc_entry: `SELECT e.id, e.series || '-' || lpad(e.entry_number::text, greatest(6, length(e.entry_number::text)), '0') AS name, e.narration,
                (SELECT sum(l.debit)::text FROM acc_entry_line l WHERE l.entry_id = e.id) AS amount
              FROM acc_entry e WHERE e.branch_id = $1 AND e.id = ANY($2::uuid[])`,
};

export const namesOf = (client: Db, branchId: string, idsByEntity: Readonly<Record<string, readonly string[]>>) =>
  readNameRows(client, 'mahir111-accounts', NAMES, branchId, idsByEntity);

/** An entry number exactly ("JV-12", "12"); nothing is found by a name here. */
export async function idsFor(client: Db, branchId: string, term: SearchTerm, hidden: readonly string[]): Promise<{ id: string; at: string }[]> {
  if (!('number' in term) || hidden.includes('acc_entry')) return [];
  return (await client.query<{ id: string; at: string }>({
    name: 'mahir111-accounts-number',
    text: `SELECT e.id, to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS at FROM acc_entry e
           WHERE e.branch_id = $1 AND e.series = COALESCE($2::text, e.series) AND e.entry_number = $3::bigint ORDER BY e.created_at DESC LIMIT ${SEARCH_MAX_IDS}`,
    values: [branchId, term.number.prefix, term.number.digits],
  })).rows;
}
