import { z } from 'zod';
import { AppError } from '../../errors.js';
import type { CartLine } from './order-schemas.js';
import { money } from './bill-math.js';
import { paisa } from './schemas.js';
import { isWithinTiming, type LocalClock, type SellTiming } from './timing.js';

/**
 * The server side of a cart (docs/engineering/pos-2-contract.md 3.2 – 3.5,
 * 6.5, 8.1, 8.2): every price comes from the menu read now; the request only
 * says what the screen showed. Pure: the menu rows are read by one statement
 * (order-menu-read.ts) and passed in.
 */

/** A size as the cart check sees it, with its item and department now. */
export interface MenuSizeRow {
  size_id: string; item_id: string; kind: 'ITEM' | 'DEAL';
  item_name: string; item_name_ur: string | null; size_name: string; size_name_ur: string | null; price: string;
  size_active: boolean; item_active: boolean; item_available: boolean;
  department_id: string | null; department_active: boolean | null;
  /** Mahir 3.6b (S-2): the size's price for the cart's order type from its active price group; null / absent = none. */
  group_price?: string | null;
}
/** A deal (by item id) with its one size. */
export interface MenuDealRow {
  item_id: string; kind: 'ITEM' | 'DEAL'; name: string; name_ur: string | null; active: boolean; available: boolean;
  size: { id: string; name: string; name_ur: string | null; price: string; active: boolean; group_price?: string | null } | null;
}
/**
 * An active part of a deal with its active options (size ids) and, at the same index, each option's extra amount per
 * unit (Mahir 3.2, D-3 / D-4; "0.00" for none).
 */
export interface MenuPartRow {
  id: string; deal_item_id: string; label: string; quantity: number; kind: 'FIXED' | 'CHOICE'; option_size_ids: string[]; option_extra_prices: string[];
}
/** An add-on, its group, and the items that offer it now (active add-on, active group, active link). */
export interface MenuAddonRow {
  id: string; name: string; name_ur: string | null; price: string; addon_group_id: string; offered_by: string[];
  /** Mahir 3.6c (PKQ-135): the add-on's price for the cart's order type from its active price group; null / absent = none. */
  group_price?: string | null;
}
/** Mahir 3.3 (D-1, D-3): the min / max rule of a group an item offers now (only groups with a rule). */
export interface MenuGroupRule { addon_group_id: string; min_select: number; max_select: number | null }

export interface MenuSnapshot {
  version: string;
  sizes: Map<string, MenuSizeRow>;
  deals: Map<string, MenuDealRow>;
  parts: Map<string, MenuPartRow[]>;
  addons: Map<string, MenuAddonRow>;
  /** By item id: the rules of the groups the item offers now (Mahir 3.3). */
  groupRules: Map<string, MenuGroupRule[]>;
  /** By item / deal id: the selling timing that applies (its own, else its category's); none = always (Mahir 3.4 D-2). */
  timings: Map<string, SellTiming>;
  /** The Asia/Karachi wall clock of the same statement (Mahir 3.4 D-3). */
  clock: LocalClock;
}
/** Mahir 3.4 (D-6): may the caller sell a line outside its timing (`sell_outside_time`)? (menu.availability) */
export interface CartAccess { maySellOutsideTime: boolean }

/**
 * Mahir 3.6b (docs/engineering/mahir-3.6b-price-groups-contract.md S-2): THE price an item or deal size — and, since
 * 3.6c (PKQ-135), an add-on — is sold at: its active price group's price for the cart's order type (read with the
 * menu, `pos_group_price` / `pos_group_addon_price`), else its own price. An empty group price is no price (the
 * normal one applies). Deal choice extras are not priced by groups (G-6). The database guards of order lines and of
 * their add-ons check the same rule.
 */
export const sellingPrice = (row: { price: string; group_price?: string | null }): string => row.group_price ?? row.price;

