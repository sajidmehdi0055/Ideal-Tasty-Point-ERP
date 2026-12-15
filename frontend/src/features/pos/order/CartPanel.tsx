import { useState } from 'react';
import { Button, Input } from '../../../design-system/components';
import { XIcon } from '../../../design-system/icons';
import { formatMoney, formatRs, paisaOf, taxLineText, type BillFigures } from '../money';
import type { DeliveryArea, Money, OrderType, PosOrder } from '../types';
import { ADDRESS_MAX, CUSTOMER_NAME_MAX, LINE_QUANTITY_MAX, type CustomerErrors, type CustomerFields, type EntryView } from './cart';
import { ORDER_TYPE_LABELS, orderLabel, Stepper, TouchButton, Urdu } from './shared';

export type CartMode = { kind: 'NEW' } | { kind: 'ADD'; order: PosOrder };

/** POS-4 (pos-4-contract 14.2, 14.2a): the delivery line of a new delivery order. */
export interface CartDelivery {
  areas: DeliveryArea[];
  area: DeliveryArea | null;
  charge: Money; // the area's charge, or the cashier's changed one
  changed: boolean;
  /** "Change delivery charge" (absent without `pos.delivery.charge.edit`). */
  onChangeCharge: (() => void) | null;
}

/** Above this many areas the picker gets a search field (14.2). */
export const AREA_SEARCH_FROM = 12;

const TYPES: OrderType[] = ['TAKEAWAY', 'DINE_IN', 'DELIVERY'];

/**
 * Right side of the Counter (docs/engineering/pos-2-contract.md 11.2): the
 * cart — name, size, add-ons, instruction, quantity stepper, line total,
 * remove ✕ (free before Send, R-37) — the order type (Takeaway default ·
 * Dine-in with a table · Delivery with name, phone, address) and Send.
 * Lines the menu no longer offers are red and block Send.
 */
