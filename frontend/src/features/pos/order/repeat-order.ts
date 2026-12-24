import { shownSizeName } from '../size-name';
import type { LocalClock } from '../timing';
import type { HistoryOrder, HistoryOrderLine, Money } from '../types';
import { describeEntry, entryProblem, extraKey, LINE_QUANTITY_MAX, newEntryKey, offeredAddons, type CartDealPartEntry, type CartEntry, type MenuIndex } from './cart';

/**
 * "Dobara order" (mahir-1.2-customer-address-contract.md 3, 6.5; PKQ-44): a
 * past order's lines become a new cart at today's prices. No price logic is
 * copied here: each entry's `seen` holds the old order's prices, so the cart's
 * own "Price changed: old → new" note (cart.ts `describeEntry`) marks every
 * line whose price differs today, and the cart total is today's menu. Items,
 * sizes, add-ons or deals no longer on sale are left out and named. Mahir 3.3
 * (D-3): a line whose add-ons now break a group rule is kept, marked on the
 * cart (cart.ts ADDON_RULE, Send waits) and counted, for the cashier to fix.
 * Mahir 3.4 (D-6): with the Counter's clock, a line outside its timing now is
 * kept, marked (cart.ts OUTSIDE_TIME) and counted the same way.
 */
export interface RepeatResult {
  entries: CartEntry[];
  /** Lines whose price today differs from the old order. */
  changed: number;
  /** What was left out ("Pepsi", "Extra cheese on Chicken Tikka Pizza"). */
  skipped: string[];
  /** Mahir 3.3: lines kept whose add-ons break a group rule today (fixed by tapping the line). */
  ruleBroken: number;
  /** Mahir 3.4: lines kept that are outside their timing now (removed, or sold outside time with `menu.availability`). */
  outsideTime: number;
}

function lineName(line: HistoryOrderLine): string {
  return [line.item_name, shownSizeName(line.size_name)].filter(Boolean).join(' ');
}

function quantityOf(value: number): number {
  return Math.min(LINE_QUANTITY_MAX, Math.max(1, Math.trunc(value)));
}

/** The add-ons still offered for these add-on groups; the others are named in `skipped`. */
function keepAddons(line: HistoryOrderLine, groupIds: readonly string[], index: MenuIndex, skipped: string[]) {
  const offered = new Set(offeredAddons(index, groupIds).flatMap(entry => entry.addons.map(addon => addon.id)));
  const kept = line.addons.filter(addon => offered.has(addon.addon_id));
  for (const addon of line.addons) if (!offered.has(addon.addon_id)) skipped.push(`${addon.name} on ${lineName(line)}`);
  return kept;
}

function instructionOf(line: HistoryOrderLine): string {
  return line.instruction ?? '';
}

/** The deal's parts: by `parent_line_id` when the lines carry their id, else the DEAL_PART lines right after the deal. */
function partsOf(order: Pick<HistoryOrder, 'lines'>, at: number): HistoryOrderLine[] {
  const deal = order.lines[at]!;
  if (deal.line_id) return order.lines.filter(line => line.line_kind === 'DEAL_PART' && line.parent_line_id === deal.line_id);
  const parts: HistoryOrderLine[] = [];
  for (let next = at + 1; next < order.lines.length && order.lines[next]!.line_kind === 'DEAL_PART'; next += 1) parts.push(order.lines[next]!);
  return parts;
}

