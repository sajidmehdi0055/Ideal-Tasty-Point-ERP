import type { MenuAddonRow, MenuDealRow, MenuGroupRule, MenuPartRow, MenuSizeRow, MenuSnapshot } from '../domain/cart.js';
import type { OrderType } from '../domain/order-types.js';
import type { LocalClock, SellTiming } from '../domain/timing.js';
import { appliedTimingJson, KARACHI_CLOCK_JSON, toTiming } from './menu-timing.js';
import type { Db } from './order-sql.js';

/**
 * Every menu row a cart refers to, in ONE statement and one snapshot
 * (docs/engineering/pos-2-contract.md 2.4 step 2; no lock: the insert
 * triggers check prices and availability again): the named sizes and every
 * active option size of the named deals' active parts (with item and
 * department), the deals with their one size, their active parts with active
 * options (and each option's extra amount, Mahir 3.2), the named add-ons with their group and the items that offer
 * them now, the min / max rules of the groups those sizes' items offer now (Mahir 3.3 D-3: active link, active group
 * with an active add-on, as the selling menu shows them; a group without a rule is left out), the selling timing that
 * applies to each named item and deal (Mahir 3.4 D-2: own, else its category's; only those with one), the Asia/Karachi
 * clock (D-3), and the branch's menu version of the same snapshot. Mahir 3.6b (S-2): each size (and each deal's size) with
 * its price for the cart's order type `$5` from its active price group (`pos_group_price`, null = none); Mahir 3.6c: each
 * add-on likewise (`pos_group_addon_price`).
 */
const CART_MENU_SQL = `
WITH parts AS (
  SELECT p.id, p.deal_item_id, p.label, p.quantity, p.kind, p.sort_order,
         COALESCE((SELECT array_agg(o.menu_item_size_id ORDER BY o.sort_order, o.id) FROM menu_deal_part_option o
                   WHERE o.deal_part_id = p.id AND o.active), '{}'::uuid[]) AS option_size_ids,
         COALESCE((SELECT array_agg(o.extra_price::text ORDER BY o.sort_order, o.id) FROM menu_deal_part_option o
                   WHERE o.deal_part_id = p.id AND o.active), '{}'::text[]) AS option_extra_prices
  FROM menu_deal_part p WHERE p.branch_id = $1 AND p.active AND p.deal_item_id = ANY($3::uuid[])),
size_ids AS (SELECT unnest($2::uuid[]) AS id UNION SELECT unnest(option_size_ids) FROM parts)
SELECT
  (SELECT version::text FROM pos_menu_version WHERE branch_id = $1) AS menu_version,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('size_id', s.id, 'item_id', i.id, 'kind', i.kind, 'item_name', i.name, 'item_name_ur', i.name_ur,
      'size_name', s.name, 'size_name_ur', s.name_ur, 'price', s.price::text, 'size_active', s.active, 'item_active', i.active,
      'item_available', i.available, 'department_id', i.department_id, 'department_active', d.active,
      'group_price', pos_group_price(s.id, $5)::text))
    FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id LEFT JOIN pos_department d ON d.id = i.department_id
    WHERE s.branch_id = $1 AND s.id IN (SELECT id FROM size_ids)), '[]'::jsonb) AS sizes,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('item_id', i.id, 'kind', i.kind, 'name', i.name, 'name_ur', i.name_ur, 'active', i.active,
      'available', i.available,
      'size', (SELECT jsonb_build_object('id', s.id, 'name', s.name, 'name_ur', s.name_ur, 'price', s.price::text, 'active', s.active,
                                         'group_price', pos_group_price(s.id, $5)::text)
               FROM menu_item_size s WHERE s.menu_item_id = i.id ORDER BY s.active DESC, s.sort_order, s.id LIMIT 1)))
    FROM menu_item i WHERE i.branch_id = $1 AND i.id = ANY($3::uuid[])), '[]'::jsonb) AS deals,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'deal_item_id', p.deal_item_id, 'label', p.label, 'quantity', p.quantity,
      'kind', p.kind, 'option_size_ids', to_jsonb(p.option_size_ids), 'option_extra_prices', to_jsonb(p.option_extra_prices))
      ORDER BY p.sort_order, p.id) FROM parts p), '[]'::jsonb) AS parts,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'name_ur', a.name_ur, 'price', a.price::text,
      'addon_group_id', a.addon_group_id, 'group_price', pos_group_addon_price(a.id, $5)::text,
      'offered_by', COALESCE((SELECT jsonb_agg(l.menu_item_id) FROM menu_item_addon_group l
                              JOIN menu_addon_group g ON g.id = l.addon_group_id AND g.active
                              WHERE l.addon_group_id = a.addon_group_id AND l.active AND a.active), '[]'::jsonb)))
    FROM menu_addon a WHERE a.branch_id = $1 AND a.id = ANY($4::uuid[])), '[]'::jsonb) AS addons,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('item_id', l.menu_item_id, 'addon_group_id', g.id, 'min_select', g.min_select,
      'max_select', g.max_select) ORDER BY l.menu_item_id, l.sort_order, g.id)
    FROM menu_item_addon_group l JOIN menu_addon_group g ON g.id = l.addon_group_id AND g.active
    WHERE l.branch_id = $1 AND l.active AND (g.min_select > 0 OR g.max_select IS NOT NULL)
      AND EXISTS (SELECT 1 FROM menu_addon a WHERE a.addon_group_id = g.id AND a.active)
      AND l.menu_item_id IN (SELECT s.menu_item_id FROM menu_item_size s WHERE s.id IN (SELECT id FROM size_ids))), '[]'::jsonb) AS group_rules,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('item_id', i.id, 'timing', ${appliedTimingJson('i', 'c')}))
    FROM menu_item i JOIN menu_category c ON c.id = i.category_id
    WHERE i.branch_id = $1 AND (i.sell_days IS NOT NULL OR c.sell_days IS NOT NULL)
      AND (i.id = ANY($3::uuid[]) OR i.id IN (SELECT s.menu_item_id FROM menu_item_size s WHERE s.id = ANY($2::uuid[])))), '[]'::jsonb) AS timings,
  ${KARACHI_CLOCK_JSON} AS clock`;

