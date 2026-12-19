import type { Pool } from 'pg';
import { readerFor } from '../../inventory/persistence/transaction.js';
import type { MenuExportPart, MenuExportRows } from '../domain/menu-export.js';

/**
 * Mahir parity 3.7 (mahir-3.7-menu-export-import-contract.md E-5 – E-7): one statement per part, the caller's branch
 * only, in the menu's own order; `$2` = the row limit (the service asks for one more than it allows).
 */
const PART_SQL: Readonly<Record<MenuExportPart, string>> = {
  categories: `SELECT c.name, c.name_ur, c.sort_order, c.color, c.active
    FROM menu_category c WHERE c.branch_id = $1
    ORDER BY c.sort_order, lower(c.name), c.id LIMIT $2`,
  items: `SELECT i.code, i.kind, i.name, i.name_ur, c.name AS category, d.name AS department, i.active AS item_active, i.available,
      s.name AS size, s.name_ur AS size_name_ur, v.name AS variant, s.price::text AS price, s.sort_order AS size_sort_order, s.active AS size_active
    FROM menu_item i
    JOIN menu_category c ON c.id = i.category_id
    LEFT JOIN pos_department d ON d.id = i.department_id
    LEFT JOIN menu_item_size s ON s.menu_item_id = i.id
    LEFT JOIN menu_variant v ON v.id = s.variant_id
    WHERE i.branch_id = $1
    ORDER BY c.sort_order, lower(c.name), c.id, i.sort_order, lower(i.name), i.id, s.sort_order, lower(s.name), s.id LIMIT $2`,
  addons: `SELECT g.name AS "group", g.name_ur AS group_name_ur, g.min_select, g.max_select, g.active AS group_active,
      a.name AS addon, a.name_ur AS addon_name_ur, a.price::text AS price, a.active AS addon_active
    FROM menu_addon_group g
    LEFT JOIN menu_addon a ON a.addon_group_id = g.id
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
