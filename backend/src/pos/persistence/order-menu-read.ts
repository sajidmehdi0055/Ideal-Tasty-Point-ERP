import type { MenuAddonRow, MenuDealRow, MenuPartRow, MenuSizeRow, MenuSnapshot } from '../domain/cart.js';
import type { Db } from './order-sql.js';

/**
 * Every menu row a cart refers to, in ONE statement and one snapshot
 * (docs/engineering/pos-2-contract.md 2.4 step 2; no lock: the insert
 * triggers check prices and availability again): the named sizes and every
 * active option size of the named deals' active parts (with item and
 * department), the deals with their one size, their active parts with active
 * options (and each option's extra amount, Mahir 3.2), the named add-ons with the items that offer them now, and the
 * branch's menu version of the same snapshot.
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
      'item_available', i.available, 'department_id', i.department_id, 'department_active', d.active))
    FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id LEFT JOIN pos_department d ON d.id = i.department_id
    WHERE s.branch_id = $1 AND s.id IN (SELECT id FROM size_ids)), '[]'::jsonb) AS sizes,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('item_id', i.id, 'kind', i.kind, 'name', i.name, 'name_ur', i.name_ur, 'active', i.active,
      'available', i.available,
      'size', (SELECT jsonb_build_object('id', s.id, 'name', s.name, 'name_ur', s.name_ur, 'price', s.price::text, 'active', s.active)
               FROM menu_item_size s WHERE s.menu_item_id = i.id ORDER BY s.active DESC, s.sort_order, s.id LIMIT 1)))
    FROM menu_item i WHERE i.branch_id = $1 AND i.id = ANY($3::uuid[])), '[]'::jsonb) AS deals,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'deal_item_id', p.deal_item_id, 'label', p.label, 'quantity', p.quantity,
      'kind', p.kind, 'option_size_ids', to_jsonb(p.option_size_ids), 'option_extra_prices', to_jsonb(p.option_extra_prices))
      ORDER BY p.sort_order, p.id) FROM parts p), '[]'::jsonb) AS parts,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'name_ur', a.name_ur, 'price', a.price::text,
      'offered_by', COALESCE((SELECT jsonb_agg(l.menu_item_id) FROM menu_item_addon_group l
                              JOIN menu_addon_group g ON g.id = l.addon_group_id AND g.active
                              WHERE l.addon_group_id = a.addon_group_id AND l.active AND a.active), '[]'::jsonb)))
    FROM menu_addon a WHERE a.branch_id = $1 AND a.id = ANY($4::uuid[])), '[]'::jsonb) AS addons`;

export async function readCartMenu(db: Db, branchId: string, refs: { sizeIds: string[]; dealIds: string[]; addonIds: string[] }): Promise<MenuSnapshot> {
  const row = (await db.query<{ menu_version: string | null; sizes: MenuSizeRow[]; deals: MenuDealRow[]; parts: MenuPartRow[]; addons: MenuAddonRow[] }>({
    name: 'pos2-cart-menu', text: CART_MENU_SQL, values: [branchId, refs.sizeIds, refs.dealIds, refs.addonIds],
  })).rows[0]!;
  const parts = new Map<string, MenuPartRow[]>();
  for (const part of row.parts) parts.set(part.deal_item_id, [...(parts.get(part.deal_item_id) ?? []), part]);
  return {
    version: row.menu_version ?? '0',
    sizes: new Map(row.sizes.map(size => [size.size_id, size])),
    deals: new Map(row.deals.map(deal => [deal.item_id, deal])),
    parts,
    addons: new Map(row.addons.map(addon => [addon.id, addon])),
  };
}
