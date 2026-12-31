import { addonRule, ruleStatus, type AddonRule } from '../addon-rules';
import { formatMoney, fromPaisa, toPaisa } from '../money';
import { COVERS_RANGE_MESSAGE, REMARK_TOO_LONG } from '../messages';
import { COVERS_MAX, COVERS_MIN, isDeliveryLike, ORDER_REFERENCE_MAX, type OrderType } from '../order-types';
import { isOutsideTiming, type LocalClock } from '../timing';
import type {
  CartDealLine,
  CartItemLine,
  CartLine,
  DealPartChoice,
  Money,
  SellingAddon,
  SellingAddonGroup,
  SellingDealOption,
  SellingDealPart,
  SellingItem,
  SellingMenu,
  SellingPriceGroup,
  SellingSize,
} from '../types';

/**
 * The POS cart (docs/engineering/pos-2-contract.md 11.2): browser only, no
 * request while it is built. Every amount is computed from the selling menu
 * held by the menu cache, in BigInt paisa (money.ts), never floats. Each entry
 * remembers the prices it was added at (`seen`), so a menu price change shows
 * "Price changed: 1,200 → 1,250" on the line before Send.
 */
export const INSTRUCTION_MAX_LENGTH = 140;
export const LINE_QUANTITY_MAX = 99;
export const CART_LINES_MAX = 50;
export const ADDONS_PER_LINE_MAX = 10;

export interface CartItemEntry {
  key: string;
  kind: 'ITEM';
  itemId: string;
  sizeId: string;
  addonIds: string[];
  instruction: string;
  quantity: number;
  /** Prices when added: `size:<id>` / `addon:<id>` → price. */
  seen: Record<string, Money>;
  /** Mahir 3.4 (D-6): sold outside its timing by a holder of `menu.availability` (sent as `sell_outside_time`). */
  outsideTime?: true;
}

export interface CartDealPartEntry {
  partId: string;
  sizeId: string;
  /** For the whole deal line (part quantity × deal quantity, possibly split over options). */
  quantity: number;
  addonIds: string[];
  instruction: string;
}

export interface CartDealEntry {
  key: string;
  kind: 'DEAL';
  itemId: string;
  quantity: number;
  parts: CartDealPartEntry[];
  /** Prices when added: `deal:<item id>`, `extra:<part id>:<size id>` (Mahir 3.2) and `addon:<id>` → price. */
  seen: Record<string, Money>;
  /** Mahir 3.4 (D-6): sold outside its timing by a holder of `menu.availability` (sent as `sell_outside_time`). */
  outsideTime?: true;
}

export type CartEntry = CartItemEntry | CartDealEntry;

// ---------------------------------------------------------------------------
// Selling price groups (Mahir 3.6b, docs/engineering/mahir-3.6b-price-groups-contract.md S-2 – S-4)
// ---------------------------------------------------------------------------
/**
 * THE price an item or deal size — and, since Mahir 3.6c (PKQ-135), an add-on — is sold at for an order type: its
 * active price group's price for that type, else its own price (an empty group price is not sent: the normal price
 * applies). The server's `sellingPrice` is the same rule. Deal choice extras are never priced by groups (G-6).
 */
export function sizePrice(size: Pick<SellingSize, 'price' | 'group_prices'>, orderType: OrderType): Money {
  return size.group_prices?.[orderType] ?? size.price;
}

/** `row` at its price for `orderType`, marked with the group's name only when that price differs from its own. */
function priced<T extends Pick<SellingSize, 'price' | 'group_prices'> & { priced_by?: string }>(row: T, orderType: OrderType, groupName: string): T {
  const price = sizePrice(row, orderType);
  return price === row.price ? row : { ...row, price, priced_by: groupName };
}

/** The active price group that prices `orderType`, else null (at most one: G-3). */
export function priceGroupFor(menu: SellingMenu, orderType: OrderType): SellingPriceGroup | null {
  return menu.price_groups?.find(group => group.order_types.includes(orderType)) ?? null;
}

