import type { PoolClient } from 'pg';
import { readNameRows, SEARCH_MAX_IDS, type SearchTerm } from '../../platform/db/name-rows.js';

/**
 * Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 11): what the Activity composer reads of Inventory: the
 * names of records by id and the ids a search finds. Read only and limited to the branch (units, brands, pack sizes and
 * suppliers are the global master data they are everywhere). No cost and no supplier contact is read here.
 */
type Db = Pick<PoolClient, 'query'>;
const global = (table: string) => `SELECT t.id, t.name FROM ${table} t WHERE $1::text IS NOT NULL AND t.id = ANY($2::uuid[])`;
const simple = (table: string) => `SELECT t.id, t.name FROM ${table} t WHERE t.branch_id = $1 AND t.id = ANY($2::uuid[])`;
/** "SP-000012": as every document number of Inventory is written. */
const numbered = (prefix: string, column: string) => `'${prefix}-' || lpad(${column}::text, greatest(6, length(${column}::text)), '0')`;

const NAMES: Readonly<Record<string, string>> = {
  item: 'SELECT i.id, i.item_name AS name, u.name AS unit FROM item_master i LEFT JOIN uom_master u ON u.id = i.base_uom_id WHERE i.branch_id = $1 AND i.id = ANY($2::uuid[])',
  uom: global('uom_master'), brand: global('brand_master'), supplier: global('supplier_master'),
  pack: `SELECT p.id, u.name || ' ' || trim_scale(p.conversion_factor)::text AS name FROM pack_variant p JOIN item_master i ON i.id = p.item_id JOIN uom_master u ON u.id = p.pack_uom_id
         WHERE i.branch_id = $1 AND p.id = ANY($2::uuid[])`,
  location: simple('stock_location'), item_category: simple('item_category'), adjustment_reason: simple('stock_adjustment_reason'),
  purchase_order: 'SELECT o.id, o.po_number AS name FROM purchase_order o WHERE o.branch_id = $1 AND o.id = ANY($2::uuid[])',
  receipt: `SELECT b.goods_receipt_id AS id, ${numbered('GR', 'b.bill_number')} AS name FROM purchase_bill b WHERE b.branch_id = $1 AND b.goods_receipt_id = ANY($2::uuid[])`,
  purchase_bill: `SELECT b.id, ${numbered('GR', 'b.bill_number')} AS name FROM purchase_bill b WHERE b.branch_id = $1 AND b.id = ANY($2::uuid[])`,
  purchase_demand: `SELECT d.id, ${numbered('DM', 'd.demand_number')} AS name FROM purchase_demand d WHERE d.branch_id = $1 AND d.id = ANY($2::uuid[])`,
  wastage: `SELECT w.id, w.wastage_number AS name, w.item_id::text AS item_id, w.menu_item_size_id::text AS size_id FROM wastage_entry w WHERE w.branch_id = $1 AND w.id = ANY($2::uuid[])`,
  // What the recipe makes: a batch item, else the POS size or add-on (named by the POS contract).
  recipe: `SELECT r.id, i.item_name AS name, r.menu_item_size_id::text AS size_id, r.menu_addon_id::text AS addon_id FROM menu_recipe r LEFT JOIN item_master i ON i.id = r.wip_item_id
           WHERE r.branch_id = $1 AND r.id = ANY($2::uuid[])`,
  repeat_order: 'SELECT o.id, s.name FROM repeat_order o JOIN supplier_master s ON s.id = o.supplier_id WHERE o.branch_id = $1 AND o.id = ANY($2::uuid[])',
  supplier_payment: `SELECT p.id, ${numbered('SP', 'p.payment_number')} AS name FROM supplier_payment p WHERE p.branch_id = $1 AND p.id = ANY($2::uuid[])`,
  supplier_reversal: `SELECT v.id, ${numbered('SP', 'p.payment_number')} AS name FROM supplier_payment_reversal v JOIN supplier_payment p ON p.id = v.payment_id
                      WHERE v.branch_id = $1 AND v.id = ANY($2::uuid[])`,
  // A cheque by its part (10.4a), an older one by its payment or bill, with the number written on it: an old bill has none.
  supplier_cheque: `SELECT g.part_id AS id, CASE WHEN p.id IS NULL THEN ${numbered('GR', 'b.bill_number')} ELSE ${numbered('SP', 'p.payment_number')} END AS name,
                      CASE WHEN p.id IS NULL THEN 'purchase' ELSE 'supplier payment' END AS of, g.reference, g.amount::text AS amount
                    FROM supplier_payment_leg g LEFT JOIN supplier_payment p ON p.id = g.payment_id LEFT JOIN purchase_bill b ON b.id = g.purchase_bill_id
                    WHERE COALESCE(p.branch_id, b.branch_id) = $1 AND g.method = 'CHEQUE' AND g.part_id = ANY($2::uuid[])`,
};

