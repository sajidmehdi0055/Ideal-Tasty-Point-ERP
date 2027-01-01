import { useState, type CSSProperties, type ReactNode } from 'react';
import { Badge, Button, FormField, Input, Select } from '../../../design-system/components';
import { ClockIcon, XIcon } from '../../../design-system/icons';
import { formatMoney, formatRs, paisaOf, taxLineText, type BillFigures } from '../money';
import { COUNTER_ORDER_TYPES, isDeliveryLike, offeredOrderTypes, ORDER_REFERENCE_MAX, ORDER_TYPE_COLOURS, orderHandle, paysFirst } from '../order-types';
import type { CounterCustomer, CustomerAddress, CustomerRow, DeliveryArea, HistoryOrder, Money, OrderType, PosOrder, RiderRow } from '../types';
import { addressCartFields, addressOption, AddressPopup } from './AddressPopup';
import { AllergyPreferenceDialog, CareLink, CustomerCareStrip, OrderCustomerBox, UnpickedCustomer, type OrderCustomer } from './CustomerCare';
import { CustomerHistoryPopup, CustomerStatsRow } from './CustomerHistory';
import { CustomerQuickAdd, CustomerSearch, looksLikePhone } from './CustomerQuickAdd';
import { ADDRESS_MAX, ENTRY_PROBLEM_TEXT, LINE_QUANTITY_MAX, type CustomerErrors, type CustomerFields, type EntryView } from './cart';
import { APPROVER_TEXT, BANK_TEXT, CUSTOMER_DELIVERY_TEXT, HOLD_TEXT, PLACE_TEXT, REMARKS_TEXT } from '../messages';
import { NO_BLACKLIST_RULE, type BlacklistRule } from './send-utils';
import { GroupPriceMark, ORDER_TYPE_LABELS, orderLabel, Stepper, Urdu } from './shared';

export type CartMode = { kind: 'NEW' } | { kind: 'ADD'; order: PosOrder };

/** POS-4 (pos-4-contract 14.2, 14.2a): the delivery line of a new delivery order. */
export interface CartDelivery {
  areas: DeliveryArea[];
  area: DeliveryArea | null;
  charge: Money; // the area's charge, or the cashier's changed one
  changed: boolean;
  /** "Change delivery charge" (absent without `pos.delivery.charge.edit`). */
  onChangeCharge: (() => void) | null;
  /** Mahir 1.11 (F-7, D-10): the optional "Rider tay" select (absent without `pos.delivery.handover`); '' = none. */
  plan?: { riders: readonly RiderRow[]; riderId: string; onChange: (riderId: string) => void } | null;
}

/**
 * Mahir 1.2 (mahir-1.2-customer-address-contract.md 6): the saved customer of the
 * new order — search (A1, `customer.view`), "+" quick add and "+ address"
 * (A2 / A4: `pos.order.create` + `customer.view`, Q-1), history and "Dobara order".
 */
export interface CustomerBook {
  picked: CounterCustomer | null;
  canLookup: boolean;
  canAdd: boolean;
  onPick: (customer: CounterCustomer | null) => void;
  /** A new address was saved at the Counter: the caller adds it to the picked customer and selects it. */
  onAddressAdded: (address: CustomerAddress) => void;
  /** "Dobara order" (null while it cannot be used). */
  onRepeat: ((order: HistoryOrder) => void) | null;
  repeatNote: string | null;
  /** CRM-6 (R-7): the allergy and preference were saved at the Counter: the picked customer shows the new texts. */
  onCareSaved?: (customer: CounterCustomer) => void;
}

/**
 * Mahir 1.3 (contract 7.2): the picked Market Delivery customer's credit, read with
 * `GET /api/pos/customers/:id` (the 1.2 Counter customer carries no credit fields).
 */
export type MarketCredit = { status: 'loading' } | { status: 'live'; customer: CustomerRow } | { status: 'error'; message: string };

/** The Market Delivery customer may take the bill on credit (active and credit-allowed, D-3). */
export function creditUsable(customer: CustomerRow): boolean {
  return customer.active && customer.credit_allowed;
}

/** Mahir 1.4 (D-6): the waiter and covers of the open dine-in order, changed with "Add items" (prefilled from the order). */
export interface AddExtras {
  waiterId: string;
  covers: string;
  onChange: (change: Partial<Pick<CustomerFields, 'waiterId' | 'covers'>>) => void;
  errors: Pick<CustomerErrors, 'waiterId' | 'covers'>;
  /** CRM-6 (R-2): the dine-in order's customer, set, changed or removed here (absent: not offered). */
  customer?: OrderCustomer | null;
}

/** Mahir 1.4 (D-2, F-5): the new dine-in cart's handle — "Table T4", or "Dine-in · Token" without a table (it gets the day's token). */
export function dineInCartLabel(tableName: string | null | undefined): string {
  return tableName ? orderHandle({ order_type: 'DINE_IN', token_no: null, table_name: tableName }) : 'Dine-in · Token';
}

/** Above this many areas the picker gets a search field (14.2). */
export const AREA_SEARCH_FROM = 12;

/** Design sizes of the two button rows (approved Counter design, PKQ-87). */
const ROW1 = 'pos-3d h-auto! min-h-8 whitespace-nowrap rounded-control px-2! text-[13px]! font-bold! disabled:opacity-50';
const SEND_BASE = 'pos-3d h-auto! min-h-[38px] whitespace-nowrap rounded-control! px-2! text-[13px]! font-extrabold! leading-tight disabled:opacity-50';
const SEND_SOLID = `${SEND_BASE} bg-pos-pay! text-white! hover:opacity-90`;
const SEND_OUTLINE = `${SEND_BASE} border-2 border-pos-pay text-success-700!`;
/** Mahir 1.7 (F-5): the Send & Print / Cash & Send row above Send — row-1 height, so the 1366 × 768 cart keeps every button visible. */
const PLACE_BASE = 'pos-3d h-auto! min-h-8 gap-x-1.5! whitespace-nowrap rounded-control! border-2 px-2! text-[13px]! font-extrabold! leading-tight disabled:opacity-50';
const PRINT_OUTLINE = `${PLACE_BASE} border-info-700 text-info-700!`;
const CASH_OUTLINE = `${PLACE_BASE} border-pos-pay text-success-700!`;
const KEY_HINT = 'text-[10.5px] font-semibold opacity-80';

/** UI Counter 3: size of a field inside a `.pos-inline-field` box (the box itself is 40 px). */
const INLINE_FIELD = 'h-[38px]! text-[14px]!';

/** UI Counter 3: the short name shown inside a `.pos-inline-field` box (the field's full label stays its accessible name). */
function inlineLabel(text: string): CSSProperties {
  return { '--pos-inline-label': `"${text}"` } as CSSProperties;
}

