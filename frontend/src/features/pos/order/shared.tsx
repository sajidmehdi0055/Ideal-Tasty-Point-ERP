import type { ReactNode } from 'react';
import { Badge, type BadgeTone } from '../../../design-system/components';
import { MONTHS } from '../../../lib/format';
import { URDU_FONT_STACK } from '../setup/shared';
import { isLazmi, ruleHint, ruleRange, type AddonRule } from '../addon-rules';
import { dineInText, orderHandle, referenceText } from '../order-types';
import type { ApprovalKind, KitchenStatus, OrderType, PaymentState, PosOrder, PosOrderRow } from '../types';

/** Shared bits of the Counter screens (docs/engineering/pos-2-contract.md 7.3, 11.2, 11.3). */

// Mahir 1.3 (contract 4): the labels come from the one list in order-types.ts.
export { ORDER_TYPE_LABELS } from '../order-types';

export const KITCHEN_STATUS_LABELS: Record<KitchenStatus, string> = {
  IN_KITCHEN: 'In kitchen',
  READY: 'Ready',
  DONE: 'Done',
};

const STATUS_TONES: Record<KitchenStatus, BadgeTone> = { IN_KITCHEN: 'warning', READY: 'success', DONE: 'neutral' };

// Mahir 1.4 (contract 3, F-1): the handle (table, else token) lives in the leaf order-types.ts; re-exported here.
export { orderHandle } from '../order-types';

/** "Token 23 · #1043". */
export function orderLabel(row: Pick<PosOrderRow, 'order_type' | 'token_no' | 'table_name' | 'order_number'>): string {
  return `${orderHandle(row)} · #${row.order_number}`;
}

export function KitchenStatusBadge({ status }: { status: KitchenStatus }) {
  return (
    <Badge tone={STATUS_TONES[status]} dot>
      {KITCHEN_STATUS_LABELS[status]}
    </Badge>
  );
}

/** The board row of an order answer (the POS_ORDER live fields only). */
export function rowOf(order: PosOrder | PosOrderRow): PosOrderRow {
  return {
    id: order.id,
    order_number: order.order_number,
    business_day_id: order.business_day_id,
    token_no: order.token_no,
    order_type: order.order_type,
    table_name: order.table_name,
    customer_name: order.customer_name,
    counter_name: order.counter_name,
    kitchen_status: order.kitchen_status,
    tickets_total: order.tickets_total,
    tickets_ready: order.tickets_ready,
    items_total: order.items_total,
    grand_total: order.grand_total,
    created_at: order.created_at,
    ready_at: order.ready_at,
    done_at: order.done_at,
    live_version: order.live_version,
    payment_state: order.payment_state,
    rider_id: order.rider_id ?? null,
    pending_approval: order.pending_approval ?? null,
    order_reference: order.order_reference ?? null,
    customer_id: order.customer_id ?? null,
    waiter_id: order.waiter_id ?? null,
    waiter_name: order.waiter_name ?? null,
    covers: order.covers ?? null,
    planned_rider_id: order.planned_rider_id ?? null,
  };
}

/** Mahir 1.3 (8.3): the order's Reference / Token / Car no. in the order lists ("Ref: 45", "Car no.: LEA-1234" bold). */
export function ReferenceNote({ type, reference, className = '' }: { type: OrderType; reference: string | null | undefined; className?: string }) {
  const text = referenceText(type, reference);
  if (!text) return null;
  return (
    <span className={`text-[12px] ${type === 'CAR_SERVICE' ? 'font-bold text-ink' : 'text-ink-secondary'} ${className}`} data-testid="order-reference-note">
      {text}
    </span>
  );
}

/** Mahir 1.4 (D-8, F-14): "Waiter: Ali · Covers: 4" in the order lists and detail, or nothing. */
export function DineInNote({ waiterName, covers, className = '' }: { waiterName: string | null | undefined; covers: number | null | undefined; className?: string }) {
  const text = dineInText(waiterName, covers);
  if (!text) return null;
  return (
    <span className={`text-[12px] text-ink-secondary ${className}`} data-testid="dine-in-note">
      {text}
    </span>
  );
}

/** An Urdu name, right to left, with the POS-1 Urdu font stack (no font file). */
export function Urdu({ children, className = '' }: { children: string | null | undefined; className?: string }) {
  if (!children) return null;
  return (
    <span dir="rtl" lang="ur" className={className} style={{ fontFamily: URDU_FONT_STACK }}>
      {children}
    </span>
  );
}

/**
 * Mahir 3.3 (D-3): an add-on group's heading in the item and deal windows (first child of its fieldset): the name,
 * the rule ("0 se 3"), a "Lazmi" mark when min ≥ 1, and what is still needed ("1 aur chunein").
 */