/** What the menu read needs: every size, deal and add-on id the cart names. */
export function cartReferences(lines: readonly CartLine[]): { sizeIds: string[]; dealIds: string[]; addonIds: string[] } {
  const sizes = new Set<string>();
  const deals = new Set<string>();
  const addons = new Set<string>();
  for (const line of lines) {
    if (line.kind === 'ITEM') {
      sizes.add(line.size_id);
      for (const id of line.addon_ids ?? []) addons.add(id);
    } else {
      deals.add(line.item_id);
      for (const part of line.parts) {
        sizes.add(part.size_id);
        for (const id of part.addon_ids ?? []) addons.add(id);
      }
    }
  }
  return { sizeIds: [...sizes], dealIds: [...deals], addonIds: [...addons] };
}

export interface BuiltAddon { addon_id: string; name: string; name_ur: string | null; unit_price: string; sort_order: number }
/** One order line as it will be inserted (snapshot "as sold", 8.1). `parent` = index of its DEAL line in the list. */
export interface BuiltLine {
  kind: 'ITEM' | 'DEAL' | 'DEAL_PART';
  parent: number | null;
  menu_item_id: string; menu_item_size_id: string; deal_part_id: string | null; department_id: string | null;
  item_name: string; item_name_ur: string | null; size_name: string; size_name_ur: string | null; part_label: string | null;
  quantity: number; unit_price: string; addons_unit_total: string; line_total: string;
  instruction: string | null; addons: BuiltAddon[];
  /** Mahir 3.4 (D-7): an ITEM / DEAL line sold outside its timing with the override (for the order audit). */
  sold_outside_time?: true;
}
export interface BuiltCart { lines: BuiltLine[]; total: string; menuVersion: string }

type UnavailableReason = 'INACTIVE' | 'NOT_AVAILABLE' | 'DEPARTMENT_INACTIVE' | 'SIZE_INACTIVE' | 'ADDON_NOT_OFFERED' | 'DEAL_PART_UNAVAILABLE';
interface Unavailable { line_index: number; part_index?: number; menu_item_id: string; size_id?: string; addon_id?: string; reason: UnavailableReason }
type DealReason = 'UNKNOWN_PART' | 'NOT_AN_OPTION' | 'MISSING_PART' | 'QUANTITY_MISMATCH';
interface DealProblem { line_index: number; part_id?: string; reason: DealReason }
interface OutsideTime { line_index: number; menu_item_id: string; timing: SellTiming }
interface RuleBroken { line_index: number; part_index?: number; addon_group_id: string; min_select: number; max_select: number | null; chosen: number }

function sizeReason(size: MenuSizeRow): UnavailableReason | null {
  if (!size.item_active) return 'INACTIVE';
  if (!size.item_available) return 'NOT_AVAILABLE';
  if (size.kind === 'ITEM' && !size.department_active) return 'DEPARTMENT_INACTIVE';
  if (!size.size_active) return 'SIZE_INACTIVE';
  return null;
}

/** 400 VALIDATION_ERROR with one issue (a rule that depends on what the id is). */
function invalid(path: (string | number)[], message: string): z.ZodError {
  return new z.ZodError([{ code: 'custom', path, message, input: undefined }]);
}

/**
 * Checks the cart against the menu and builds its lines, in the order of 6.5:
 * unknown ids (404 MENU_ITEM_NOT_FOUND) and wrong kinds (400), then every size
 * / deal / part / add-on still offered (409 ITEM_NOT_AVAILABLE), then every
 * ITEM line's item and DEAL line's deal inside its selling timing now (Mahir
 * 3.4 D-6: 409 ITEM_OUTSIDE_TIME; a line with `sell_outside_time` passes when
 * `access` allows it, 403 FORBIDDEN when not; a deal's parts follow the deal),
 * then the deal structure (409 DEAL_CHOICE_INVALID), then every add-on group rule of an
 * ITEM line and of each deal part choice (409 ADDON_RULE_BROKEN, Mahir 3.3
 * D-3), then every line total and the total from the menu compared with what
 * the screen showed (409 MENU_CHANGED).
 */
