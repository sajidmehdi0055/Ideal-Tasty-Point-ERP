import { formatTime } from '../../../lib/format';
import { HOLD_TEXT } from '../messages';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import type { DraftLine, DraftSnapshot, HistoryOrderLine, HoldDraftBody, Money, PosDraft } from '../types';
import { coversValue, describeEntry, extraKey, menuPrices, type CartEntry, type CustomerFields, type MenuIndex } from './cart';
import type { CartRemarks } from './RemarksDialog';

/**
 * Mahir 1.6 "Hold / Draft orders" (docs/engineering/mahir-1.6-hold-drafts-contract.md F-4): pure helpers
 * between the Counter's cart and a held order. A held order keeps the cart's fields of D-7 (never a discount, a
 * delivery charge change or a payment) and its lines in the `HistoryOrderLine` shape, so resuming goes through the
 * 1.2 "Dobara order" code (`repeat-order.ts`) at today's prices. Names and prices inside a held order are what the
 * Counter showed at hold: only to name left-out items and mark changed prices, never an amount (D-13).
 */

/** The cart state a hold body is built from: the same state `createBody()` in PosPage reads. */
export interface HoldCartState {
  counterId: string;
  orderType: OrderType;
  customer: CustomerFields;
  remarks: CartRemarks;
}

function text(value: string | undefined | null): string | null {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
}

function idOrNull(value: string | undefined | null): string | null {
  return value ? value : null;
}

function priceOf(key: string, entry: CartEntry, index: MenuIndex): Money {
  return menuPrices(index)(key) ?? entry.seen[key] ?? '0.00';
}

function addonsOf(ids: readonly string[], entry: CartEntry, index: MenuIndex): DraftLine['addons'] {
  return ids.map(id => ({ addon_id: id, name: index.addons.get(id)?.name ?? 'Add-on', unit_price: priceOf(`addon:${id}`, entry, index) }));
}

/** One cart entry as held lines: an ITEM line, or a DEAL line with its DEAL_PART lines right after it. */
function linesOf(entry: CartEntry, index: MenuIndex): DraftLine[] {
  const view = describeEntry(entry, index);
  if (entry.kind === 'ITEM') {
    return [
      {
        line_kind: 'ITEM',
        menu_item_id: entry.itemId,
        menu_item_size_id: entry.sizeId,
        deal_part_id: null,
        item_name: view.name,
        size_name: index.sizes.get(entry.sizeId)?.size.name ?? null,
        quantity: entry.quantity,
        unit_price: priceOf(`size:${entry.sizeId}`, entry, index),
        addons: addonsOf(entry.addonIds, entry, index),
        instruction: text(entry.instruction),
      },
    ];
  }
  const deal = index.items.get(entry.itemId);
  const lines: DraftLine[] = [
    {
      line_kind: 'DEAL',
      menu_item_id: entry.itemId,
      menu_item_size_id: null,
      deal_part_id: null,
      item_name: view.name,
      size_name: null,
      quantity: entry.quantity,
      unit_price: priceOf(`deal:${entry.itemId}`, entry, index),
      addons: [],
      instruction: null,
    },
  ];
  for (const part of entry.parts) {
    if (part.quantity <= 0) continue;
    const option = deal?.deal_parts?.find(candidate => candidate.id === part.partId)?.options.find(candidate => candidate.size_id === part.sizeId);
    const found = index.sizes.get(part.sizeId);
    lines.push({
      line_kind: 'DEAL_PART',
      menu_item_id: option?.item_id ?? found?.item.id ?? entry.itemId,
      menu_item_size_id: part.sizeId,
      deal_part_id: part.partId,
      item_name: option ? option.item_name : (found?.item.name ?? view.name),
      size_name: option ? option.size_name : (found?.size.name ?? null),
      quantity: part.quantity,
      // Mahir 3.2 (D-4): the option's extra amount (informational in a draft, D-13).
      unit_price: priceOf(extraKey(part), entry, index),
      addons: addonsOf(part.addonIds, entry, index),
      instruction: text(part.instruction),
    });
  }
  return lines;
}