export function AddonGroupRuleLegend({ name, rule, chosen }: { name: string; rule: AddonRule; chosen: number }) {
  const hint = ruleHint(rule, chosen);
  return (
    <legend className="mb-1 flex flex-wrap items-center gap-2 text-[13px] font-semibold text-ink">
      <span>{name}</span>
      <span className="text-[12px] font-normal text-ink-muted" data-testid="addon-rule">
        {ruleRange(rule)}
      </span>
      {isLazmi(rule) ? <Badge tone="warning">Lazmi</Badge> : null}
      {hint ? (
        <span className="text-[12px] font-semibold text-danger-600" data-testid="addon-rule-hint">
          {hint}
        </span>
      ) : null}
    </legend>
  );
}

/** "2026-12-13" → "13 Dec". */
export function shortDate(businessDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(businessDate);
  if (!match) return businessDate;
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1] ?? match[2]}`;
}

/** Mahir 3.6b (S-4): a small mark on a line or size priced by a price group ("Delivery price"). */
export function GroupPriceMark({ name, className = '' }: { name: string; className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full bg-info-50 px-2 text-[11px] font-semibold text-info-700 ${className}`}
      data-testid="group-price-mark"
    >
      {name} price
    </span>
  );
}

/** A big touch button (≥ 56 px) used on the Counter. */
export function TouchButton({
  children,
  onClick,
  pressed,
  disabled,
  className = '',
  label,
  testId,
}: {
  children: ReactNode;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  className?: string;
  label?: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={label}
      data-testid={testId}
      className={`min-h-14 rounded-control border px-3 py-2 text-left text-[14px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50 ${
        pressed ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
      } ${className}`}
    >
      {children}
    </button>
  );
}

/** − n + for quantities (touch sized). */
export function Stepper({
  value,
  min = 0,
  max,
  onChange,
  label,
  disabled = false,
  compact = false,
}: {
  value: number;
  min?: number;
  max: number;
  onChange: (value: number) => void;
  label: string;
  disabled?: boolean;
  /** UI Counter 1: the one-row cart line (30 px raised buttons). */
  compact?: boolean;
}) {
  const button =
    (compact ? 'pos-3d flex h-[30px] w-[30px] text-[15px] ' : 'flex h-11 w-11 text-lg ') +
    'items-center justify-center rounded-control border border-line-strong bg-canvas font-bold text-ink hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-40';
  return (
    <div className={`inline-flex items-center ${compact ? 'gap-1' : 'gap-1.5'}`} role="group" aria-label={label}>
      <button type="button" className={button} aria-label={`Fewer: ${label}`} disabled={disabled || value <= min} onClick={() => onChange(value - 1)}>
        −
      </button>
      <span className={`text-center font-bold tabular-nums ${compact ? 'min-w-6 text-[15px]' : 'min-w-8 text-[16px]'}`} aria-live="polite" data-testid="stepper-value">
        {value}
      </span>
      <button type="button" className={button} aria-label={`More: ${label}`} disabled={disabled || value >= max} onClick={() => onChange(value + 1)}>
        +
      </button>
    </div>
  );
}

/** POS-3 13.5: "Unpaid" (grey), "Waiting for approval" (amber, pulsing), "Paid" (green); POS-4 11.1: "With Imran" (blue). */
export function PaymentBadge({ state, riderName, due = false }: { state: PaymentState | undefined; riderName?: string | undefined; /** In Due orders (UI Counter 7). */ due?: boolean }) {
  if (!state) return null;
  if (state === 'WITH_RIDER') {
    return (
      <Badge tone="info" dot>
        {riderName ? `With ${riderName}` : 'With rider'}
      </Badge>
    );
  }
  if (state === 'PAID') {
    return (
      <Badge tone="success" dot>
        Paid
      </Badge>
    );
  }
  // POS-5 (10.1, 14.8): a whole cancellation, or written off with the rider.
  if (state === 'CANCELLED') return <Badge tone="danger">Cancelled</Badge>;
  if (state === 'WRITTEN_OFF') return <Badge tone="danger">{riderName ? `Written off (${riderName})` : 'Written off'}</Badge>;
  if (state === 'APPROVAL_PENDING') {
    return (
      <Badge tone="warning" dot className="animate-pulse">
        Waiting for approval
      </Badge>
    );
  }
  return due ? <Badge tone="warning">Due</Badge> : <Badge tone="neutral">Unpaid</Badge>;
}

/** POS-5 (14.8): "Discount waiting", "Cancel waiting", "Refund waiting" (the board row's `pending_approval`). */
const WAITING_TEXT: Record<ApprovalKind, string> = { DISCOUNT: 'Discount waiting', CANCEL: 'Cancel waiting', REFUND: 'Refund waiting', BLACKLIST: 'Blacklist waiting' };
export function PendingApprovalBadge({ kind }: { kind: ApprovalKind | null | undefined }) {
  if (!kind) return null;
  return (
    <Badge tone="warning" dot className="animate-pulse">
      {WAITING_TEXT[kind]}
    </Badge>
  );
}