export async function readCartMenu(
  db: Db, branchId: string, refs: { sizeIds: string[]; dealIds: string[]; addonIds: string[] }, orderType: OrderType,
): Promise<MenuSnapshot> {
  const row = (await db.query<{
    menu_version: string | null; sizes: MenuSizeRow[]; deals: MenuDealRow[]; parts: MenuPartRow[]; addons: MenuAddonRow[];
    group_rules: (MenuGroupRule & { item_id: string })[]; timings: { item_id: string; timing: SellTiming }[]; clock: LocalClock;
  }>({
    name: 'mahir36c-cart-menu', text: CART_MENU_SQL, values: [branchId, refs.sizeIds, refs.dealIds, refs.addonIds, orderType],
  })).rows[0]!;
  const parts = new Map<string, MenuPartRow[]>();
  for (const part of row.parts) parts.set(part.deal_item_id, [...(parts.get(part.deal_item_id) ?? []), part]);
  const groupRules = new Map<string, MenuGroupRule[]>();
  for (const { item_id: itemId, ...rule } of row.group_rules) groupRules.set(itemId, [...(groupRules.get(itemId) ?? []), rule]);
  return {
    version: row.menu_version ?? '0',
    sizes: new Map(row.sizes.map(size => [size.size_id, size])),
    deals: new Map(row.deals.map(deal => [deal.item_id, deal])),
    parts,
    addons: new Map(row.addons.map(addon => [addon.id, addon])),
    groupRules,
    timings: new Map(row.timings.map(entry => [entry.item_id, toTiming(entry.timing)!])),
    clock: row.clock,
  };
}
