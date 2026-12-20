import type { Pool } from 'pg';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import { appliedTimingJson } from './menu-timing.js';

/** Mahir 3.6b (S-1): `group_prices` on a size only when it has one (an active group's non-empty price). */
const GROUP_PRICES = (value: string) => `CASE WHEN ${value} IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('group_prices', ${value}) END`;

/**
 * The selling menu in ONE statement (docs/engineering/pos-1-contract.md
 * 5.3.2, the reference statement unchanged): `$1` = branch id. Returns the
 * menu version of the same snapshot (NULL before the first menu change) and
 * the menu object (departments, categories with their offered items and
 * deals, add-on groups with their min / max rule, Mahir 3.3 D-3; every item and deal with the selling timing that
 * applies to it, Mahir 3.4 D-5). Offered only: the rules of 5.3.1. Mahir 3.6b (S-1): only while the branch has an
 * active price group, `price_groups` (the active groups) and on each size that has one `group_prices` (order type ->
 * price); Mahir 3.6c: each add-on likewise; without one the answer is as before.
 */
export const SELLING_MENU_SQL = `
WITH
dept AS (SELECT id, name, sort_order FROM pos_department WHERE branch_id = $1 AND active),
cat AS (SELECT id, name, name_ur, color, sort_order, sell_days, sell_from, sell_to FROM menu_category WHERE branch_id = $1 AND active),
grp AS (
  SELECT g.id, g.name, g.name_ur, g.sort_order, g.min_select, g.max_select,
         jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'name_ur', a.name_ur, 'price', a.price::text)
                   || ${GROUP_PRICES('pos_group_addon_prices(a.id)')}
                   ORDER BY a.sort_order, lower(a.name), a.id) AS addons
  FROM menu_addon_group g JOIN menu_addon a ON a.addon_group_id = g.id AND a.active
  WHERE g.branch_id = $1 AND g.active
  GROUP BY g.id),
sel_size AS (
  SELECT s.id, s.menu_item_id, s.name, s.name_ur, s.price, s.sort_order, pos_group_prices(s.id) AS group_prices
  FROM menu_item_size s
  JOIN menu_item i ON i.id = s.menu_item_id AND i.kind = 'ITEM' AND i.active AND i.available
  JOIN dept d ON d.id = i.department_id
  WHERE s.branch_id = $1 AND s.active),
item_groups AS (
  SELECT l.menu_item_id, jsonb_agg(l.addon_group_id ORDER BY l.sort_order, grp.sort_order, lower(grp.name), l.addon_group_id) AS ids
  FROM menu_item_addon_group l JOIN grp ON grp.id = l.addon_group_id
  WHERE l.branch_id = $1 AND l.active
  GROUP BY l.menu_item_id),
opt AS (
  SELECT o.deal_part_id, count(*) AS n,
         jsonb_agg(jsonb_build_object('size_id', ss.id, 'item_id', i.id, 'item_name', i.name, 'item_name_ur', i.name_ur,
                     'size_name', ss.name, 'size_name_ur', ss.name_ur, 'extra_price', o.extra_price::text, 'department_id', i.department_id,
                     'addon_group_ids', COALESCE(ig.ids, '[]'::jsonb)) ORDER BY o.sort_order, o.id) AS options
  FROM menu_deal_part_option o
  JOIN sel_size ss ON ss.id = o.menu_item_size_id
  JOIN menu_item i ON i.id = ss.menu_item_id
  LEFT JOIN item_groups ig ON ig.menu_item_id = i.id
  WHERE o.branch_id = $1 AND o.active
  GROUP BY o.deal_part_id),
deal AS (
  SELECT p.deal_item_id,
         jsonb_agg(jsonb_build_object('id', p.id, 'label', p.label, 'label_ur', p.label_ur, 'quantity', p.quantity,
                     'kind', p.kind, 'options', opt.options) ORDER BY p.sort_order, p.id) AS parts
  FROM menu_deal_part p LEFT JOIN opt ON opt.deal_part_id = p.id
  WHERE p.branch_id = $1 AND p.active
  GROUP BY p.deal_item_id
  HAVING bool_and(COALESCE(opt.n, 0) >= 1)),
item_sizes AS (
  SELECT menu_item_id, jsonb_agg(jsonb_build_object('id', id, 'name', name, 'name_ur', name_ur, 'price', price::text) || ${GROUP_PRICES('group_prices')}
                                 ORDER BY sort_order, lower(name), id) AS sizes
  FROM sel_size GROUP BY menu_item_id),
items AS (
  SELECT i.category_id,
         jsonb_agg(jsonb_build_object('id', i.id, 'code', i.code, 'name', i.name, 'name_ur', i.name_ur, 'kind', i.kind,
           'department_id', i.department_id, 'timing', ${appliedTimingJson('i', 'cat')},
           'sizes', CASE WHEN i.kind = 'ITEM' THEN isz.sizes
                         ELSE jsonb_build_array(jsonb_build_object('id', ds.id, 'name', ds.name, 'name_ur', ds.name_ur, 'price', ds.price::text)
                                                || ${GROUP_PRICES('pos_group_prices(ds.id)')}) END,
           'addon_group_ids', COALESCE(ig.ids, '[]'::jsonb),
           'deal_parts', d.parts) ORDER BY i.sort_order, lower(i.name), i.id) AS items
  FROM menu_item i
  JOIN cat ON cat.id = i.category_id
  LEFT JOIN item_sizes isz ON i.kind = 'ITEM' AND isz.menu_item_id = i.id
  LEFT JOIN menu_item_size ds ON i.kind = 'DEAL' AND ds.menu_item_id = i.id
  LEFT JOIN deal d ON i.kind = 'DEAL' AND d.deal_item_id = i.id
  LEFT JOIN item_groups ig ON i.kind = 'ITEM' AND ig.menu_item_id = i.id
  WHERE i.branch_id = $1 AND i.active AND i.available
    AND ((i.kind = 'ITEM' AND isz.sizes IS NOT NULL) OR (i.kind = 'DEAL' AND d.parts IS NOT NULL))
  GROUP BY i.category_id)
SELECT (SELECT version FROM pos_menu_version WHERE branch_id = $1)::text AS menu_version,
  jsonb_build_object(
    'departments', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY sort_order, lower(name), id) FROM dept), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', cat.id, 'name', cat.name, 'name_ur', cat.name_ur, 'color', cat.color, 'items', items.items)
                                             ORDER BY cat.sort_order, lower(cat.name), cat.id)
                            FROM cat JOIN items ON items.category_id = cat.id), '[]'::jsonb),
    'addon_groups', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'name_ur', name_ur,
                                                                  'min_select', min_select, 'max_select', max_select, 'addons', addons)
                                               ORDER BY sort_order, lower(name), id) FROM grp), '[]'::jsonb)
  ) || COALESCE((SELECT jsonb_build_object('price_groups', jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'name_ur', g.name_ur,
                                                                                       'order_types', to_jsonb(g.order_types))
                                                                    ORDER BY g.sort_order, lower(g.name), g.id))
                 FROM menu_price_group g WHERE g.branch_id = $1 AND g.active HAVING count(*) > 0), '{}'::jsonb) AS menu;
`;

/**
 * Runs the statement in a READ ONLY transaction (one snapshot) and returns the
 * version and the JSON body text, `menu_version` first (the menu object comes
 * from the database as text: no parse and stringify of a large document).
 */
export async function readSellingMenu(pool: Pool, branchId: string): Promise<{ version: string; body: string }> {
  const row = await inTransaction(pool, 'BEGIN READ ONLY', async client => (await client.query<{ menu_version: string | null; menu: string }>({
    name: 'pos-selling-menu-v1',
    // Wrapped as a subquery (its closing ';' dropped) so the menu column comes back as text.
    text: `SELECT m.menu_version, m.menu::text AS menu FROM (${SELLING_MENU_SQL.trim().replace(/;$/, '')}) m`,
    values: [branchId],
  })).rows[0], 'Read and rollback failed', true);
  if (!row) throw new Error('The selling menu statement returned no row');
  const version = row.menu_version ?? '0';
  // The menu text is a JSON object: '{' + its members. Put "menu_version" in front.
  return { version, body: `{"menu_version":${JSON.stringify(version)},${row.menu.slice(1)}` };
}
