import { z } from 'zod';
import { csvFile, num, text, type Cell } from '../../platform/text/csv.js';

/**
 * Mahir parity 3.7 (docs/engineering/mahir-3.7-menu-export-import-contract.md E-1 – E-8): the menu as CSV, one file
 * per part (the data-import format is one file per kind). The cells and the file shape are the shared CSV helpers
 * (BOM, CRLF, formula-safe text, plain numbers). Prices are in the file (menu.view, as GET /prices); who changed a
 * price is not (O-4).
 */
export const MENU_EXPORT_PARTS = ['categories', 'items', 'addons', 'deals'] as const;
export type MenuExportPart = typeof MENU_EXPORT_PARTS[number];

/** E-8: at most this many data rows (the data-import row limit, so a file can be read back). */
export const MENU_EXPORT_MAX_ROWS = 20_000;

export const menuExportQuerySchema = z.object({ part: z.enum(MENU_EXPORT_PARTS) }).strict();

/** E-6: the fixed columns of every part. */
export const MENU_EXPORT_COLUMNS: Readonly<Record<MenuExportPart, readonly string[]>> = {
  categories: ['name', 'name_ur', 'sort_order', 'color', 'active'],
  items: ['code', 'kind', 'name', 'name_ur', 'category', 'department', 'item_active', 'available', 'size', 'size_name_ur', 'variant', 'price',
    'size_sort_order', 'size_active'],
  addons: ['group', 'group_name_ur', 'min_select', 'max_select', 'group_active', 'addon', 'addon_name_ur', 'price', 'addon_active'],
  deals: ['deal_code', 'deal', 'part', 'part_name_ur', 'part_kind', 'quantity', 'part_active', 'option_item_code', 'option_item', 'option_size',
    'extra_price', 'option_active'],
};

export interface ExportCategoryRow { name: string; name_ur: string | null; sort_order: number; color: string | null; active: boolean }
export interface ExportItemRow {
  code: string | null; kind: 'ITEM' | 'DEAL'; name: string; name_ur: string | null; category: string; department: string | null;
  item_active: boolean; available: boolean; size: string | null; size_name_ur: string | null; variant: string | null; price: string | null;
  size_sort_order: number | null; size_active: boolean | null;
}
export interface ExportAddonRow {
  group: string; group_name_ur: string | null; min_select: number; max_select: number | null; group_active: boolean;
  addon: string | null; addon_name_ur: string | null; price: string | null; addon_active: boolean | null;
}
export interface ExportDealRow {
  deal_code: string | null; deal: string; part: string; part_name_ur: string | null; part_kind: 'FIXED' | 'CHOICE'; quantity: number;
  part_active: boolean; option_item_code: string | null; option_item: string; option_size: string; extra_price: string; option_active: boolean;
}

export type MenuExportRows =
  | { part: 'categories'; rows: ExportCategoryRow[] }
  | { part: 'items'; rows: ExportItemRow[] }
  | { part: 'addons'; rows: ExportAddonRow[] }
  | { part: 'deals'; rows: ExportDealRow[] };

export const flag = (value: boolean | null): Cell => text(value === null ? null : String(value));

/** One part as CSV text (BOM, header, CRLF). */
export function menuExportCsv(data: MenuExportRows): string {
  const columns = MENU_EXPORT_COLUMNS[data.part];
  switch (data.part) {
    case 'categories':
      return csvFile(columns, data.rows.map(r => [text(r.name), text(r.name_ur), num(r.sort_order), text(r.color), flag(r.active)]));
    case 'items':
      return csvFile(columns, data.rows.map(r => [text(r.code), text(r.kind), text(r.name), text(r.name_ur), text(r.category), text(r.department),
        flag(r.item_active), flag(r.available), text(r.size), text(r.size_name_ur), text(r.variant), num(r.price), num(r.size_sort_order), flag(r.size_active)]));
    case 'addons':
      return csvFile(columns, data.rows.map(r => [text(r.group), text(r.group_name_ur), num(r.min_select), num(r.max_select), flag(r.group_active),
        text(r.addon), text(r.addon_name_ur), num(r.price), flag(r.addon_active)]));
    case 'deals':
      return csvFile(columns, data.rows.map(r => [text(r.deal_code), text(r.deal), text(r.part), text(r.part_name_ur), text(r.part_kind), num(r.quantity),
        flag(r.part_active), text(r.option_item_code), text(r.option_item), text(r.option_size), num(r.extra_price), flag(r.option_active)]));
  }
}