/** F-4: the `POST /api/pos/drafts` body of the cart (D-7). */
export function toHoldBody(state: HoldCartState, entries: readonly CartEntry[], index: MenuIndex): HoldDraftBody {
  const { customer } = state;
  return {
    pos_counter_id: state.counterId,
    order_type: state.orderType,
    customer_id: idOrNull(customer.customerId),
    customer_name: text(customer.name),
    customer_phone: text(customer.phone),
    delivery_address_id: idOrNull(customer.addressId),
    delivery_address: text(customer.address),
    delivery_area_id: idOrNull(customer.areaId),
    pos_table_id: idOrNull(customer.tableId),
    waiter_id: idOrNull(customer.waiterId),
    covers: coversValue(customer.covers ?? '') ?? null,
    order_reference: text(customer.reference),
    kitchen_remark: text(state.remarks.kitchen),
    bill_remark: text(state.remarks.bill),
    lines: entries.flatMap(entry => linesOf(entry, index)),
  };
}

/** F-4: a held order's lines for `repeatOrder()` (no line ids: deal parts follow their deal; a DEAL's size is ''). */
export function draftLines(draft: Pick<PosDraft, 'snapshot'>): HistoryOrderLine[] {
  return draft.snapshot.lines.map(line => ({
    line_kind: line.line_kind,
    menu_item_id: line.menu_item_id,
    menu_item_size_id: line.menu_item_size_id ?? '',
    deal_part_id: line.deal_part_id,
    parent_line_id: null,
    item_name: line.item_name,
    size_name: line.size_name,
    quantity: line.quantity,
    unit_price: line.unit_price,
    addons: line.addons.map(addon => ({ ...addon })),
    instruction: line.instruction,
  }));
}

/**
 * 7.4: the cart fields of a held order. The saved customer id is returned apart (`customerId`): the Counter reads
 * the customer again before it is used (gone or off → dropped; the name and phone stay). Car Service comes back
 * only while it is switched on, else Takeaway (as "Dobara order").
 */
export function draftCartFields(
  snapshot: DraftSnapshot,
  carServiceEnabled: boolean,
): { orderType: OrderType; customer: CustomerFields; customerId: string | null; remarks: CartRemarks } {
  const orderType: OrderType = snapshot.order_type === 'CAR_SERVICE' && !carServiceEnabled ? 'TAKEAWAY' : snapshot.order_type;
  return {
    orderType,
    customer: {
      tableId: snapshot.pos_table_id ?? '',
      waiterId: snapshot.waiter_id ?? '',
      covers: snapshot.covers === null || snapshot.covers === undefined ? '' : String(snapshot.covers),
      name: snapshot.customer_name ?? '',
      phone: snapshot.customer_phone ?? '',
      address: snapshot.delivery_address ?? '',
      areaId: snapshot.delivery_area_id ?? '',
      customerId: '',
      addressId: snapshot.delivery_address_id ?? '',
      reference: snapshot.order_reference ?? '',
    },
    customerId: snapshot.customer_id,
    remarks: { kitchen: snapshot.kitchen_remark ?? '', bill: snapshot.bill_remark ?? '' },
  };
}

/** D-11: "customer name or Walk-in (or the table) · order type · hh:mm" — a held order has no number. CRM-6 (PKQ-372): a dine-in order with both shows "table · customer name". */
export function draftTitle(draft: PosDraft, tables: readonly { id: string; name: string }[] = []): string {
  const snapshot = draft.snapshot;
  const table = snapshot.order_type === 'DINE_IN' && snapshot.pos_table_id ? tables.find(entry => entry.id === snapshot.pos_table_id)?.name : undefined;
  const who = [table, text(snapshot.customer_name)].filter(Boolean).join(' · ') || HOLD_TEXT.walkIn;
  return `${who} · ${ORDER_TYPE_LABELS[snapshot.order_type]} · ${formatTime(draft.created_at)}`;
}

/** 7.3: the items in one line, "Zinger Burger ×2, Pepsi (Regular)" (deal parts are inside their deal). */
export function draftItems(draft: Pick<PosDraft, 'snapshot'>): string {
  return draft.snapshot.lines
    .filter(line => line.line_kind !== 'DEAL_PART')
    .map(line => `${line.item_name}${line.size_name ? ` (${line.size_name})` : ''}${line.quantity > 1 ? ` ×${line.quantity}` : ''}`)
    .join(', ');
}