/** The top row's unlabelled parts start under the label line of the labelled ones (Reference, Order type). */
const TOP_ROW_PAD = 'pt-[22px]';

/** Size of the cart's fields (UI Counter 1: 40 px, 15 px text). */
const FIELD = 'h-10! text-[15px]!';

/**
 * The cart's middle part (customer details, notice, lines) between the fixed top row and the fixed totals and buttons.
 * On wide screens the cart is bounded, so GRAND TOTAL and the buttons always stay visible: the lines give up height
 * first (shrink-[1000]) and scroll inside it; only below their minimum height (one line, xl:min-h-18) do the customer
 * details give up height too and scroll on their own. The customer search (with its drop-down list) stays outside,
 * so the list is never clipped. The -mx-1 px-1 pairs leave room for the focus rings.
 */
const CART_MIDDLE = '-mx-1 flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1';
const CART_DETAILS = '-mx-1 flex min-h-0 flex-col gap-2 overflow-y-auto px-1';
const CART_LINES = 'flex min-h-[160px] flex-1 shrink-[1000] flex-col overflow-y-auto xl:min-h-18';

/**
 * Right side of the Counter (docs/engineering/pos-2-contract.md 11.2): the
 * cart — name, size, add-ons, instruction, quantity stepper, line total,
 * remove ✕ (free before Send, R-37) — the order type (Takeaway default ·
 * Dine-in with an optional table, waiter and covers (Mahir 1.4) · Delivery with
 * name, phone, address) and Send.
 * Lines the menu no longer offers are red and block Send. Mahir slice 1.1
 * (mahir-1.1-counter-layout-contract.md): the approved design's layout — a
 * compact top row with a coloured order type select, the discount / subtotal
 * row, the GRAND TOTAL bar and two button rows (Remarks, Discount, Clear; Send,
 * Pay & Send). Mahir 1.5 (F-5): Remarks opens the order's kitchen / bill
 * remarks; a dot on it and one muted line each when set. Mahir 1.6 (F-7): Hold
 * order in the first row. Pay in Bank comes in a later slice.
 */