export function CartPanel({
  views,
  serverBlocked,
  total,
  mode,
  orderType,
  onOrderType,
  tables,
  customer,
  onCustomer,
  customerErrors,
  onQuantity,
  onRemove,
  onEdit,
  onSend,
  onCancelAdd,
  sending,
  sendBlocked,
  failure,
  onRetry,
  bill,
  payAndSend,
  delivery = null,
  discount = null,
}: {
  views: EntryView[];
  /** Lines the server refused at the last Send (409 ITEM_NOT_AVAILABLE / DEAL_CHOICE_INVALID): entry key → text. */
  serverBlocked: ReadonlyMap<string, string>;
  total: string;
  mode: CartMode;
  orderType: OrderType;
  onOrderType: (type: OrderType) => void;
  tables: { id: string; name: string }[];
  customer: CustomerFields;
  onCustomer: (change: Partial<CustomerFields>) => void;
  customerErrors: CustomerErrors;
  onQuantity: (key: string, quantity: number) => void;
  onRemove: (key: string) => void;
  onEdit: (key: string) => void;
  onSend: () => void;
  onCancelAdd: () => void;
  sending: boolean;
  /** Why Send cannot be pressed now (null = it can). */
  sendBlocked: string | null;
  /** The last send did not reach the server (network error, timeout, 5xx): Retry sends the same body with the same key. */
  failure: string | null;
  onRetry: () => void;
  /** POS-3 13.3: the bill total with the tax line when tax is on (money.ts, 5.1). */
  bill?: BillFigures | null;
  /** POS-3 13.3: Pay & Send next to Send (absent without `pos.payment.take`). */
  payAndSend?: { blocked: string | null; onClick: () => void } | null;
  /** POS-4: the delivery areas and the chosen area's charge (new orders only). */
  delivery?: CartDelivery | null;
  /** POS-5 (5.2, 14.1): the order discount of a new order, for a holder of `pos.discount.approve` (absent otherwise). */
  discount?: { amount: string | null; label: string | null; onEdit: () => void } | null;
}) {
  const adding = mode.kind === 'ADD';
  const offerPay = !adding && payAndSend !== null && payAndSend !== undefined;
  // DEFAULT R-43 (O-2): takeaway pays first; dine-in and delivery send first.
  const payFirst = offerPay && orderType === 'TAKEAWAY';
  const sendLabel = adding ? 'Send added items' : payFirst ? 'Send without payment' : 'Send to kitchen';
  const sendDisabled = views.length === 0 || sendBlocked !== null || failure !== null;
  const payDisabled = sendDisabled || (payAndSend?.blocked ?? null) !== null;
  const tax = !adding && bill?.tax ? taxLineText(bill.tax) : null;
  // POS-4 14.2: "Delivery charge (Gulberg) Rs 150" under the items (in the tax base, money.ts).
  const deliveryLine = !adding && orderType === 'DELIVERY' && delivery?.area ? delivery : null;
  const discountLine = !adding && discount?.amount ? discount : null;
  const showSubtotal = tax !== null || deliveryLine !== null || discountLine !== null;
  const shownTotal = !adding && bill && (tax || deliveryLine || discountLine) ? bill.total : total;
  return (
    // Sticky and never taller than the window, so Send stays visible while the lines scroll (wide screens).
    <aside
      aria-label="Cart"
      className="flex min-h-0 flex-col gap-3 rounded-card border border-line bg-canvas p-3 shadow-card lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:self-start"
    >
      {adding ? (
        <div className="flex items-center justify-between gap-2 rounded-control bg-info-50 px-3 py-2 text-[13.5px] font-semibold text-info-700" role="status">
          <span>Adding to {orderLabel(mode.order)}</span>
          <Button size="xs" variant="secondary" onClick={onCancelAdd}>
            New order instead
          </Button>
        </div>
      ) : (
        <OrderTypeFields
          orderType={orderType}
          onOrderType={onOrderType}
          tables={tables}
          customer={customer}
          onCustomer={onCustomer}
          errors={customerErrors}
          delivery={delivery}
        />
      )}

      <div className="flex min-h-[120px] flex-1 flex-col overflow-y-auto">
        {views.length === 0 ? (
          <p className="m-auto p-4 text-center text-[13.5px] text-ink-muted">Tap an item to start the order.</p>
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
              />
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        {showSubtotal ? (
          <p className="flex items-baseline justify-between text-[13px] text-ink-secondary">
            <span>Subtotal</span>
            <span className="tabular-nums">{formatMoney(total)}</span>
          </p>
        ) : null}
        {deliveryLine?.area ? (
          <div className="flex items-baseline justify-between gap-2 text-[13px] text-ink-secondary" data-testid="cart-delivery">
            <span className="min-w-0">
              Delivery charge{deliveryLine.changed ? ' (changed)' : ''} ({deliveryLine.area.name})
              {deliveryLine.onChangeCharge ? (
                <button
                  type="button"
                  onClick={deliveryLine.onChangeCharge}
                  className="block min-h-8 rounded-control text-[12.5px] font-semibold text-action underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  Change delivery charge
                </button>
              ) : null}
            </span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">{formatRs(deliveryLine.charge)}</span>
          </div>
        ) : null}
        {discountLine ? (
          <p className="flex items-baseline justify-between text-[13px] text-ink-secondary" data-testid="cart-discount">
            <span>Discount{discountLine.label ? ` ${discountLine.label}` : ''}</span>
            <span className="tabular-nums">−{formatMoney(discountLine.amount ?? '0.00')}</span>
          </p>
        ) : null}
        {!adding && discount && views.length > 0 ? (
          <button
            type="button"
            onClick={discount.onEdit}
            className="self-start min-h-8 rounded-control text-[12.5px] font-semibold text-action underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          >
            {discount.amount ? 'Change discount' : 'Discount'}
          </button>
        ) : null}
        {tax && bill?.tax?.mode === 'EXCLUSIVE' ? (
          <p className="flex items-baseline justify-between text-[13px] text-ink-secondary" data-testid="cart-tax">
            <span>{tax.label}</span>
            <span className="tabular-nums">{tax.amount}</span>
          </p>
        ) : null}
        <p className="flex items-baseline justify-between text-[18px] font-extrabold text-ink">
          <span>{adding ? 'Added items' : 'Total'}</span>
          <span className="tabular-nums" data-testid="cart-total">
            {formatMoney(shownTotal)}
          </span>
        </p>
        {tax && bill?.tax?.mode === 'INCLUSIVE' ? (
          <p className="flex items-baseline justify-between text-[12.5px] text-ink-secondary" data-testid="cart-tax">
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
        {/* POS-3 13.3: Pay & Send next to Send (pos-2-contract 12.4's hook). */}
        <div className={`flex gap-2 ${payFirst ? 'flex-col' : ''}`}>
          {payFirst ? (
            <Button onClick={payAndSend.onClick} disabled={payDisabled} className="min-h-16 flex-1 text-[18px]!">
              Pay &amp; Send
            </Button>
          ) : null}
          <Button
            onClick={onSend}
            loading={sending && !failure}
            disabled={sendDisabled}
            variant={payFirst ? 'secondary' : 'primary'}
            className={`${payFirst ? 'min-h-12' : 'min-h-14'} flex-1 text-[16px]!`}
            aria-keyshortcuts="Control+Enter"
          >
            {sendLabel}
          </Button>
          {offerPay && !payFirst ? (
            <Button onClick={payAndSend.onClick} disabled={payDisabled} variant="secondary" className="min-h-14 flex-1 text-[16px]!">
              Pay &amp; Send
            </Button>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function CartLineRow({
  view,
  serverProblem,
  onQuantity,
  onRemove,
  onEdit,
}: {
  view: EntryView;
  serverProblem: string | null;
  onQuantity: (quantity: number) => void;
  onRemove: () => void;
  onEdit: () => void;
}) {
  const problem =
    serverProblem ??
    (view.problem === 'NOT_AVAILABLE' ? 'Not available today' : view.problem === 'DEAL_CHANGED' ? 'This deal changed on the menu — remove it and add it again' : null);
  return (
    <li className={`flex flex-col gap-1.5 py-2 ${problem ? 'rounded-control bg-danger-50 px-2' : ''}`} data-testid={`cart-line-${view.entry.key}`} data-problem={problem ? 'true' : undefined}>
      <div className="flex items-start gap-2">
        <button type="button" onClick={onEdit} className="min-w-0 flex-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus" aria-label={`Change ${view.name}`}>
          <span className="block text-[14px] font-bold text-ink">{view.name}</span>
          <Urdu className="block text-[13px] text-ink-secondary">{view.nameUr}</Urdu>
          {view.detail.map(text => (
            <span key={text} className="block text-[12.5px] text-ink-secondary">
              {text}
            </span>
          ))}
          {view.addonNames.length > 0 ? <span className="block text-[12.5px] text-ink-secondary">+ {view.addonNames.join(', ')}</span> : null}
          {view.instruction ? <span className="block text-[12.5px] font-medium text-warning-700">“{view.instruction}”</span> : null}
        </button>
        <span className="shrink-0 text-[14px] font-bold tabular-nums text-ink">{view.total ? formatMoney(view.total) : '—'}</span>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${view.name}`}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-canvas-hover hover:text-danger-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Stepper
          value={view.entry.quantity}
          min={1}
          max={LINE_QUANTITY_MAX}
          onChange={onQuantity}
          label={`Quantity of ${view.name}`}
          disabled={!view.scalable}
        />
        {!view.scalable ? <span className="text-[11.5px] text-ink-muted">Tap the deal to change it</span> : null}
      </div>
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
    </li>
  );
}

function OrderTypeFields({
  orderType,
  onOrderType,
  tables,
  customer,
  onCustomer,
  errors,
  delivery,
}: {
  orderType: OrderType;
  onOrderType: (type: OrderType) => void;
  tables: { id: string; name: string }[];
  customer: CustomerFields;
  onCustomer: (change: Partial<CustomerFields>) => void;
  errors: CustomerErrors;
  delivery: CartDelivery | null;
}) {
  return (
    <div className="flex flex-col gap-2.5">
      <div role="tablist" aria-label="Order type" className="grid grid-cols-3 gap-1.5">
        {TYPES.map(type => (
          <button
            key={type}
            type="button"
            role="tab"
            aria-selected={orderType === type}
            onClick={() => onOrderType(type)}
            className={`min-h-12 rounded-control border text-[14px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
              orderType === type ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
            }`}
          >
            {ORDER_TYPE_LABELS[type]}
          </button>
        ))}
      </div>
      {orderType === 'DINE_IN' ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-[13px] font-semibold text-ink">Table</legend>
          {tables.length === 0 ? (
            <p className="text-[12.5px] text-warning-700">No table is set up. An Owner adds tables under POS setup → Tables.</p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1.5">
              {tables.map(table => (
                <TouchButton key={table.id} pressed={customer.tableId === table.id} onClick={() => onCustomer({ tableId: table.id })} className="text-center" label={`Table ${table.name}`}>
                  {table.name}
                </TouchButton>
              ))}
            </div>
          )}
          {errors.tableId ? (
            <p role="alert" className="text-[12.5px] font-medium text-danger-600">
              {errors.tableId}
            </p>
          ) : null}
        </fieldset>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <Input
            label={orderType === 'DELIVERY' ? 'Customer name' : 'Name (optional)'}
            value={customer.name}
            maxLength={CUSTOMER_NAME_MAX + 10}
            onChange={event => onCustomer({ name: event.target.value })}
            error={errors.name}
            autoComplete="off"
            required={orderType === 'DELIVERY'}
          />
          <Input
            label={orderType === 'DELIVERY' ? 'Phone' : 'Phone (optional)'}
            value={customer.phone}
            inputMode="tel"
            onChange={event => onCustomer({ phone: event.target.value })}
            error={errors.phone}
            autoComplete="off"
            required={orderType === 'DELIVERY'}
          />
          {orderType === 'DELIVERY' ? (
            <div className="col-span-2">
              <AreaPicker areas={delivery?.areas ?? []} selected={customer.areaId ?? ''} onSelect={areaId => onCustomer({ areaId })} error={errors.areaId} />
            </div>
          ) : null}
          {orderType === 'DELIVERY' ? (
            <div className="col-span-2">
              <Input
                label="Delivery address"
                value={customer.address}
                maxLength={ADDRESS_MAX + 10}
                onChange={event => onCustomer({ address: event.target.value })}
                error={errors.address}
                autoComplete="off"
                required
              />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

/**
 * POS-4 (pos-4-contract 14.2): the delivery area, required — large buttons in
 * sort order with the charge ("Gulberg · Rs 150") and the Urdu name under it;
 * a search field when there are more than 12.
 */
function AreaPicker({ areas, selected, onSelect, error }: { areas: DeliveryArea[]; selected: string; onSelect: (areaId: string) => void; error: string | undefined }) {
  const [search, setSearch] = useState('');
  const active = areas.filter(area => area.active);
  const needle = search.trim().toLowerCase();
  const shown = needle === '' ? active : active.filter(area => area.name.toLowerCase().includes(needle) || (area.name_ur ?? '').includes(search.trim()));
  return (
    <fieldset className="flex flex-col gap-1.5" aria-label="Delivery area">
      <legend className="mb-1 text-[13px] font-semibold text-ink">
        Delivery area <span className="text-danger-600">*</span>
      </legend>
      {active.length === 0 ? (
        <p className="text-[12.5px] text-warning-700" data-testid="no-areas">
          No delivery area is set up. An Owner or Manager adds areas under Delivery setup.
        </p>
      ) : (
        <>
          {active.length > AREA_SEARCH_FROM ? (
            <Input label="Find area" value={search} onChange={event => setSearch(event.target.value)} autoComplete="off" />
          ) : null}
          <div className="grid grid-cols-2 gap-1.5" data-testid="area-picker">
            {shown.map(area => (
              <TouchButton key={area.id} pressed={selected === area.id} onClick={() => onSelect(area.id)} label={`${area.name} · ${formatRs(area.delivery_charge)}`}>
                <span className="block">
                  {area.name} · {paisaOf(area.delivery_charge) === 0n ? 'Free' : formatRs(area.delivery_charge)}
                </span>
                <Urdu className="block text-[13px] font-normal">{area.name_ur}</Urdu>
              </TouchButton>
            ))}
          </div>
        </>
      )}
      {error ? (
        <p role="alert" className="text-[12.5px] font-medium text-danger-600">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