/** Mahir 1.6 (F-3): a held order's lines (`drafts.ts` `draftLines`) are rebuilt by the same code. */
export function repeatOrder(order: Pick<HistoryOrder, 'lines'>, index: MenuIndex, clock: LocalClock | null = null): RepeatResult {
  const entries: CartEntry[] = [];
  const skipped: string[] = [];
  order.lines.forEach((line, at) => {
    if (line.line_kind === 'ITEM') {
      const found = index.sizes.get(line.menu_item_size_id);
      if (!found || found.item.id !== line.menu_item_id) {
        skipped.push(lineName(line));
        return;
      }
      const addons = keepAddons(line, found.item.addon_group_ids, index, skipped);
      const seen: Record<string, Money> = { [`size:${line.menu_item_size_id}`]: line.unit_price };
      for (const addon of addons) seen[`addon:${addon.addon_id}`] = addon.unit_price;
      entries.push({
        key: newEntryKey(),
        kind: 'ITEM',
        itemId: line.menu_item_id,
        sizeId: line.menu_item_size_id,
        addonIds: addons.map(addon => addon.addon_id),
        instruction: instructionOf(line),
        quantity: quantityOf(line.quantity),
        seen,
      });
      return;
    }
    if (line.line_kind !== 'DEAL') return; // DEAL_PART lines are read with their deal
    const deal = index.items.get(line.menu_item_id);
    if (!deal || deal.kind !== 'DEAL') {
      skipped.push(line.item_name);
      return;
    }
    const seen: Record<string, Money> = { [`deal:${line.menu_item_id}`]: line.unit_price };
    const parts: CartDealPartEntry[] = [];
    for (const part of partsOf(order, at)) {
      const option = deal.deal_parts?.find(candidate => candidate.id === part.deal_part_id)?.options.find(candidate => candidate.size_id === part.menu_item_size_id);
      const addons = option ? keepAddons(part, option.addon_group_ids, index, skipped) : [];
      for (const addon of addons) seen[`addon:${addon.addon_id}`] = addon.unit_price;
      // Mahir 3.2 (D-4): the part was sold at its option's extra amount of that moment.
      seen[extraKey({ partId: part.deal_part_id ?? '', sizeId: part.menu_item_size_id })] = part.unit_price;
      parts.push({
        partId: part.deal_part_id ?? '',
        sizeId: part.menu_item_size_id,
        quantity: part.quantity,
        addonIds: addons.map(addon => addon.addon_id),
        instruction: instructionOf(part),
      });
    }
    const entry: CartEntry = { key: newEntryKey(), kind: 'DEAL', itemId: line.menu_item_id, quantity: quantityOf(line.quantity), parts, seen };
    // A deal whose parts or options changed cannot be rebuilt as it was (cart.ts `entryProblem`): left out, named.
    // A broken add-on rule only is kept: the cashier fixes the line (Mahir 3.3).
    const problem = entryProblem(entry, index);
    if (problem !== null && problem !== 'ADDON_RULE') {
      skipped.push(line.item_name);
      return;
    }
    entries.push(entry);
  });
  const changed = entries.filter(entry => describeEntry(entry, index).priceNote !== null).length;
  const ruleBroken = entries.filter(entry => entryProblem(entry, index) === 'ADDON_RULE').length;
  const outsideTime = entries.filter(entry => entryProblem(entry, index, clock) === 'OUTSIDE_TIME').length;
  return { entries, changed, skipped, ruleBroken, outsideTime };
}

/**
 * The cart notice of a rebuilt cart (Mahir 1.2 "Dobara order"; Mahir 1.6 F-3 resume of a held order): how many
 * lines' prices differ today and what was left out; null when nothing changed.
 */
export function repeatNotice(result: RepeatResult, since: 'order' | 'hold'): string | null {
  const from = since === 'order' ? 'pichle order se' : 'hold ke waqt se';
  const parts = [
    result.changed > 0 ? `${result.changed} line${result.changed === 1 ? '' : 's'}: aaj ki qeemat ${from} mukhtalif hai (line par nishan).` : null,
    result.skipped.length > 0 ? `Aaj menu par nahi, chhor diya: ${result.skipped.join(', ')}.` : null,
    result.ruleBroken > 0
      ? `${result.ruleBroken} line${result.ruleBroken === 1 ? '' : 's'}: add-on ka qaida poora nahi — line par tap karke theek karein, phir bhejein.`
      : null,
    result.outsideTime > 0 ? `${result.outsideTime} line${result.outsideTime === 1 ? '' : 's'}: abhi in ka waqt nahi (time se bahar) — line par nishan.` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(' ') : null;
}