/**
 * The menu as the Counter sells it for an order type: every item and deal size and every add-on (Mahir 3.6c) at
 * `sizePrice`, one priced by a group marked with the group's name (`priced_by`, S-4). The same object when no group
 * prices that type, so the cart, the tiles, the item and deal sheets and the request all read one price.
 */
export function priceMenu(menu: SellingMenu, orderType: OrderType): SellingMenu {
  const group = priceGroupFor(menu, orderType);
  if (!group) return menu;
  return {
    ...menu,
    categories: menu.categories.map(category => ({
      ...category,
      items: category.items.map(item => ({
        ...item,
        sizes: item.sizes.map(size => priced(size, orderType, group.name)),
      })),
    })),
    addon_groups: menu.addon_groups.map(addonGroup => ({
      ...addonGroup,
      addons: addonGroup.addons.map(addon => priced(addon, orderType, group.name)),
    })),
  };
}

/**
 * S-3: the lines whose total changes when the cart's order type changes (old menu prices → new), for the cart's
 * notice (each such line also shows "Price changed: old → new" against the price it was added at). Lines without a
 * price on either side are left out.
 */
export function repricedLines(entries: readonly CartEntry[], before: MenuIndex, after: MenuIndex): number {
  return entries.filter(entry => {
    const old = lineTotalWith(entry, menuPrices(before));
    const now = lineTotalWith(entry, menuPrices(after));
    return old !== null && now !== null && old !== now;
  }).length;
}

// ---------------------------------------------------------------------------
// Menu index
// ---------------------------------------------------------------------------
export interface MenuIndex {
  menu: SellingMenu;
  items: Map<string, SellingItem>;
  /** size id → its ITEM and size. */
  sizes: Map<string, { item: SellingItem; size: SellingSize }>;
  addons: Map<string, SellingAddon>;
  groups: Map<string, SellingAddonGroup>;
  /** Mahir 3.2: `<part id>:<size id>` → the deal option (for its extra amount). */
  dealOptions: Map<string, SellingDealOption>;
}

export function indexMenu(menu: SellingMenu): MenuIndex {
  const items = new Map<string, SellingItem>();
  const sizes = new Map<string, { item: SellingItem; size: SellingSize }>();
  const dealOptions = new Map<string, SellingDealOption>();
  for (const category of menu.categories) {
    for (const item of category.items) {
      items.set(item.id, item);
      if (item.kind === 'ITEM') for (const size of item.sizes) sizes.set(size.id, { item, size });
      for (const part of item.deal_parts ?? []) for (const option of part.options) dealOptions.set(`${part.id}:${option.size_id}`, option);
    }
  }
  const addons = new Map<string, SellingAddon>();
  const groups = new Map<string, SellingAddonGroup>();
  for (const group of menu.addon_groups) {
    groups.set(group.id, group);
    for (const addon of group.addons) addons.set(addon.id, addon);
  }
  return { menu, items, sizes, addons, groups, dealOptions };
}

/** Mahir 3.2 (D-3): a deal option's extra amount per unit ("0.00" when none, or from a menu cached before 3.2). */
export function optionExtra(option: SellingDealOption): Money {
  return option.extra_price ?? '0.00';
}

/** The add-ons an item (or a deal option's item) offers, in group order. */
export function offeredAddons(index: MenuIndex, groupIds: readonly string[]): { group: SellingAddonGroup; addons: SellingAddon[] }[] {
  return groupIds
    .map(id => index.groups.get(id))
    .filter((group): group is SellingAddonGroup => group !== undefined && group.addons.length > 0)
    .map(group => ({ group, addons: group.addons }));
}

function offeredAddonIds(index: MenuIndex, groupIds: readonly string[]): Set<string> {
  return new Set(offeredAddons(index, groupIds).flatMap(entry => entry.addons.map(addon => addon.id)));
}

// ---------------------------------------------------------------------------
// Add-on group rules (Mahir 3.3 D-3): one check for the item window, the deal window, the cart and a resumed draft
// ---------------------------------------------------------------------------
export interface AddonGroupCount {
  group: SellingAddonGroup;
  addons: SellingAddon[];
  rule: AddonRule;
  /** How many of the group's add-ons the line (or deal part piece) has. */
  chosen: number;
}