export const namesOf = (client: Db, branchId: string, idsByEntity: Readonly<Record<string, readonly string[]>>) =>
  readNameRows(client, 'mahir111-inventory', NAMES, branchId, idsByEntity);

const FOUND = (sql: string, hidden: string) => `SELECT f.id, to_char(f.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS at FROM (${sql}) f(id, at, kind) WHERE NOT f.kind = ANY(${hidden}::text[]) ORDER BY f.at DESC, f.id LIMIT ${SEARCH_MAX_IDS}`;
/** A number kept as text ("PO-000215") or as a number; $2 = its prefix (or none), $3 = the digits. */
const asText = (prefix: string, table: string, column: string, branch = 't.branch_id = $1') =>
  `SELECT t.id, t.created_at AS at, '${table}' FROM ${table} t WHERE ${branch} AND COALESCE($2::text, '${prefix}') = '${prefix}' AND t.${column} = '${prefix}-' || lpad($3::text, greatest(6, length($3::text)), '0')`;
const asNumber = (prefix: string, table: string, column: string, id = 't.id') =>
  `SELECT ${id} AS id, t.created_at AS at, '${table}' FROM ${table} t WHERE t.branch_id = $1 AND COALESCE($2::text, '${prefix}') = '${prefix}' AND t.${column} = $3::bigint`;
const inLocation = (column: string) => `EXISTS (SELECT 1 FROM stock_location l WHERE l.id = t.${column} AND l.branch_id = $1)`;
const NUMBERS = [
  asText('PO', 'purchase_order', 'po_number'), asText('TRF', 'stock_transfer', 'transfer_number', inLocation('from_location_id')),
  asText('REQ', 'stock_requisition', 'requisition_number', inLocation('kitchen_location_id')), asText('CNT', 'stock_count', 'count_number', inLocation('location_id')),
  asText('PB', 'production_batch', 'batch_number'), asText('WST', 'wastage_entry', 'wastage_number'), asNumber('GR', 'purchase_bill', 'bill_number', 't.goods_receipt_id'),
  asNumber('DM', 'purchase_demand', 'demand_number'), asNumber('RT', 'purchase_return', 'return_number'), asNumber('ADJ', 'stock_adjustment', 'adjustment_number'),
  asNumber('SP', 'supplier_payment', 'payment_number'),
  `SELECT v.id, v.created_at, 'supplier_payment' FROM supplier_payment_reversal v JOIN supplier_payment t ON t.id = v.payment_id
   WHERE v.branch_id = $1 AND COALESCE($2::text, 'SP') = 'SP' AND t.payment_number = $3::bigint`,
].join('\nUNION ALL ');

/** A document number exactly ("PO-215", "215"), else a part of the name of a stock item or supplier. `hidden`: kinds (tables) the person may not see; they take no place. */
export async function idsFor(client: Db, branchId: string, term: SearchTerm, hidden: readonly string[]): Promise<{ id: string; at: string }[]> {
  if ('number' in term) {
    return (await client.query<{ id: string; at: string }>({
      name: 'mahir111-inventory-number', text: FOUND(NUMBERS, '$4'), values: [branchId, term.number.prefix, term.number.digits, hidden],
    })).rows;
  }
  return (await client.query<{ id: string; at: string }>({
    name: 'mahir111-inventory-names',
    text: FOUND(`SELECT i.id, i.created_at AS at, 'item_master' FROM item_master i WHERE i.branch_id = $1 AND i.item_name ILIKE $2
      UNION ALL SELECT s.id, s.created_at, 'supplier_master' FROM supplier_master s WHERE s.name ILIKE $2`, '$3'),
    values: [branchId, term.pattern, hidden],
  })).rows;
}
