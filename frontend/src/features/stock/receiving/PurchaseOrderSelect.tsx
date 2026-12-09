import { Select, type SelectOption } from '../../../design-system/components';
import { formatPlainDate } from './helpers';
import { PURCHASE_ORDER_STATUS_LABELS, type PurchaseOrder, type PurchaseOrderSummary } from './types';

const NO_IDS: ReadonlySet<string> = new Set();

interface PurchaseOrderSelectProps {
  /** Open orders only (ISSUED or PARTIALLY_RECEIVED). */
  orders: PurchaseOrderSummary[];
  state: 'loading' | 'error' | 'live';
  loadError?: string | undefined;
  onRetry: () => void;
  value: string;
  /** The loaded order, so a preset order that is no longer open still has a readable option. */
  current: PurchaseOrder | null;
  onChange: (id: string) => void;
  error?: string | undefined;
  disabled?: boolean;
  /**
   * Suppliers that are inactive: their orders are shown but cannot be chosen,
   * because a receipt cannot use an inactive supplier (409 SUPPLIER_INACTIVE,
   * ADR-0016 D-02).
   */
  inactiveSupplierIds?: ReadonlySet<string>;
}

export function purchaseOrderOptionLabel(order: Pick<PurchaseOrderSummary, 'po_number' | 'supplier_name' | 'order_date' | 'status'>) {
  return `${order.po_number} · ${order.supplier_name} · ${formatPlainDate(order.order_date)} · ${PURCHASE_ORDER_STATUS_LABELS[order.status]}`;
}

/**
 * Purchase order choice for a receipt (`GET /api/inventory/purchase-orders`,
 * po.view). The receipt transaction accepts an order that is Issued or
 * Partially received (otherwise 409 PO_NOT_OPEN), so only those are offered.
 * An order of an inactive supplier stays in the list, disabled and labelled
 * "(supplier inactive)", so staff can see why it cannot be chosen.
 */
export function PurchaseOrderSelect({
  orders,
  state,
  loadError,
  onRetry,
  value,
  current,
  onChange,
  error,
  disabled = false,
  inactiveSupplierIds = NO_IDS,
}: PurchaseOrderSelectProps) {
  const options: SelectOption[] = orders.map(order =>
    inactiveSupplierIds.has(order.supplier_id)
      ? { value: order.id, label: `${purchaseOrderOptionLabel(order)} (supplier inactive)`, disabled: true }
      : { value: order.id, label: purchaseOrderOptionLabel(order) },
  );
  const someBlocked = orders.some(order => inactiveSupplierIds.has(order.supplier_id));
  if (value && !options.some(option => option.value === value)) {
    // A preset (?po=) order that is not in the open list: keep it selectable so the message about it makes sense.
    options.unshift({ value, label: current ? `${current.po_number} · ${PURCHASE_ORDER_STATUS_LABELS[current.status]}` : 'Selected purchase order' });
  }

  let placeholder = 'Choose a purchase order';
  if (state === 'loading') placeholder = 'Loading purchase orders…';
  else if (state === 'error') placeholder = 'Purchase orders unavailable';
  else if (orders.length === 0) placeholder = 'No open purchase orders';

  return (
    <div className="flex flex-col gap-1">
      <Select
        label="Purchase order"
        placeholder={placeholder}
        options={options}
        value={value}
        onChange={event => onChange(event.target.value)}
        hint={
          state === 'live'
            ? orders.length > 0
              ? `Open orders only: issued or partially received.${someBlocked ? ' An order of an inactive supplier cannot be received.' : ''}`
              : 'No order is waiting for goods. Use a direct receipt.'
            : undefined
        }
        error={error}
        disabled={disabled || (state !== 'live' && !value)}
      />
      {state === 'error' ? (
        <p role="alert" className="flex items-center justify-between gap-3 text-xs text-danger-700">
          <span>Could not load purchase orders: {loadError}</span>
          <button type="button" onClick={onRetry} className="shrink-0 font-semibold hover:underline">
            Retry
          </button>
        </p>
      ) : null}
    </div>
  );
}
