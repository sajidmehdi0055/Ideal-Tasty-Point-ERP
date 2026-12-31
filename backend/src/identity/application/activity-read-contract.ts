import type { PoolClient } from 'pg';
import { readNameRows, SEARCH_MAX_IDS, type SearchTerm } from '../../platform/db/name-rows.js';
import { PERMISSION_CATALOG } from '../domain/permissions.js';

/**
 * Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 11): what the Activity composer reads of Identity: the
 * display names of the branch's people (never a username) and the catalog's words for a permission code. Read only.
 */
type Db = Pick<PoolClient, 'query'>;
const NAMES: Readonly<Record<string, string>> = {
  person: 'SELECT u.id, u.display_name AS name FROM app_user u WHERE u.branch_id = $1 AND u.id = ANY($2::uuid[])',
};
const PERMISSIONS = new Map(PERMISSION_CATALOG.map(definition => [definition.code, { name: definition.label }]));

export const namesOf = async (client: Db, branchId: string, idsByEntity: Readonly<Record<string, readonly string[]>>) =>
  ({ ...await readNameRows(client, 'mahir111-identity', NAMES, branchId, idsByEntity), ...(idsByEntity.permission ? { permission: PERMISSIONS } : {}) });

/** A part of a person's name; people have no document number. */
export async function idsFor(client: Db, branchId: string, term: SearchTerm): Promise<{ id: string; at: string }[]> {
  if ('number' in term) return [];
  return (await client.query<{ id: string; at: string }>({
    name: 'mahir111-identity-names',
    text: `SELECT u.id, to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS at FROM app_user u
           WHERE u.branch_id = $1 AND u.display_name ILIKE $2 ORDER BY u.created_at DESC, u.id LIMIT ${SEARCH_MAX_IDS}`,
    values: [branchId, term.pattern],
  })).rows;
}

/** "Kis ne": the people of the branch, active ones first. */
export async function peopleOf(client: Db, branchId: string): Promise<{ id: string; name: string; active: boolean }[]> {
  return (await client.query<{ id: string; name: string; active: boolean }>({
    name: 'mahir111-identity-people',
    text: 'SELECT u.id, u.display_name AS name, u.active FROM app_user u WHERE u.branch_id = $1 ORDER BY u.active DESC, lower(u.display_name), u.id', values: [branchId],
  })).rows;
}