export function CartPanel({
  views,
  serverBlocked,
  total,
  mode,
  orderType,
  onOrderType,
  tables,
  waiters = [],
  addExtras = null,
  customer,
  onCustomer,
  customerErrors,
  onQuantity,
  onRemove,
  onEdit,
  onSellOutside = null,
  onSend,
  onCancelAdd,
  sending,
  sendBlocked,
  failure,
  onRetry,
  onClear,
  bill,
  payAndSend,
  delivery = null,
  discount = null,
  customerBook,
  notice = null,
  carServiceEnabled = false,
  marketCredit = null,
  remarks = null,
  hold = null,
  sendAndPrint = null,
  quickCash = null,
  payInBank = null,
  blacklist = NO_BLACKLIST_RULE,
}: {
  views: EntryView[];
  /** Lines the server refused at the last Send (409 ITEM_NOT_AVAILABLE / DEAL_CHOICE_INVALID): entry key → text. */
  serverBlocked: ReadonlyMap<string, string>;
  total: string;
  mode: CartMode;
  orderType: OrderType;
  onOrderType: (type: OrderType) => void;
  tables: { id: string; name: string }[];
  /** Mahir 1.4 (5.1): the active waiters (start data). */
  waiters?: { id: string; name: string }[];
  /** Mahir 1.4 (D-6): adding to a dine-in order: its waiter and covers (null otherwise). */
  addExtras?: AddExtras | null;
  customer: CustomerFields;
  onCustomer: (change: Partial<CustomerFields>) => void;
  customerErrors: CustomerErrors;
  onQuantity: (key: string, quantity: number) => void;
  onRemove: (key: string) => void;
  onEdit: (key: string) => void;
  /** Mahir 3.4 (D-6): a holder of `menu.availability` sells a line marked outside its time anyway (null without it). */
  onSellOutside?: ((key: string) => void) | null;
  onSend: () => void;
  onCancelAdd: () => void;
  sending: boolean;
  /** Why Send cannot be pressed now (null = it can). */
  sendBlocked: string | null;
  /** The last send did not reach the server (network error, timeout, 5xx): Retry sends the same body with the same key. */
  failure: string | null;
  onRetry: () => void;
  /** Clear (Mahir slice 1.1): empties the cart before it is sent (nothing reaches the server). */
  onClear: () => void;
  /** POS-3 13.3: the bill total with the tax line when tax is on (money.ts, 5.1). */
  bill?: BillFigures | null;
  /** POS-3 13.3: Pay & Send next to Quick Order — "Send (udhaar)" on Market Delivery (absent without `pos.payment.take`). */
  payAndSend?: { blocked: string | null; onClick: () => void } | null;
  /** POS-4: the delivery areas and the chosen area's charge (new orders only). */
  delivery?: CartDelivery | null;
  /**
   * POS-5 (5.2, 14.1): the order discount of a new order, for a holder of `pos.discount.approve` or (Mahir 1.8 D-3,
   * F-3) of `pos.discount.request` (absent otherwise). `approvalNeeded`: a Cashier's discount, approved at Send / Pay.
   */
  discount?: { amount: string | null; label: string | null; onEdit: () => void; approvalNeeded?: boolean } | null;
  /** Mahir 1.2: the saved customer, search, quick add, addresses and history. */
  customerBook: CustomerBook;
  /** A notice on the cart (e.g. what "Dobara order" left out), until dismissed. */
  notice?: { text: string; onDismiss: () => void } | null;
  /** Mahir 1.3 (D-8): Car Service is offered in the order type select. */
  carServiceEnabled?: boolean;
  /** Mahir 1.3 (7.2): the Market Delivery customer's credit (null: no customer picked or another type). */
  marketCredit?: MarketCredit | null;
  /** Mahir 1.5 (F-5, F-7): the order remarks — the cart's, or the sent order's while adding (read-only) — and the Remarks button. */
  remarks?: { kitchen: string; bill: string; onOpen: () => void; /** CRM-6 (R-5): "Lagayein" writes the new order's kitchen remark (absent while adding). */ onKitchen?: (kitchen: string, applied: string) => void } | null;
  /** Mahir 1.6 (F-7, D-6): "Hold order" — puts the new order's cart on hold (absent without `pos.order.create`; hidden while adding). */
  hold?: { onClick: () => void; busy: boolean } | null;
  /** Mahir 1.7 (F-5, D-2, D-5, D-6): "Send & Print" — the same send, then the unpaid bill prints (absent while adding and on Market Delivery). */
  sendAndPrint?: { onClick: () => void } | null;
  /** Mahir 1.7 (F-5, D-7): "Cash & Send" — Pay & Send with the whole bill in exact cash (absent without `pos.payment.take` or on a send-first type). */
  quickCash?: { blocked: string | null; onClick: () => void } | null;
  /**
   * Mahir 1.9 (F-4, D-4): "Pay in Bank" — Pay & Send with the whole bill in one bank (absent without `pos.payment.take`,
   * on Market Delivery and while adding). `blocked`: no shift, or no active bank.
   */
  payInBank?: { blocked: string | null; onClick: () => void } | null;
  /** Mahir 1.11 (F-7; PENDING PKQ-62): the picked blacklisted customer's rules (blacklistRule). */
  blacklist?: BlacklistRule;
}) {
  const adding = mode.kind === 'ADD';
  // Mahir 1.3 (D-4, 7.2): a Market Delivery bill is paid only on the customer's credit: its pay button is "Send (udhaar)".
  const creditOnly = !adding && orderType === 'MARKET_DELIVERY';
  const offerPay = !adding && payAndSend !== null && payAndSend !== undefined;
  // DEFAULT R-43 (O-2): takeaway (and Car Service, contract F-2) pays first; dine-in, delivery and Market Delivery send first.
  const payFirst = offerPay && paysFirst(orderType);
  // PKQ-113 (contract 13, Q-1): the unpaid send is "Quick Order" on every order type.
  // CRM-6 (R-2, board "Later" B): a dine-in order's customer is saved without a new line: the button reads "Save".
  const orderCustomer = adding && mode.order.order_type === 'DINE_IN' ? (addExtras?.customer ?? null) : null;
  const saveOnly = orderCustomer !== null && views.length === 0;
  const sendLabel = saveOnly ? 'Save' : adding ? 'Send added items' : PLACE_TEXT.quickOrder;
  const sendDisabled = views.length === 0 || sendBlocked !== null || failure !== null;
  const payDisabled = sendDisabled || (payAndSend?.blocked ?? null) !== null;
  // Mahir 1.11 (F-7, D-3, D-4): a blacklisted customer's delivery is sent only paid; Market Delivery is closed to him.
  const unpaidBlocked = adding ? null : blacklist.unpaidSend;
  const blacklistNote = adding ? null : (unpaidBlocked ?? (orderType === 'MARKET_DELIVERY' ? blacklist.marketDelivery : null));
  // Mahir 1.7 (F-5): Send & Print wherever Send is offered for a new order (not Market Delivery); Cash & Send only on the pay-first types.
  const offerPrint = !adding && !creditOnly && sendAndPrint !== null;
  const offerCash = payFirst && quickCash !== null;
  const cashBlocked = offerCash ? (quickCash?.blocked ?? null) : null;
  // Mahir 1.9 (F-4): Pay in Bank wherever Pay & Send is offered for a new order, except Market Delivery.
  const offerBank = offerPay && !creditOnly && payInBank !== null;
  const bankBlocked = offerBank ? (payInBank?.blocked ?? null) : null;
  const tax = !adding && bill?.tax ? taxLineText(bill.tax) : null;
  // POS-4 14.2: "Delivery charge (Gulberg) Rs 150" under the items (in the tax base, money.ts).
  const deliveryLine = !adding && isDeliveryLike(orderType) && delivery?.area ? delivery : null;
  const discountLine = !adding && discount?.amount ? discount : null;
  const kitchenRemark = remarks?.kitchen.trim() ?? '';
  const billRemark = remarks?.bill.trim() ?? '';
  const remarksSet = kitchenRemark !== '' || billRemark !== '';
  const customerEntered = Object.values(customer).some(value => typeof value === 'string' && value.trim() !== '') || (!adding && remarksSet);
  const shownTotal = !adding && bill && (tax || deliveryLine || discountLine) ? bill.total : total;
  // Notice and lines: the scrolling middle of the cart (CART_MIDDLE).
  const middle = (
    <>
      {notice ? (
        <div role="status" className="flex items-start gap-2 rounded-control bg-warning-50 px-3 py-2 text-[13px] font-medium text-warning-700" data-testid="cart-notice">
          <span className="min-w-0 flex-1">{notice.text}</span>
          <button type="button" onClick={notice.onDismiss} aria-label="Notice band karein" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-control hover:bg-canvas-hover">
            <XIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      <div className={CART_LINES} data-testid="cart-lines">
        {views.length === 0 ? (
          <p className="m-auto p-4 text-center text-[18px] text-ink-secondary">Abhi koi item nahi: item search kar ke add karein</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line" aria-label="Cart lines">
            {views.map(view => (
              <CartLineRow
                key={view.entry.key}
                view={view}
                serverProblem={serverBlocked.get(view.entry.key) ?? null}
                onQuantity={quantity => onQuantity(view.entry.key, quantity)}
                onRemove={() => onRemove(view.entry.key)}
                onEdit={() => onEdit(view.entry.key)}
                onSellOutside={onSellOutside ? () => onSellOutside(view.entry.key) : null}
              />
            ))}
          </ul>
        )}
      </div>
    </>
  );
  return (
    // Wide screens (UI Counter 1): sticky and as tall as the window under the thin header, beside the Register bar, the menu
    // and the status bar (PosPage), so GRAND TOTAL and every button stay visible while the lines scroll.
    <aside
      aria-label="Cart"
      className="flex min-h-0 flex-col gap-1.5 rounded-card border border-line bg-canvas p-3.5 shadow-card xl:sticky xl:top-[58px] xl:h-[calc(100vh-70px)] xl:self-start"
    >
      {adding ? (
        <>
          <div className="flex items-center justify-between gap-2 rounded-control bg-info-50 px-3 py-2 text-[13.5px] font-semibold text-info-700" role="status">
            <span>Adding to {orderLabel(mode.order)}</span>
            <Button size="xs" variant="secondary" onClick={onCancelAdd}>
              New order instead
            </Button>
          </div>
          {orderCustomer ? <OrderCustomerBox box={orderCustomer} canLookup={customerBook.canLookup} canAdd={customerBook.canAdd} areas={delivery?.areas ?? []} /> : null}
          {addExtras && mode.order.order_type === 'DINE_IN' ? (
            <DineInRow
              waiters={withCurrentWaiter(waiters, mode.order)}
              tables={tables}
              waiterId={addExtras.waiterId}
              tableId=""
              fixedTable={mode.order.table_name ?? orderHandle(mode.order)}
              covers={addExtras.covers}
              onChange={addExtras.onChange}
              errors={addExtras.errors}
            />
          ) : null}
          <div className={CART_MIDDLE}>{middle}</div>
        </>
      ) : (
        <OrderTypeFields
          orderType={orderType}
          onOrderType={onOrderType}
          carServiceEnabled={carServiceEnabled}
          marketCredit={marketCredit}
          tables={tables}
          waiters={waiters}
          customer={customer}
          onCustomer={onCustomer}
          errors={customerErrors}
          delivery={delivery}
          book={customerBook}
          blacklist={blacklist}
          kitchenRemark={remarks?.kitchen ?? ''}
          onKitchenRemark={remarks?.onKitchen ?? null}
        >
          {middle}
        </OrderTypeFields>
      )}

      <div className="flex shrink-0 flex-col gap-1.5">
        {deliveryLine?.area ? (
          <div className="flex items-center justify-between gap-2 text-[14px] text-ink-secondary" data-testid="cart-delivery">
            <span className="min-w-0">
              Delivery charge{deliveryLine.changed ? ' (changed)' : ''} ({deliveryLine.area.name})
              {deliveryLine.onChangeCharge ? (
                <button
                  type="button"
                  onClick={deliveryLine.onChangeCharge}
                  className="ml-2 inline-flex min-h-8 items-center rounded-control text-[12.5px] font-semibold text-action underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  Change delivery charge
                </button>
              ) : null}
            </span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">{formatRs(deliveryLine.charge)}</span>
          </div>
        ) : null}
        {!adding ? (
          // Mahir slice 1.1 Must 6: the discount already given to this cart (read-only; given through the Discount button) and the subtotal.
          <div className="flex flex-wrap items-center gap-3 rounded-[10px] bg-canvas-hover px-3.5 py-1.5 text-[12.5px] font-bold tracking-[.04em] text-ink-secondary">
            <span className="flex items-baseline gap-2" data-testid="cart-discount">
              <span>DISCOUNT{discountLine?.label ? ` ${discountLine.label}` : ''} (RS):</span>
              <span className="text-[15px] text-ink tabular-nums">{discountLine ? `−${formatMoney(discountLine.amount ?? '0.00')}` : '0'}</span>
              {discountLine?.approvalNeeded ? (
                <Badge tone="warning" dot className="self-center tracking-normal">
                  <span data-testid="cart-discount-approval">{APPROVER_TEXT.cartBadge}</span>
                </Badge>
              ) : null}
            </span>
            <span className="flex min-w-0 flex-1 items-baseline justify-between gap-2 border-l border-line-strong pl-3.5">
              <span>SUB TOTAL</span>
              <span className="text-[16px] text-ink tabular-nums" data-testid="cart-subtotal">
                {formatMoney(total)}
              </span>
            </span>
          </div>
        ) : null}
        {tax && bill?.tax?.mode === 'EXCLUSIVE' ? (
          <p className="flex items-baseline justify-between px-1 text-[13px] text-ink-secondary" data-testid="cart-tax">
            <span>{tax.label}</span>
            <span className="tabular-nums">{tax.amount}</span>
          </p>
        ) : null}
        <p className="flex items-center justify-between rounded-[10px] bg-canvas-hover px-3.5 py-1.5 text-[20px] font-extrabold text-ink">
          <span>{adding ? 'Added items' : 'GRAND TOTAL'}</span>
          <span className="tabular-nums" data-testid="cart-total">
            {formatMoney(shownTotal)}
          </span>
        </p>
        {tax && bill?.tax?.mode === 'INCLUSIVE' ? (
          <p className="flex items-baseline justify-between px-1 text-[12.5px] text-ink-secondary" data-testid="cart-tax">
            <span>{tax.label}</span>
            <span className="tabular-nums">{tax.amount}</span>
          </p>
        ) : null}
        {failure ? (
          <div role="alert" className="flex flex-col gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-[13px] text-danger-700">
            <span>{failure}</span>
            <Button variant="danger" onClick={onRetry} loading={sending}>
              Retry sending
            </Button>
          </div>
        ) : null}
        {sendBlocked && views.length > 0 && !failure ? (
          <p className="text-[12.5px] font-medium text-warning-700" data-testid="send-blocked">
            {sendBlocked}
          </p>
        ) : null}
        {offerPay && payAndSend?.blocked && views.length > 0 && !sendBlocked && !failure ? (
          <p className="text-[12.5px] font-medium text-warning-700" data-testid="pay-blocked-hint">
            {payAndSend.blocked}
          </p>
        ) : null}
        {cashBlocked && !payAndSend?.blocked && views.length > 0 && !sendBlocked && !failure ? (
          <p className="text-[12.5px] font-medium text-warning-700" data-testid="cash-blocked-hint">
            {cashBlocked}
          </p>
        ) : null}
        {bankBlocked && !payAndSend?.blocked && views.length > 0 && !sendBlocked && !failure ? (
          <p className="text-[12.5px] font-medium text-warning-700" data-testid="bank-blocked-hint">
            {bankBlocked}
          </p>
        ) : null}
        {remarksSet ? (
          // Mahir 1.5 (F-5): the set remarks, one muted line each.
          <div className="flex flex-col px-1 text-[12.5px] text-ink-secondary" data-testid="cart-remarks">
            {kitchenRemark ? (
              <span className="truncate" title={kitchenRemark} data-testid="cart-remark-kitchen">
                {REMARKS_TEXT.kitchenShort}: {kitchenRemark}
              </span>
            ) : null}
            {billRemark ? (
              <span className="truncate" title={billRemark} data-testid="cart-remark-bill">
                {REMARKS_TEXT.billShort}: {billRemark}
              </span>
            ) : null}
          </div>
        ) : null}
        {/* Mahir slice 1.1 Must 7, row 1: Remarks (Mahir 1.5), Discount (the existing POS-5 flow; only for whom it is offered today) and Clear. */}
        <div className="grid grid-flow-col auto-cols-fr gap-1.5">
          {remarks ? (
            <Button
              variant="ghost"
              onClick={remarks.onOpen}
              disabled={sending}
              aria-label={remarksSet ? `${REMARKS_TEXT.button} (${REMARKS_TEXT.set})` : REMARKS_TEXT.button}
              className={`${ROW1} relative bg-info-50! text-info-700!`}
            >
              {REMARKS_TEXT.button}
              {remarksSet ? (
                <span aria-hidden="true" data-testid="remarks-dot" className="absolute top-1.5 right-1.5 h-2.5 w-2.5 rounded-full bg-info-700" />
              ) : null}
            </Button>
          ) : null}
          {!adding && discount ? (
            <Button variant="ghost" onClick={discount.onEdit} disabled={views.length === 0} className={`${ROW1} bg-pos-discount-bg! text-pos-discount-text!`}>
              Discount
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClear} disabled={sending || failure !== null || (views.length === 0 && (adding || !customerEntered))} className={`${ROW1} bg-danger-50! text-danger-700!`}>
            Clear
          </Button>
          {!adding && hold ? (
            <Button
              variant="ghost"
              onClick={hold.onClick}
              loading={hold.busy}
              disabled={views.length === 0 || sending || failure !== null || hold.busy}
              title={views.length === 0 ? HOLD_TEXT.holdEmpty : undefined}
              className={`${ROW1} border-2 border-warning-700 text-warning-700! font-extrabold!`}
            >
              {HOLD_TEXT.holdButton}
            </Button>
          ) : null}
        </div>
        {blacklistNote ? (
          <p role="note" className="rounded-control bg-danger-50 px-3 py-1.5 text-[13.5px] font-bold text-danger-700" data-testid="blacklist-rule">
            {blacklistNote}
          </p>
        ) : null}
        {offerPrint || offerCash ? (
          // Mahir 1.7 (F-5, approved Counter design): Send & Print (blue) and, on Takeaway / Car Service, Cash & Send (green), above row 2.
          <div className={`grid gap-1.5 ${offerPrint && offerCash ? 'grid-cols-[1fr_1.2fr]' : 'grid-cols-1'}`} data-testid="place-row">
            {offerPrint ? (
              <Button
                variant="ghost"
                onClick={sendAndPrint?.onClick}
                disabled={sendDisabled || sending || unpaidBlocked !== null}
                title={unpaidBlocked ?? undefined}
                className={PRINT_OUTLINE}
                aria-keyshortcuts="Control+Shift+Enter"
              >
                {PLACE_TEXT.sendAndPrint}
                <span aria-hidden="true" className={KEY_HINT}>
                  {PLACE_TEXT.sendAndPrintKeys}
                </span>
              </Button>
            ) : null}
            {offerCash ? (
              <Button
                variant="ghost"
                onClick={quickCash?.onClick}
                disabled={payDisabled || sending || cashBlocked !== null}
                className={CASH_OUTLINE}
                aria-keyshortcuts="F9"
                title={cashBlocked ?? undefined}
              >
                {PLACE_TEXT.cashAndSend}
                <span aria-hidden="true" className={KEY_HINT}>
                  {PLACE_TEXT.cashAndSendKeys}
                </span>
              </Button>
            ) : null}
          </div>
        ) : null}
        {/*
          Row 2: Quick Order (PKQ-113), Pay in Bank (Mahir 1.9 F-4), then Pay & Send (POS-3 13.3) — "Send (udhaar)" on Market
          Delivery (Mahir 1.3). The filled button is the default of the order type (DEFAULT R-43: takeaway pays first; the
          other types send first).
        */}
        <div className={`grid gap-1.5 ${offerBank ? 'grid-cols-[1fr_1fr_1.2fr]' : offerPay ? 'grid-cols-[1fr_1.2fr]' : 'grid-cols-1'}`} data-testid="pay-row">
          <Button
            variant="ghost"
            onClick={saveOnly ? orderCustomer.onSave : onSend}
            loading={sending && !failure}
            disabled={saveOnly ? !orderCustomer.changed || sending || failure !== null : sendDisabled || unpaidBlocked !== null}
            title={unpaidBlocked ?? undefined}
            className={`${payFirst ? SEND_OUTLINE : SEND_SOLID} gap-x-1.5!`}
            aria-keyshortcuts={saveOnly ? undefined : 'Control+Enter'}
          >
            {sendLabel}
            {saveOnly ? null : (
              <span aria-hidden="true" className={KEY_HINT}>
                {PLACE_TEXT.quickOrderKeys}
              </span>
            )}
          </Button>
          {offerBank ? (
            <Button
              variant="ghost"
              onClick={payInBank?.onClick}
              disabled={payDisabled || sending || bankBlocked !== null}
              className={`${SEND_OUTLINE} gap-x-1.5!`}
              aria-keyshortcuts="F8"
              title={bankBlocked ?? undefined}
            >
              {BANK_TEXT.payInBank}
              <span aria-hidden="true" className={KEY_HINT}>
                {BANK_TEXT.payInBankKeys}
              </span>
            </Button>
          ) : null}
          {offerPay ? (
            <Button variant="ghost" onClick={payAndSend.onClick} disabled={payDisabled} className={`${payFirst ? SEND_SOLID : SEND_OUTLINE} text-[15px]!`}>
              {creditOnly ? 'Send (udhaar)' : 'Pay & Send'}
            </Button>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

/** The whole cart line as one text: the tooltip of the one-row line (UI Counter 1). */
function lineTitle(view: EntryView): string {
  return [view.name, ...view.detail, view.addonNames.length > 0 ? `+ ${view.addonNames.join(', ')}` : null, view.instruction ? `“${view.instruction}”` : null]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
}

function CartLineRow({
  view,
  serverProblem,
  onQuantity,
  onRemove,
  onEdit,
  onSellOutside,
}: {
  view: EntryView;
  serverProblem: string | null;
  onQuantity: (quantity: number) => void;
  onRemove: () => void;
  onEdit: () => void;
  onSellOutside: (() => void) | null;
}) {
  const problem = serverProblem ?? (view.problem ? ENTRY_PROBLEM_TEXT[view.problem] : null);
  // Mahir 3.4 (D-6): outside its time (marked here or refused by the server) — sold anyway only with `menu.availability`.
  const outsideTime = problem === ENTRY_PROBLEM_TEXT.OUTSIDE_TIME;
  return (
    <li className={`flex flex-col gap-0.5 py-1 ${problem ? 'rounded-control bg-danger-50 px-2' : ''}`} data-testid={`cart-line-${view.entry.key}`} data-problem={problem ? 'true' : undefined}>
      {/* UI Counter 1: one row — name, then size, add-ons and instruction on the same line (cut with "…"; the full text is the tooltip). */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onEdit}
          title={lineTitle(view)}
          className="flex min-w-0 flex-1 items-baseline gap-x-1.5 overflow-hidden text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          aria-label={`Change ${view.name}`}
        >
          <span className="min-w-0 truncate text-[15px] font-bold text-ink">{view.name}</span>
          <Urdu className="min-w-0 shrink-[2] truncate text-[12px] text-ink-secondary">{view.nameUr}</Urdu>
          {view.detail.map(text => (
            <span key={text} className="min-w-0 shrink-[3] truncate text-[12px] text-ink-secondary">
              {text}
            </span>
          ))}
          {view.addonNames.length > 0 ? <span className="min-w-0 shrink-[3] truncate text-[12px] text-ink-secondary">+ {view.addonNames.join(', ')}</span> : null}
          {view.instruction ? <span className="min-w-0 shrink-[3] truncate text-[12px] font-medium text-warning-700">“{view.instruction}”</span> : null}
          {view.entry.outsideTime ? (
            <span className="inline-flex shrink-0 items-center gap-1 self-center rounded-full bg-warning-50 px-2 text-[11px] font-semibold text-warning-700" data-testid="outside-time-mark">
              <ClockIcon className="h-3 w-3" />
              Time se bahar
            </span>
          ) : null}
          {view.pricedBy ? <GroupPriceMark name={view.pricedBy} className="shrink-0 self-center" /> : null}
        </button>
        <Stepper
          value={view.entry.quantity}
          min={1}
          max={LINE_QUANTITY_MAX}
          onChange={onQuantity}
          label={`Quantity of ${view.name}`}
          disabled={!view.scalable}
          compact
        />
        <span className="w-[66px] shrink-0 text-right text-[15px] font-bold tabular-nums text-ink">{view.total ? formatMoney(view.total) : '—'}</span>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${view.name}`}
          className="flex h-[30px] w-6 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-canvas-hover hover:text-danger-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        >
          <XIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      {!view.scalable ? <span className="text-[11.5px] text-ink-muted">Tap the deal to change it</span> : null}
      {view.priceNote ? (
        <p className="text-[12.5px] font-semibold text-warning-700" data-testid="price-note">
          {view.priceNote}
        </p>
      ) : null}
      {problem ? (
        <p className="text-[12.5px] font-semibold text-danger-700" data-testid="line-problem">
          {problem}
        </p>
      ) : null}
      {outsideTime && onSellOutside ? (
        <Button size="xs" variant="secondary" className="self-start" onClick={onSellOutside}>
          Time se bahar bechein
        </Button>
      ) : null}
    </li>
  );
}

function OrderTypeFields({
  orderType,
  onOrderType,
  carServiceEnabled,
  marketCredit,
  tables,
  waiters,
  customer,
  onCustomer,
  errors,
  delivery,
  book,
  blacklist,
  kitchenRemark,
  onKitchenRemark,
  children,
}: {
  blacklist: BlacklistRule;
  /** CRM-6 (R-5): the new order's kitchen remark, and "Lagayein" writing it (null: not offered). */
  kitchenRemark: string;
  onKitchenRemark: ((kitchen: string, applied: string) => void) | null;
  orderType: OrderType;
  onOrderType: (type: OrderType) => void;
  carServiceEnabled: boolean;
  marketCredit: MarketCredit | null;
  tables: { id: string; name: string }[];
  waiters: { id: string; name: string }[];
  customer: CustomerFields;
  onCustomer: (change: Partial<CustomerFields>) => void;
  errors: CustomerErrors;
  delivery: CartDelivery | null;
  book: CustomerBook;
  /** The notice and the lines, under the customer details in the cart's scrolling middle (CART_MIDDLE). */
  children: ReactNode;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  const [addingAddress, setAddingAddress] = useState(false);
  const [history, setHistory] = useState(false);
  /** CRM-6 (board "Likhna" B): the picked customer's "allergy aur pasand" window. */
  const [care, setCare] = useState(false);
  const picked = book.picked;
  const dineIn = orderType === 'DINE_IN';
  const typed = customer.phone || customer.name;
  // CRM-6 (R-1, board "Dine-in" C): Send met a typed number or name without a picked customer.
  const unpicked = dineIn && !picked && errors.customerId !== undefined && typed.trim() !== '';
  const areas = delivery?.areas ?? [];
  const deliveryLike = isDeliveryLike(orderType);
  const isCar = orderType === 'CAR_SERVICE';
  const square = 'pos-3d flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50';
  // Mahir slice 1.1 Must 4 / 1.2 (design): one compact top row — the table (dine-in), or "+", history and the customer search — and the order type.
  return (
    <>
      {/* UI Counter 1: one top row — the customer ("+" inside the field; History only with a picked customer), the Reference and the order type. */}
      <div className="flex shrink-0 items-start gap-2">
        {/* CRM-6 (R-1): the customer on Dine-in too, optional; the handle stays on the line above the field. */}
          <div className={`${TOP_ROW_PAD} relative flex min-w-0 flex-1 items-start gap-2`}>
            {dineIn ? (
              // Mahir 1.4 (D-1, D-2): the handle the order will get — the table, or the day's token without one.
              <p className="absolute inset-x-0 top-0 truncate text-[15px] leading-[22px] font-extrabold text-ink" data-testid="dine-in-handle">
                {dineInCartLabel(tables.find(table => table.id === customer.tableId)?.name)}
              </p>
            ) : null}
            <CustomerSearch
              text={typed}
              picked={picked}
              canLookup={book.canLookup}
              canAdd={book.canAdd}
              autoAdd={deliveryLike}
              onType={text => onCustomer(looksLikePhone(text) ? { phone: text, name: '' } : { name: text, phone: '' })}
              onPick={book.onPick}
              onClear={() => book.onPick(null)}
              onAdd={setAdding}
              onNew={book.canAdd ? () => setAdding(typed) : null}
              error={dineIn ? undefined : (errors.customerId ?? errors.name ?? errors.phone)}
            />
            {book.canLookup && picked ? (
              <button
                type="button"
                onClick={() => setHistory(true)}
                aria-label="Customer ke pichle orders"
                title="Pichle orders"
                className="pos-3d flex h-10 shrink-0 items-center justify-center rounded-control bg-info-600 px-2 text-[13px] font-bold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              >
                History
              </button>
            ) : null}
          </div>
        <div className="w-[104px] shrink-0">
          <Input
            label={isCar ? 'Car no.' : 'Reference'}
            placeholder={isCar ? 'LEA-1234 (zaroori)' : 'Token / Car no.'}
            title={isCar ? 'Car no. (zaroori), maslan LEA-1234' : 'Reference / Token / Car no.'}
            value={customer.reference ?? ''}
            maxLength={ORDER_REFERENCE_MAX + 5}
            onChange={event => onCustomer({ reference: event.target.value })}
            error={errors.reference}
            required={isCar}
            autoComplete="off"
            data-testid="order-reference"
            className={`${FIELD} px-2! ${isCar && !errors.reference ? 'border-action!' : ''}`}
          />
        </div>
        <OrderTypeSelect value={orderType} onChange={onOrderType} carServiceEnabled={carServiceEnabled} marketBlocked={blacklist.marketDelivery} />
      </div>
      <div className={CART_MIDDLE}>
        <div className={CART_DETAILS} data-testid="cart-customer-details">
          {unpicked ? <UnpickedCustomer onNew={book.canAdd ? () => setAdding(typed) : null} onClear={() => onCustomer({ name: '', phone: '', customerId: '' })} /> : null}
          {dineIn ? (
            <DineInRow
              waiters={waiters}
              tables={tables}
              waiterId={customer.waiterId ?? ''}
              tableId={customer.tableId}
              covers={customer.covers ?? ''}
              onChange={onCustomer}
              errors={errors}
            />
          ) : null}
          {picked ? <CustomerFlag customer={picked} /> : null}
          {picked ? (
            <CustomerCareStrip
              customer={picked}
              canRead={book.canLookup}
              onEdit={book.canAdd ? () => setCare(true) : null}
              kitchenRemark={kitchenRemark}
              onKitchenRemark={onKitchenRemark}
            />
          ) : null}
          {deliveryLike ? (
            <>
              {/* UI Counter 3: the delivery details in two rows, each field's name inside its box (`.pos-inline-field`). */}
              <div className="flex items-start gap-1.5">
                {book.canAdd && picked ? (
                  <button type="button" onClick={() => setAddingAddress(true)} aria-label="Naya address" title="Naya address" className={`${square} bg-action text-[24px] font-bold`}>
                    +
                  </button>
                ) : null}
                <div className="pos-inline-field min-w-0 flex-1" style={inlineLabel('ADDRESS')}>
                  {picked && picked.addresses.length > 0 ? (
                    <Select
                      label="Address"
                      options={picked.addresses.map(address => ({ value: address.id, label: addressOption(address) }))}
                      value={customer.addressId ?? ''}
                      placeholder="Address chunein"
                      onChange={event => onCustomer(addressCartFields(picked.addresses.find(address => address.id === event.target.value), areas))}
                      error={errors.address}
                      required
                      className={INLINE_FIELD}
                    />
                  ) : (
                    <Input
                      label="Delivery address"
                      value={customer.address}
                      maxLength={ADDRESS_MAX + 10}
                      onChange={event => onCustomer({ address: event.target.value })}
                      error={errors.address}
                      autoComplete="off"
                      required
                      className={INLINE_FIELD}
                    />
                  )}
                </div>
              </div>
              <div className="flex items-start gap-1.5">
                <div className="min-w-0 flex-[1.4]">
                  <AreaPicker areas={areas} selected={customer.areaId ?? ''} onSelect={areaId => onCustomer({ areaId })} error={errors.areaId} />
                </div>
                {/* Read-only: the area's charge, or the cashier's changed one (POS-4 14.2, 14.2a; changed through "Change delivery charge"). */}
                <div className="pos-inline-field pos-inline-field--muted w-[132px] shrink-0" style={inlineLabel('CHARGE')}>
                  <Input label="Delivery charge" value={delivery?.area ? formatRs(delivery.charge) : ''} readOnly tabIndex={-1} className={`${INLINE_FIELD} text-right`} />
                </div>
                {delivery?.plan ? (
                <div className="pos-inline-field min-w-0 flex-1" style={inlineLabel('RIDER')}>
                  <Select
                    label={CUSTOMER_DELIVERY_TEXT.colPlan}
                    options={[
                      { value: '', label: 'Tay nahi' },
                      ...delivery.plan.riders.filter(rider => rider.active).map(rider => ({ value: rider.id, label: rider.name })),
                    ]}
                    value={delivery.plan.riderId}
                    onChange={event => delivery.plan?.onChange(event.target.value)}
                    data-testid="cart-plan"
                    className={INLINE_FIELD}
                  />
                </div>
              ) : null}
              </div>
            </>
          ) : null}
          {orderType === 'MARKET_DELIVERY' ? (
            <>
              <div role="note" className="shrink-0 rounded-control bg-pos-discount-bg px-3 py-2 text-[14px] font-bold text-pos-discount-text" data-testid="market-note">
                Market Delivery: sirf udhaar (credit) wale customer; bill unke khate mein jayega
              </div>
              {picked && marketCredit ? <MarketCreditLine credit={marketCredit} /> : null}
            </>
          ) : null}
          {picked ? <CustomerStatsRow customer={picked} compact /> : null}
          {picked && book.canAdd && !(picked.allergy ?? '').trim() ? <CareLink onClick={() => setCare(true)} /> : null}
        </div>
        {children}
      </div>
      {adding !== null ? (
        <CustomerQuickAdd
          initial={adding}
          areas={areas}
          onCreated={created => {
            setAdding(null);
            book.onPick(created);
          }}
          onExisting={existing => {
            setAdding(null);
            book.onPick(existing);
          }}
          onClose={() => setAdding(null)}
        />
      ) : null}
      {addingAddress && picked ? (
        <AddressPopup
          customer={picked}
          areas={areas}
          onSaved={address => {
            setAddingAddress(false);
            book.onAddressAdded(address);
          }}
          onClose={() => setAddingAddress(false)}
        />
      ) : null}
      {care && picked ? (
        <AllergyPreferenceDialog
          customer={picked}
          onSaved={saved => {
            setCare(false);
            book.onCareSaved?.(saved);
          }}
          onClose={() => setCare(false)}
        />
      ) : null}
      {history && picked ? (
        <CustomerHistoryPopup
          customer={picked}
          repeatNote={book.repeatNote}
          onRepeat={
            book.onRepeat
              ? order => {
                  setHistory(false);
                  book.onRepeat?.(order);
                }
              : null
          }
          onClose={() => setHistory(false)}
        />
      ) : null}
    </>
  );
}

/** Red for a blacklisted customer with his blacklist reason (Mahir 1.11 F-7; his note before 1.11), amber for a note (PKQ-44). */
function CustomerFlag({ customer }: { customer: CounterCustomer }) {
  if (!customer.blacklisted && !customer.note) return null;
  const text = customer.blacklisted ? CUSTOMER_DELIVERY_TEXT.flag(customer.blacklist_reason ?? customer.note) : `Note: ${customer.note}`;
  return (
    <div
      role="note"
      title={text}
      data-testid="customer-flag"
      data-tone={customer.blacklisted ? 'danger' : 'warning'}
      className={`flex shrink-0 items-center gap-2.5 rounded-control px-3 py-1.5 text-[14px] font-bold ${customer.blacklisted ? 'bg-danger-50 text-danger-700' : 'bg-warning-50 text-warning-700'}`}
    >
      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full bg-current" />
      <span className="min-w-0 flex-1">{text}</span>
    </div>
  );
}

/** Mahir 1.3 (7.2): "Udhaar: available Rs X", or why this customer cannot take the bill on credit. */
function MarketCreditLine({ credit }: { credit: MarketCredit }) {
  if (credit.status === 'loading') {
    return (
      <p className="shrink-0 px-1 text-[13px] text-ink-secondary" data-testid="market-credit" role="status">
        Udhaar check ho raha hai…
      </p>
    );
  }
  if (credit.status === 'error') {
    return (
      <p className="shrink-0 px-1 text-[13px] font-semibold text-danger-700" data-testid="market-credit" role="alert">
        {credit.message}
      </p>
    );
  }
  if (!creditUsable(credit.customer)) {
    return (
      <p className="shrink-0 rounded-control bg-danger-50 px-3 py-1.5 text-[14px] font-bold text-danger-700" data-testid="market-credit" role="alert">
        Yeh customer udhaar wala nahi
      </p>
    );
  }
  return (
    <p className="shrink-0 px-1 text-[14px] font-semibold text-ink" data-testid="market-credit">
      Udhaar: available {formatRs(credit.customer.available_credit)}
    </p>
  );
}

/** The order type as a coloured select (Mahir slice 1.1 Must 4; 1.3: five types, Car Service only while switched on). */
/** The open order's waiter stays choosable while adding items even when he was switched off since (unchanged = not sent). */
function withCurrentWaiter(waiters: { id: string; name: string }[], order: PosOrder): { id: string; name: string }[] {
  if (!order.waiter_id || waiters.some(waiter => waiter.id === order.waiter_id)) return waiters;
  return [...waiters, { id: order.waiter_id, name: order.waiter_name ?? 'Waiter' }];
}

/**
 * Mahir 1.4 (contract 7.2, 7.3; design): the Dine-in row — Waiter, Table and Mehman (covers) side by side, all
 * optional. While adding items to an open order the table is shown read-only (it never changes).
 */
function DineInRow({
  waiters,
  tables,
  waiterId,
  tableId,
  fixedTable,
  covers,
  onChange,
  errors,
}: {
  waiters: { id: string; name: string }[];
  tables: { id: string; name: string }[];
  waiterId: string;
  tableId: string;
  /** Adding items: the order's table, or its token without one (read-only); undefined on a new order. */
  fixedTable?: string;
  covers: string;
  onChange: (change: Partial<CustomerFields>) => void;
  errors: CustomerErrors;
}) {
  return (
    <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_88px] items-start gap-2" data-testid="dine-in-row">
      <Select
        label="Waiter"
        options={[{ value: '', label: 'Waiter (koi nahi)' }, ...waiters.map(waiter => ({ value: waiter.id, label: waiter.name }))]}
        value={waiterId}
        onChange={event => onChange({ waiterId: event.target.value })}
        error={errors.waiterId}
        data-testid="waiter-select"
        className={FIELD}
      />
      {fixedTable === undefined ? (
        <Select
          label="Table"
          options={[{ value: '', label: 'Table (koi nahi)' }, ...tables.map(table => ({ value: table.id, label: table.name }))]}
          value={tableId}
          onChange={event => onChange({ tableId: event.target.value })}
          error={errors.tableId}
          data-testid="table-select"
          className={FIELD}
        />
      ) : (
        <Input label="Table" value={fixedTable} readOnly tabIndex={-1} data-testid="table-fixed" className={`${FIELD} bg-canvas-muted`} />
      )}
      <Input
        label="Mehman"
        value={covers}
        inputMode="numeric"
        maxLength={3}
        placeholder="—"
        onChange={event => onChange({ covers: event.target.value })}
        error={errors.covers}
        autoComplete="off"
        data-testid="covers-input"
        className={`${FIELD} w-full text-center`}
      />
    </div>
  );
}

function OrderTypeSelect({
  value,
  onChange,
  carServiceEnabled,
  marketBlocked = null,
}: {
  value: OrderType;
  onChange: (type: OrderType) => void;
  carServiceEnabled: boolean;
  /** Mahir 1.11 (F-7, D-3): "Blacklist: Market Delivery band" — the option is disabled (unless the cart is on it already). */
  marketBlocked?: string | null;
}) {
  // A cart already on Car Service keeps its option while the switch is turned off (the next send is refused, 8.4).
  const types = offeredOrderTypes(COUNTER_ORDER_TYPES, carServiceEnabled, [value]);
  return (
    <div className="w-[136px] shrink-0">
      <FormField label="Order type">
        {({ id }) => (
          <select
            id={id}
            value={value}
            onChange={event => onChange(event.target.value as OrderType)}
            data-testid="order-type"
            className={`pos-3d h-10 w-full rounded-control border-0 px-2 text-[15px] font-extrabold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${ORDER_TYPE_COLOURS[value]}`}
          >
            {types.map(type => (
              <option
                key={type}
                value={type}
                className="bg-canvas text-ink"
                disabled={type === 'MARKET_DELIVERY' && marketBlocked !== null && value !== type}
                title={type === 'MARKET_DELIVERY' && marketBlocked !== null ? marketBlocked : undefined}
              >
                {ORDER_TYPE_LABELS[type]}
                {type === 'MARKET_DELIVERY' && marketBlocked !== null ? ` (${marketBlocked})` : ''}
              </option>
            ))}
          </select>
        )}
      </FormField>
    </div>
  );
}

/**
 * POS-4 (pos-4-contract 14.2): the delivery area, required — in sort order with
 * the charge ("Gulberg · Rs 150") and the Urdu name; a search field when there
 * are more than 12. Counter v2 Part 1: a select next to the address.
 */
function AreaPicker({ areas, selected, onSelect, error }: { areas: DeliveryArea[]; selected: string; onSelect: (areaId: string) => void; error: string | undefined }) {
  const [search, setSearch] = useState('');
  const active = areas.filter(area => area.active);
  const needle = search.trim().toLowerCase();
  const shown =
    needle === ''
      ? active
      : active.filter(area => area.id === selected || area.name.toLowerCase().includes(needle) || (area.name_ur ?? '').includes(search.trim()));
  if (active.length === 0) {
    return (
      <p className="self-end text-[12.5px] text-warning-700" data-testid="no-areas">
        No delivery area is set up. An Owner or Manager adds areas under Delivery setup.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1.5" data-testid="area-picker">
      {active.length > AREA_SEARCH_FROM ? (
        <div className="pos-inline-field" style={inlineLabel('FIND')}>
          <Input label="Find area" value={search} onChange={event => setSearch(event.target.value)} autoComplete="off" className={INLINE_FIELD} />
        </div>
      ) : null}
      <div className="pos-inline-field" style={inlineLabel('AREA')}>
      <Select
        label="Delivery area"
        placeholder="Choose the area"
        options={shown.map(area => ({
          value: area.id,
          // UI Counter 3: the chosen area shows its name only (its charge is in the box beside it), so the narrow
          // closed box cannot cut the charge to a wrong-looking figure; the open list shows name, charge and Urdu name.
          label:
            area.id === selected
              ? area.name
              : `${area.name} · ${paisaOf(area.delivery_charge) === 0n ? 'Free' : formatRs(area.delivery_charge)}${area.name_ur ? ` · ${area.name_ur}` : ''}`,
        }))}
        value={selected}
        onChange={event => onSelect(event.target.value)}
        error={error}
        required
        className={INLINE_FIELD}
      />
      </div>
    </div>
  );
}
