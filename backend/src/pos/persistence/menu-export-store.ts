import type { Pool } from 'pg';
import { readerFor } from '../../inventory/persistence/transaction.js';
import type { MenuExportPart, MenuExportRows } from '../domain/menu-export.js';

/** The items part's columns (E-6) and their tables; `sizeJoin` = LEFT JOIN for the export (an item without a size is a row). */
const ITEM_COLUMNS = `i.code, i.kind, i.name, i.name_ur, c.name AS category, d.name AS department, i.active AS item_active, i.available,
      s.name AS size, s.name_ur AS size_name_ur, v.name AS variant, s.price::text AS price, s.sort_order AS size_sort_order, s.active AS size_active`;
const itemsFrom = (sizeJoin: 'LEFT JOIN' | 'JOIN') => `FROM menu_item i
    JOIN menu_category c ON c.id = i.category_id
    LEFT JOIN pos_department d ON d.id = i.department_id
    ${sizeJoin} menu_item_size s ON s.menu_item_id = i.id
    LEFT JOIN menu_variant v ON v.id = s.variant_id`;
/** The addons part's columns (E-6) and their tables; LEFT JOIN for the export (a group without add-ons is a row). */
const ADDON_COLUMNS = `g.name AS "group", g.name_ur AS group_name_ur, g.min_select, g.max_select, g.active AS group_active,
      a.name AS addon, a.name_ur AS addon_name_ur, a.price::text AS price, a.active AS addon_active`;
const addonsFrom = (addonJoin: 'LEFT JOIN' | 'JOIN') => `FROM menu_addon_group g
    ${addonJoin} menu_addon a ON a.addon_group_id = g.id`;

/**
 * Mahir parity 3.7 (mahir-3.7-menu-export-import-contract.md E-5 – E-7): one statement per part, the caller's branch
 * only, in the menu's own order; `$2` = the row limit (the service asks for one more than it allows).
 */
const PART_SQL: Readonly<Record<MenuExportPart, string>> = {
  categories: `SELECT c.name, c.name_ur, c.sort_order, c.color, c.active
    FROM menu_category c WHERE c.branch_id = $1
    ORDER BY c.sort_order, lower(c.name), c.id LIMIT $2`,
  items: `SELECT ${ITEM_COLUMNS}
    ${itemsFrom('LEFT JOIN')}
    WHERE i.branch_id = $1
    ORDER BY c.sort_order, lower(c.name), c.id, i.sort_order, lower(i.name), i.id, s.sort_order, lower(s.name), s.id LIMIT $2`,
  addons: `SELECT ${ADDON_COLUMNS}
    ${addonsFrom('LEFT JOIN')}
    WHERE g.branch_id = $1
    ORDER BY g.sort_order, lower(g.name), g.id, a.sort_order, lower(a.name), a.id LIMIT $2`,
  deals: `SELECT d.code AS deal_code, d.name AS deal, p.label AS part, p.label_ur AS part_name_ur, p.kind AS part_kind, p.quantity,
      p.active AS part_active, oi.code AS option_item_code, oi.name AS option_item, os.name AS option_size, o.extra_price::text AS extra_price,
      o.active AS option_active
    FROM menu_deal_part p
    JOIN menu_item d ON d.id = p.deal_item_id
    JOIN menu_deal_part_option o ON o.deal_part_id = p.id
    JOIN menu_item_size os ON os.id = o.menu_item_size_id
    JOIN menu_item oi ON oi.id = os.menu_item_id
    WHERE p.branch_id = $1
    ORDER BY lower(d.name), d.id, p.sort_order, p.id, o.sort_order, o.id LIMIT $2`,
};

export async function readMenuExport(pool: Pool, branchId: string, part: MenuExportPart, limit: number): Promise<MenuExportRows> {
  const result = await readerFor(pool).query(PART_SQL[part], [branchId, limit]);
  return { part, rows: result.rows } as MenuExportRows;
}

/**
 * Mahir 3.7 import (contract I-1): what a menu import reads (types in pos/domain/menu-import.ts), the export's columns
 * plus ids, `$1` = branch. Ordered by id so the import checksum does not depend on the menu's order. POS-owned SQL;
 * the data-import repository runs it in its snapshot (inside the import transaction at commit).
 */
export const MENU_IMPORT_SNAPSHOT_SQL = {
  menuSizes: `SELECT i.id AS item_id, s.id AS size_id, s.variant_id, ${ITEM_COLUMNS}
    ${itemsFrom('JOIN')}
    WHERE i.branch_id = $1 ORDER BY s.id`,
  menuAddons: `SELECT g.id AS group_id, a.id AS addon_id, ${ADDON_COLUMNS}
    ${addonsFrom('JOIN')}
    WHERE g.branch_id = $1 ORDER BY a.id`,
  menuVariants: 'SELECT id, name, active FROM menu_variant WHERE branch_id = $1 ORDER BY id',
} as const;