/** Each group offered now (the server's rule: only these count), its rule and how many of its add-ons are chosen. */
export function addonGroupCounts(index: MenuIndex, groupIds: readonly string[], addonIds: readonly string[]): AddonGroupCount[] {
  return offeredAddons(index, groupIds).map(({ group, addons }) => ({
    group,
    addons,
    rule: addonRule(group),
    chosen: addons.filter(addon => addonIds.includes(addon.id)).length,
  }));
}

/** True when every offered group's count is within its min … max. */
export function addonRulesMet(index: MenuIndex, groupIds: readonly string[], addonIds: readonly string[]): boolean {
  return addonGroupCounts(index, groupIds, addonIds).every(count => ruleStatus(count.rule, count.chosen) === 'OK');
}

/** May this add-on be ticked now? Not when its group is at its max or the line has ADDONS_PER_LINE_MAX (a ticked one may always be unticked). */
export function canPickAddon(index: MenuIndex, groupIds: readonly string[], addonIds: readonly string[], addonId: string): boolean {
  if (addonIds.includes(addonId)) return true;
  if (addonIds.length >= ADDONS_PER_LINE_MAX) return false;
  const count = addonGroupCounts(index, groupIds, addonIds).find(entry => entry.addons.some(addon => addon.id === addonId));
  return !count || count.rule.max === null || count.chosen < count.rule.max;
}

/** One tap on an add-on: off when on; on only when `canPickAddon`. */
export function pickAddon(index: MenuIndex, groupIds: readonly string[], addonIds: readonly string[], addonId: string): string[] {
  if (addonIds.includes(addonId)) return addonIds.filter(id => id !== addonId);
  return canPickAddon(index, groupIds, addonIds, addonId) ? [...addonIds, addonId] : [...addonIds];
}

/** The deal's price: its one size (POS-1: a deal has exactly one size). */
export function dealPrice(deal: SellingItem): Money | null {
  return deal.sizes[0]?.price ?? null;
}