export function buildCart(
  lines: readonly CartLine[], menu: MenuSnapshot, shown: { expectedTotal: string; totalField: 'expected_total' | 'expected_batch_total' },
  access: CartAccess = { maySellOutsideTime: false },
): BuiltCart {
  const unknown: { line_index: number; part_index?: number }[] = [];
  lines.forEach((line, index) => {
    if (line.kind === 'ITEM') {
      const size = menu.sizes.get(line.size_id);
      if (!size) unknown.push({ line_index: index });
      else if (size.kind !== 'ITEM') throw invalid(['lines', index, 'size_id'], 'An ITEM line needs a size of a menu item, not of a deal');
    } else {
      const deal = menu.deals.get(line.item_id);
      if (!deal) unknown.push({ line_index: index });
      else if (deal.kind !== 'DEAL' || !deal.size) throw invalid(['lines', index, 'item_id'], 'A DEAL line needs a deal');
    }
  });
  if (unknown.length > 0) throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'A menu item or deal of the cart was not found', { lines: unknown });

  const unavailable: Unavailable[] = [];
  const addonsOffered = (lineIndex: number, partIndex: number | undefined, itemId: string, addonIds: readonly string[]) => {
    for (const addonId of addonIds) {
      const addon = menu.addons.get(addonId);
      if (!addon || !addon.offered_by.includes(itemId)) {
        unavailable.push({ line_index: lineIndex, ...(partIndex === undefined ? {} : { part_index: partIndex }), menu_item_id: itemId, addon_id: addonId, reason: 'ADDON_NOT_OFFERED' });
      }
    }
  };
  lines.forEach((line, index) => {
    if (line.kind === 'ITEM') {
      const size = menu.sizes.get(line.size_id)!;
      const reason = sizeReason(size);
      if (reason) unavailable.push({ line_index: index, menu_item_id: size.item_id, size_id: size.size_id, reason });
      addonsOffered(index, undefined, size.item_id, line.addon_ids ?? []);
      return;
    }
    const deal = menu.deals.get(line.item_id)!;
    if (!deal.active || !deal.available || !deal.size!.active) {
      unavailable.push({ line_index: index, menu_item_id: deal.item_id, reason: !deal.active ? 'INACTIVE' : !deal.available ? 'NOT_AVAILABLE' : 'SIZE_INACTIVE' });
    }
    const parts = menu.parts.get(deal.item_id) ?? [];
    // A part none of whose options is offered: the deal is not offered (POS-1 5.3.1).
    for (const part of parts) {
      const offered = part.option_size_ids.some(sizeId => { const size = menu.sizes.get(sizeId); return size ? sizeReason(size) === null : true; });
      if (!offered) unavailable.push({ line_index: index, menu_item_id: deal.item_id, reason: 'DEAL_PART_UNAVAILABLE' });
    }
    line.parts.forEach((choice, partIndex) => {
      const part = parts.find(p => p.id === choice.part_id);
      if (!part || !part.option_size_ids.includes(choice.size_id)) return;
      const size = menu.sizes.get(choice.size_id);
      if (!size) return;
      if (sizeReason(size) !== null) {
        unavailable.push({ line_index: index, part_index: partIndex, menu_item_id: size.item_id, size_id: size.size_id, reason: 'DEAL_PART_UNAVAILABLE' });
      }
      addonsOffered(index, partIndex, size.item_id, choice.addon_ids ?? []);
    });
  });
  if (unavailable.length > 0) {
    throw new AppError(409, 'ITEM_NOT_AVAILABLE', 'Some items of the cart are not available now', { menu_version: menu.version, lines: unavailable });
  }

  // Mahir 3.4 (D-6): the override is only for holders of menu.availability (Owner / Manager by default), whatever the time.
  if (!access.maySellOutsideTime && lines.some(line => line.sell_outside_time)) {
    throw new AppError(403, 'FORBIDDEN', 'Selling an item outside its time needs the permission "menu.availability"');
  }
  const outside: OutsideTime[] = [];
  const overridden = new Set<number>();
  lines.forEach((line, index) => {
    const itemId = line.kind === 'ITEM' ? menu.sizes.get(line.size_id)!.item_id : line.item_id;
    const timing = menu.timings.get(itemId);
    if (!timing || isWithinTiming(timing, menu.clock)) return;
    if (line.sell_outside_time) overridden.add(index);
    else outside.push({ line_index: index, menu_item_id: itemId, timing });
  });
  if (outside.length > 0) {
    throw new AppError(409, 'ITEM_OUTSIDE_TIME', 'Some items of the cart are not sold at this time', { menu_version: menu.version, lines: outside });
  }

  const problems: DealProblem[] = [];
  lines.forEach((line, index) => {
    if (line.kind !== 'DEAL') return;
    const parts = menu.parts.get(line.item_id) ?? [];
    for (const choice of line.parts) {
      const part = parts.find(p => p.id === choice.part_id);
      if (!part) problems.push({ line_index: index, part_id: choice.part_id, reason: 'UNKNOWN_PART' });
      else if (!part.option_size_ids.includes(choice.size_id)) problems.push({ line_index: index, part_id: part.id, reason: 'NOT_AN_OPTION' });
    }
    for (const part of parts) {
      const chosen = line.parts.filter(choice => choice.part_id === part.id);
      if (chosen.length === 0) problems.push({ line_index: index, part_id: part.id, reason: 'MISSING_PART' });
      else if (chosen.reduce((n, choice) => n + choice.quantity, 0) !== part.quantity * line.quantity) {
        problems.push({ line_index: index, part_id: part.id, reason: 'QUANTITY_MISMATCH' });
      }
    }
  });
  if (problems.length > 0) throw new AppError(409, 'DEAL_CHOICE_INVALID', 'A deal of the cart does not match its parts', { lines: problems });

  // Mahir 3.3 (D-3, 5): per line (per deal part choice: each piece has the same add-ons), every group the item offers
  // with a rule: the number of its add-ons chosen is within min … max. Every chosen add-on is offered by the item here.
  const broken: RuleBroken[] = [];
  const checkRules = (lineIndex: number, partIndex: number | undefined, itemId: string, addonIds: readonly string[]) => {
    for (const rule of menu.groupRules.get(itemId) ?? []) {
      const chosen = addonIds.filter(addonId => menu.addons.get(addonId)!.addon_group_id === rule.addon_group_id).length;
      if (chosen < rule.min_select || (rule.max_select !== null && chosen > rule.max_select)) {
        broken.push({ line_index: lineIndex, ...(partIndex === undefined ? {} : { part_index: partIndex }), addon_group_id: rule.addon_group_id,
          min_select: rule.min_select, max_select: rule.max_select, chosen });
      }
    }
  };
  lines.forEach((line, index) => {
    if (line.kind === 'ITEM') checkRules(index, undefined, menu.sizes.get(line.size_id)!.item_id, line.addon_ids ?? []);
    else line.parts.forEach((choice, partIndex) => checkRules(index, partIndex, menu.sizes.get(choice.size_id)!.item_id, choice.addon_ids ?? []));
  });
  if (broken.length > 0) {
    throw new AppError(409, 'ADDON_RULE_BROKEN', 'Some lines do not follow their add-on group rules (at least / at most)', {
      menu_version: menu.version, lines: broken,
    });
  }

  const built: BuiltLine[] = [];
  const addonsOf = (ids: readonly string[]): { addons: BuiltAddon[]; total: bigint } => {
    const addons = ids.map((id, sortOrder) => {
      const addon = menu.addons.get(id)!;
      return { addon_id: addon.id, name: addon.name, name_ur: addon.name_ur, unit_price: money(paisa(sellingPrice(addon))), sort_order: sortOrder };
    });
    return { addons, total: addons.reduce((n, a) => n + paisa(a.unit_price), 0n) };
  };
  const changed: { line_index: number; expected_line_total: string; line_total: string }[] = [];
  let total = 0n;
  lines.forEach((line, index) => {
    let lineTotal: bigint;
    if (line.kind === 'ITEM') {
      const size = menu.sizes.get(line.size_id)!;
      const { addons, total: addonTotal } = addonsOf(line.addon_ids ?? []);
      const price = paisa(sellingPrice(size));
      lineTotal = (price + addonTotal) * BigInt(line.quantity);
      built.push({
        kind: 'ITEM', parent: null, menu_item_id: size.item_id, menu_item_size_id: size.size_id, deal_part_id: null, department_id: size.department_id,
        item_name: size.item_name, item_name_ur: size.item_name_ur, size_name: size.size_name, size_name_ur: size.size_name_ur, part_label: null,
        quantity: line.quantity, unit_price: money(price), addons_unit_total: money(addonTotal), line_total: money(lineTotal),
        instruction: line.instruction ?? null, addons, ...(overridden.has(index) ? { sold_outside_time: true as const } : {}),
      });
    } else {
      const deal = menu.deals.get(line.item_id)!;
      const parts = menu.parts.get(deal.item_id)!;
      const price = paisa(sellingPrice(deal.size!));
      lineTotal = price * BigInt(line.quantity);
      const parent = built.length;
      built.push({
        kind: 'DEAL', parent: null, menu_item_id: deal.item_id, menu_item_size_id: deal.size!.id, deal_part_id: null, department_id: null,
        item_name: deal.name, item_name_ur: deal.name_ur, size_name: deal.size!.name, size_name_ur: deal.size!.name_ur, part_label: null,
        quantity: line.quantity, unit_price: money(price), addons_unit_total: '0.00', line_total: money(lineTotal), instruction: null, addons: [],
        ...(overridden.has(index) ? { sold_outside_time: true as const } : {}),
      });
      for (const choice of line.parts) {
        const part = parts.find(p => p.id === choice.part_id)!;
        const size = menu.sizes.get(choice.size_id)!;
        const { addons, total: addonTotal } = addonsOf(choice.addon_ids ?? []);
        // Mahir 3.2 (D-4): the part's unit price is the chosen option's extra amount of this moment (0 when none).
        const extra = part.option_extra_prices[part.option_size_ids.indexOf(size.size_id)];
        if (extra === undefined) throw new Error(`The menu read gave no extra amount for option ${size.size_id} of part ${part.id}`);
        const unitPrice = paisa(extra);
        const partTotal = (unitPrice + addonTotal) * BigInt(choice.quantity);
        lineTotal += partTotal;
        built.push({
          kind: 'DEAL_PART', parent, menu_item_id: size.item_id, menu_item_size_id: size.size_id, deal_part_id: part.id, department_id: size.department_id,
          item_name: size.item_name, item_name_ur: size.item_name_ur, size_name: size.size_name, size_name_ur: size.size_name_ur, part_label: part.label,
          quantity: choice.quantity, unit_price: money(unitPrice), addons_unit_total: money(addonTotal), line_total: money(partTotal),
          instruction: choice.instruction ?? null, addons,
        });
      }
    }
    total += lineTotal;
    if (money(lineTotal) !== line.expected_line_total) changed.push({ line_index: index, expected_line_total: line.expected_line_total, line_total: money(lineTotal) });
  });
  if (changed.length > 0 || money(total) !== shown.expectedTotal) {
    throw new AppError(409, 'MENU_CHANGED', 'Prices changed since the screen read the menu', {
      menu_version: menu.version, [shown.totalField]: shown.expectedTotal, total: money(total), lines: changed,
    });
  }
  return { lines: built, total: money(total), menuVersion: menu.version };
}
