import type { PoolClient } from 'pg';

type Db = Pick<PoolClient, 'query'>;
export type NameRow = Readonly<Record<string, string | null>>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Mahir 11.1 (contract 11): the names of records by id for a module's activity read contract. One statement per entity
 * type asked for; `$1` = the branch, `$2` = the ids, columns `id`, `name` and what else the entity needs, all text.
 * An entity the module does not own is left to the other modules; a record that is not found has no row.
 */
export async function readNameRows(
  db: Db, prefix: string, statements: Readonly<Record<string, string>>, branchId: string, idsByEntity: Readonly<Record<string, readonly string[]>>,
): Promise<Record<string, Map<string, NameRow>>> {
  const answer: Record<string, Map<string, NameRow>> = {};
  for (const [entity, sql] of Object.entries(statements)) {
    const ids = (idsByEntity[entity] ?? []).filter(id => UUID.test(id));
    if (ids.length === 0) continue;
    const { rows } = await db.query<Record<string, string | null> & { id: string }>({ name: `${prefix}-${entity}`, text: sql, values: [branchId, ids] });
    answer[entity] = new Map(rows.map(row => [row.id, row]));
  }
  return answer;
}

/** What the search of the activity list was turned into: a document number with its prefix, or a part of a name. */
export type SearchTerm = { number: { prefix: string | null; digits: string } } | { pattern: string };
/** The newest records of a search at most (contract 7); every module gives up to this many. */
export const SEARCH_MAX_IDS = 50;