/** The lowest size price, for the "from" price on a tile. */
export function fromPrice(item: SellingItem): Money | null {
  let best: bigint | null = null;
  let text: Money | null = null;
  for (const size of item.sizes) {
    const paisa = toPaisa(size.price);
    if (paisa !== null && (best === null || paisa < best)) {
      best = paisa;
      text = size.price;
    }
  }
  return text;
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------
/** Paisa of a menu price; null when the price is missing or unreadable. */
function pricePaisa(price: Money | undefined): bigint | null {
  return price === undefined ? null : toPaisa(price);
}

/** A price source: the current menu or the prices an entry was added at. */
type PriceOf = (key: string) => Money | undefined;

export function menuPrices(index: MenuIndex): PriceOf {
  return key => {
    const [kind, id = ''] = key.split(':');
    if (kind === 'size') return index.sizes.get(id)?.size.price;
    if (kind === 'addon') return index.addons.get(id)?.price;
    if (kind === 'deal') {
      const deal = index.items.get(id);
      return deal && deal.kind === 'DEAL' ? (dealPrice(deal) ?? undefined) : undefined;
    }
    if (kind === 'extra') {
      const option = index.dealOptions.get(key.slice('extra:'.length));
      return option ? optionExtra(option) : undefined;
    }
    return undefined;
  };
}

export const extraKey = (part: Pick<CartDealPartEntry, 'partId' | 'sizeId'>) => `extra:${part.partId}:${part.sizeId}`;

/** What a line total depends on (an entry, or the deal sheet's choice before it is added). */
export type PricedEntry = Omit<CartItemEntry, 'key' | 'seen'> | Omit<CartDealEntry, 'key' | 'seen'>;

/**
 * Line total in paisa from a price source; null when a price is missing. ITEM: (size + add-ons) × quantity.
 * DEAL (Mahir 3.2 D-4, the server's rule): deal price × quantity + Σ part quantity × (option extra + add-ons).
 */
function lineTotalWith(entry: PricedEntry, priceOf: PriceOf): bigint | null {
  if (entry.kind === 'ITEM') {
    let unit = pricePaisa(priceOf(`size:${entry.sizeId}`));
    if (unit === null) return null;
    for (const addonId of entry.addonIds) {
      const price = pricePaisa(priceOf(`addon:${addonId}`));
      if (price === null) return null;
      unit += price;
    }
    return unit * BigInt(entry.quantity);
  }
  const deal = pricePaisa(priceOf(`deal:${entry.itemId}`));
  if (deal === null) return null;
  let total = deal * BigInt(entry.quantity);
  for (const part of entry.parts) {
    const extra = pricePaisa(priceOf(extraKey(part)));
    if (extra === null) return null;
    total += extra * BigInt(part.quantity);
    for (const addonId of part.addonIds) {
      const price = pricePaisa(priceOf(`addon:${addonId}`));
      if (price === null) return null;
      total += price * BigInt(part.quantity);
    }
  }
  return total;
}

/** The line total at the current menu prices (paisa); null when a price is missing. */
export function menuLineTotal(entry: PricedEntry, index: MenuIndex): bigint | null {
  return lineTotalWith(entry, menuPrices(index));
}

export function seenPrices(entry: CartEntry): PriceOf {
  return key => entry.seen[key];
}

/** Every price key an entry depends on, with its current menu price (for `seen`). */
export function snapshotPrices(entry: Omit<CartItemEntry, 'seen'> | Omit<CartDealEntry, 'seen'>, index: MenuIndex): Record<string, Money> {
  const prices = menuPrices(index);
  const keys =
    entry.kind === 'ITEM'
      ? [`size:${entry.sizeId}`, ...entry.addonIds.map(id => `addon:${id}`)]
      : [`deal:${entry.itemId}`, ...entry.parts.flatMap(part => [extraKey(part), ...part.addonIds.map(id => `addon:${id}`)])];
  const seen: Record<string, Money> = {};
  for (const key of keys) {
    const price = prices(key);
    if (price !== undefined) seen[key] = price;
  }
  return seen;
}

// ---------------------------------------------------------------------------
// Checking an entry against the current menu
// ---------------------------------------------------------------------------
export type EntryProblem = 'NOT_AVAILABLE' | 'DEAL_CHANGED' | 'ADDON_RULE' | 'OUTSIDE_TIME';

/** What a cart line with a problem says (also the text of the server's refusal of that line). */
export const ENTRY_PROBLEM_TEXT: Record<EntryProblem, string> = {
  NOT_AVAILABLE: 'Not available today',
  DEAL_CHANGED: 'This deal changed on the menu — remove it and add it again',
  ADDON_RULE: 'Add-on ka qaida poora nahi — line par tap karke add-on theek karein',
  OUTSIDE_TIME: 'Abhi is ka waqt nahi (time se bahar) — line hatayein',
};

/**
 * Is the entry still sellable exactly as built (11.2 "Menu changes while the
 * screen is open")? An item, size, add-on or deal option no longer offered →
 * NOT_AVAILABLE; a deal whose parts no longer match (a part added, removed
 * or its quantity changed) → DEAL_CHANGED; Mahir 3.3 (D-3): an add-on group's
 * count outside its min … max (e.g. a held draft from before the rule) →
 * ADDON_RULE, fixed by opening the line. Mahir 3.4 (D-6): with the Counter's
 * clock, an ITEM or DEAL outside the timing that applies to it (a deal's parts
 * follow the deal) → OUTSIDE_TIME, unless the line is sold outside its time
 * (`outsideTime`). All block Send.
 */
export function entryProblem(entry: CartEntry, index: MenuIndex, clock: LocalClock | null = null): EntryProblem | null {
  const problem = menuProblem(entry, index);
  if (problem !== null || entry.outsideTime) return problem;
  return isOutsideTiming(index.items.get(entry.itemId)?.timing, clock) ? 'OUTSIDE_TIME' : null;
}

function menuProblem(entry: CartEntry, index: MenuIndex): EntryProblem | null {
  if (entry.kind === 'ITEM') {
    const found = index.sizes.get(entry.sizeId);
    if (!found || found.item.id !== entry.itemId) return 'NOT_AVAILABLE';
    const offered = offeredAddonIds(index, found.item.addon_group_ids);
    if (entry.addonIds.some(id => !offered.has(id))) return 'NOT_AVAILABLE';
    return addonRulesMet(index, found.item.addon_group_ids, entry.addonIds) ? null : 'ADDON_RULE';
  }
  const deal = index.items.get(entry.itemId);
  if (!deal || deal.kind !== 'DEAL' || !deal.deal_parts || dealPrice(deal) === null) return 'NOT_AVAILABLE';
  const parts = new Map(deal.deal_parts.map(part => [part.id, part]));
  for (const choice of entry.parts) {
    const part = parts.get(choice.partId);
    if (!part) return 'DEAL_CHANGED';
    const option = part.options.find(candidate => candidate.size_id === choice.sizeId);
    if (!option) return 'NOT_AVAILABLE';
    const offered = offeredAddonIds(index, option.addon_group_ids);
    if (choice.addonIds.some(id => !offered.has(id))) return 'NOT_AVAILABLE';
  }
  for (const part of deal.deal_parts) {
    const sum = entry.parts.filter(choice => choice.partId === part.id).reduce((total, choice) => total + choice.quantity, 0);
    if (sum !== part.quantity * entry.quantity) return 'DEAL_CHANGED';
  }
  for (const choice of entry.parts) {
    const option = parts.get(choice.partId)!.options.find(candidate => candidate.size_id === choice.sizeId)!;
    if (choice.quantity > 0 && !addonRulesMet(index, option.addon_group_ids, choice.addonIds)) return 'ADDON_RULE';
  }
  return null;
}

// ---------------------------------------------------------------------------
// What the cart shows
// ---------------------------------------------------------------------------
export interface EntryView {
  entry: CartEntry;
  name: string;
  nameUr: string | null;
  /** "Large", or the deal's parts "Medium pizza: Chicken Tikka Pizza Medium; Drink: Pepsi ×1, 7up ×1". */
  detail: string[];
  addonNames: string[];
  instruction: string;
  /** Current line total (null when a price is missing: the line is not sellable). */
  total: Money | null;
  /** "Price changed: 1,200 → 1,250", when the menu price differs from the price when added. */
  priceNote: string | null;
  /** Mahir 3.6b (S-4): the price group whose price the line's item / deal size (3.6c: or one of its add-ons) has now, else null. */
  pricedBy: string | null;
  problem: EntryProblem | null;
  /** A deal whose quantity can be changed with the stepper (every part has one choice). */
  scalable: boolean;
}

function addonName(index: MenuIndex, id: string): string {
  return index.addons.get(id)?.name ?? 'Add-on no longer offered';
}

/** Mahir 3.6c (S-4): the group pricing any of these add-ons now, else null. */
function addonsPricedBy(index: MenuIndex, ids: readonly string[]): string | null {
  for (const id of ids) {
    const by = index.addons.get(id)?.priced_by;
    if (by) return by;
  }
  return null;
}

export function describeEntry(entry: CartEntry, index: MenuIndex, clock: LocalClock | null = null): EntryView {
  const problem = entryProblem(entry, index, clock);
  const current = lineTotalWith(entry, menuPrices(index));
  const before = lineTotalWith(entry, seenPrices(entry));
  const priceNote =
    current !== null && before !== null && current !== before
      ? `Price changed: ${formatMoney(fromPaisa(before))} → ${formatMoney(fromPaisa(current))}`
      : null;
  if (entry.kind === 'ITEM') {
    const found = index.sizes.get(entry.sizeId);
    const item = found?.item ?? index.items.get(entry.itemId);
    const sizeName = found?.size.name ?? null;
    return {
      entry,
      name: item?.name ?? 'Item no longer on the menu',
      nameUr: item?.name_ur ?? null,
      detail: sizeName && item && item.sizes.length > 1 ? [sizeName] : [],
      addonNames: entry.addonIds.map(id => addonName(index, id)),
      instruction: entry.instruction,
      total: current === null ? null : fromPaisa(current),
      priceNote,
      pricedBy: found?.size.priced_by ?? addonsPricedBy(index, entry.addonIds),
      problem,
      scalable: true,
    };
  }
  const deal = index.items.get(entry.itemId);
  const partsById = new Map((deal?.deal_parts ?? []).map(part => [part.id, part]));
  const detail: string[] = [];
  const addonNames: string[] = [];
  const grouped = new Map<string, CartDealPartEntry[]>();
  for (const choice of entry.parts) grouped.set(choice.partId, [...(grouped.get(choice.partId) ?? []), choice]);
  for (const [partId, choices] of grouped) {
    const part = partsById.get(partId);
    const names = choices.map(choice => {
      const option = part?.options.find(candidate => candidate.size_id === choice.sizeId);
      const label = option ? optionLabel(option) : 'Option no longer offered';
      const extras = choice.addonIds.map(id => addonName(index, id));
      for (const extra of extras) addonNames.push(`${extra} (${label})`);
      return choices.length > 1 || choice.quantity > 1 ? `${label} ×${choice.quantity}` : label;
    });
    detail.push(`${part?.label ?? 'Part'}: ${names.join(', ')}`);
  }
  const instruction = entry.parts
    .filter(choice => choice.instruction !== '')
    .map(choice => choice.instruction)
    .join(' · ');
  return {
    entry,
    name: deal?.name ?? 'Deal no longer on the menu',
    nameUr: deal?.name_ur ?? null,
    detail,
    addonNames,
    instruction,
    total: current === null ? null : fromPaisa(current),
    priceNote,
    pricedBy: deal?.sizes[0]?.priced_by ?? addonsPricedBy(index, entry.parts.flatMap(choice => choice.addonIds)),
    problem,
    scalable: [...grouped.values()].every(choices => choices.length === 1),
  };
}

export function optionLabel(option: SellingDealOption): string {
  return option.size_name && option.size_name !== 'Regular' ? `${option.item_name} ${option.size_name}` : option.item_name;
}

/** Cart total in paisa over the entries that have a price. */
export function cartTotal(entries: readonly CartEntry[], index: MenuIndex): Money {
  let total = 0n;
  const prices = menuPrices(index);
  for (const entry of entries) total += lineTotalWith(entry, prices) ?? 0n;
  return fromPaisa(total);
}

// ---------------------------------------------------------------------------
// Changing entries
// ---------------------------------------------------------------------------
let keySeq = 0;
export function newEntryKey(): string {
  keySeq += 1;
  return `cart-${Date.now().toString(36)}-${keySeq}`;
}

/** The same thing again (size, add-ons, instruction)? Then a tap adds 1 to that line. */
export function sameItem(a: CartEntry, b: Omit<CartItemEntry, 'key' | 'quantity' | 'seen'>): boolean {
  return (
    a.kind === 'ITEM' &&
    a.sizeId === b.sizeId &&
    a.instruction === b.instruction &&
    a.addonIds.length === b.addonIds.length &&
    [...a.addonIds].sort().join(',') === [...b.addonIds].sort().join(',')
  );
}

/** A deal's quantity changed with the cart stepper: every part (one choice each) follows. */
export function withQuantity(entry: CartEntry, quantity: number, index: MenuIndex): CartEntry {
  if (entry.kind === 'ITEM') return { ...entry, quantity };
  const deal = index.items.get(entry.itemId);
  const parts = new Map((deal?.deal_parts ?? []).map(part => [part.id, part]));
  return {
    ...entry,
    quantity,
    parts: entry.parts.map(choice => ({ ...choice, quantity: (parts.get(choice.partId)?.quantity ?? 1) * quantity })),
  };
}

// ---------------------------------------------------------------------------
// Deal sheet rules (8.2)
// ---------------------------------------------------------------------------
/** How many of the part the deal needs: part quantity × deal quantity. */
export function partNeeds(part: SellingDealPart, dealQuantity: number): number {
  return part.quantity * dealQuantity;
}

// ---------------------------------------------------------------------------
// The request body (6.5 / 6.6)
// ---------------------------------------------------------------------------
function cleanInstruction(text: string): string | null {
  const value = text.trim();
  return value === '' ? null : value;
}

export function toCartLine(entry: CartEntry, index: MenuIndex): CartLine {
  const total = fromPaisa(lineTotalWith(entry, menuPrices(index)) ?? 0n);
  if (entry.kind === 'ITEM') {
    const line: CartItemLine = { kind: 'ITEM', size_id: entry.sizeId, quantity: entry.quantity, expected_line_total: total };
    if (entry.addonIds.length > 0) line.addon_ids = [...entry.addonIds];
    const instruction = cleanInstruction(entry.instruction);
    if (instruction) line.instruction = instruction;
    if (entry.outsideTime) line.sell_outside_time = true;
    return line;
  }
  const parts = entry.parts
    .filter(choice => choice.quantity > 0)
    .map(choice => {
      const part: DealPartChoice = { part_id: choice.partId, size_id: choice.sizeId, quantity: choice.quantity };
      if (choice.addonIds.length > 0) part.addon_ids = [...choice.addonIds];
      const instruction = cleanInstruction(choice.instruction);
      if (instruction) part.instruction = instruction;
      return part;
    });
  const line: CartDealLine = { kind: 'DEAL', item_id: entry.itemId, quantity: entry.quantity, parts, expected_line_total: total };
  if (entry.outsideTime) line.sell_outside_time = true;
  return line;
}

// ---------------------------------------------------------------------------
// Order type fields (3.1, 6.1)
// ---------------------------------------------------------------------------
export const PHONE_PATTERN = /^[+]?[0-9][0-9 -]{5,18}[0-9]$/;
export const CUSTOMER_NAME_MAX = 60;
export const ADDRESS_MAX = 300;
// Control characters are refused by the server (6.1).
export const CONTROL = /[\u0000-\u001f\u007f]/;

export interface CustomerFields {
  /** Dine-in: the table, optional ('' = none: the order gets the day's token, Mahir 1.4 D-1, D-2). */
  tableId: string;
  /** Mahir 1.4 (D-3): dine-in only, optional: the waiter ('' = none). */
  waiterId?: string;
  /** Mahir 1.4 (D-5): dine-in only, optional: covers as typed ('' = none; a whole number 1 … 99). */
  covers?: string;
  name: string;
  phone: string;
  address: string;
  /** POS-4 (pos-4-contract 14.2): the delivery area (delivery-like types only, required there). */
  areaId?: string;
  /** Mahir 1.2: the saved customer picked at the Counter (required for delivery-like types); name and phone then come from the record. */
  customerId?: string;
  /** Mahir 1.2: the saved address chosen in the address select (its text and area fill `address` and `areaId`). */
  addressId?: string;
  /** Mahir 1.3 (D-9): Reference / Token / Car no., any type; required for Car Service. */
  reference?: string;
}

export type CustomerErrors = Partial<Record<keyof CustomerFields, string>>;

/** CRM-6 (design "Dine-in" C): a dine-in order has a name and phone only with a picked customer. */
export const CUSTOMER_NOT_PICKED = 'Is number ka customer chuna nahi gaya';

export function validateCustomer(type: OrderType, fields: CustomerFields): CustomerErrors {
  const errors: CustomerErrors = {};
  const name = fields.name.trim();
  const phone = fields.phone.trim();
  const address = fields.address.trim();
  // Mahir 1.3 (D-7, D-9): one line of at most 30 characters; Car Service needs the car number.
  const reference = (fields.reference ?? '').trim();
  if (reference === '' && type === 'CAR_SERVICE') errors.reference = 'Car no. likhein.';
  else if (reference.length > ORDER_REFERENCE_MAX) errors.reference = `Use at most ${ORDER_REFERENCE_MAX} characters.`;
  else if (CONTROL.test(reference)) errors.reference = 'Use plain text only (one line).';
  if (type === 'DINE_IN') {
    // Mahir 1.4 (D-1, D-5): the table and waiter are optional; covers, when typed, a whole number 1 … 99.
    if (coversValue(fields.covers ?? '') === undefined) errors.covers = COVERS_RANGE_MESSAGE;
    // CRM-6 (R-1, design C): the customer is optional, but a typed number or name is never dropped silently.
    if (!fields.customerId && (name !== '' || phone !== '')) errors.customerId = CUSTOMER_NOT_PICKED;
    return errors;
  }
  // Mahir 1.2 (contract 6.6, PKQ-44): every delivery order is linked to a saved customer; a picked customer's name and phone are the record's.
  if (isDeliveryLike(type) && !fields.customerId) errors.customerId = 'Customer chunein ya add karein.';
  if (!fields.customerId) {
    if (name.length > CUSTOMER_NAME_MAX) errors.name = `Use at most ${CUSTOMER_NAME_MAX} characters.`;
    else if (CONTROL.test(name)) errors.name = 'Use plain text only.';
    if (phone !== '' && !PHONE_PATTERN.test(phone)) errors.phone = 'Enter a phone number like 0300 1234567 (digits, spaces or dashes).';
  }
  if (isDeliveryLike(type)) {
    if (!fields.areaId) errors.areaId = 'Choose the delivery area.';
    if (address === '') errors.address = 'Enter the delivery address.';
    else if (address.length > ADDRESS_MAX) errors.address = `Use at most ${ADDRESS_MAX} characters.`;
    else if (CONTROL.test(address)) errors.address = 'Use plain text only (one line).';
  }
  return errors;
}

/**
 * Mahir 1.4 (D-5): the covers box as sent — null when empty, the number when a whole number 1 … 99,
 * undefined when it is not one (the box shows COVERS_RANGE_MESSAGE).
 */
export function coversValue(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  if (!/^[0-9]{1,2}$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return value >= COVERS_MIN && value <= COVERS_MAX ? value : undefined;
}

/** Instruction text check (≤ 140 characters, plain text). */
export function instructionError(text: string): string | null {
  if (text.trim().length > INSTRUCTION_MAX_LENGTH) return `Use at most ${INSTRUCTION_MAX_LENGTH} characters.`;
  if (CONTROL.test(text)) return 'Use plain text only (one line).';
  return null;
}

/**
 * Mahir 1.5 (contract F-4, D-4): the parts of a remark ("Kam mirch, No onion" → two parts), split on commas,
 * trimmed; empty parts dropped.
 */
function remarkParts(text: string): string[] {
  return text
    .split(',')
    .map(part => part.trim())
    .filter(part => part !== '');
}

/** Mahir 1.5 (F-3): a ready-note button is "on" when its text is one of the remark's parts (trimmed, any case). */
export function remarkHasNote(text: string, noteText: string): boolean {
  const note = noteText.trim().toLocaleLowerCase();
  return note !== '' && remarkParts(text).some(part => part.toLocaleLowerCase() === note);
}

/**
 * Mahir 1.5 (F-4): one tap on a ready note. When the note is a part of the remark (trimmed, any case) it is
 * removed; otherwise its text is appended after ", ". The note text is copied, never linked (D-4). A remark is
 * never longer than 140 characters: an append that would pass it is refused with the Roman Urdu message.
 */
export function toggleReadyNote(text: string, noteText: string): { text: string } | { error: string } {
  const note = noteText.trim();
  if (remarkHasNote(text, note)) {
    const lower = note.toLocaleLowerCase();
    return { text: remarkParts(text).filter(part => part.toLocaleLowerCase() !== lower).join(', ') };
  }
  const current = text.trim().replace(/,\s*$/, '');
  const next = current === '' ? note : `${current}, ${note}`;
  if (next.length > INSTRUCTION_MAX_LENGTH) return { error: REMARK_TOO_LONG };
  return { text: next };
}
