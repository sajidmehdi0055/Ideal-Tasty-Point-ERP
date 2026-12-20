import { useRef } from 'react';
import { Button, Input } from '../../../design-system/components';
import { newIdempotencyKey } from '../../stock/receiving/idempotency';
import { unpaidPrintText } from '../messages';
import { formatRs } from '../money';
import { reasonError } from '../riders/DeliveryChargeDialog';
import { REASON_MAX } from '../riders/rider-math';
import type { ApprovalKind, CancelStage, Money } from '../types';

/** Shared pieces of the POS-5 dialogs (docs/engineering/pos-5-contract.md 14.2 – 14.6). */

export { reasonError };

/** "Unpaid bill printed 21:05 for Rs 2,550" (M-3, N-1): the print the screen knows of. */
export interface UnpaidPrint {
  printed_at: string;
  total: Money;
}

/** The newer of two prints (pos-5-contract 20 b: the order's `unpaid_bill_printed` and the one this screen made). */
export function newestPrint(a: UnpaidPrint | null | undefined, b: UnpaidPrint | null | undefined): UnpaidPrint | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(b.printed_at) > Date.parse(a.printed_at) ? b : a;
}

/** 14.2 quick reasons [DEFAULT texts]: they fill the field, which stays editable. */
export const DISCOUNT_REASON_CHIPS = ['Regular customer', 'Complaint', 'Staff meal', "Owner's guest"] as const;
/** 14.3 quick reasons [DEFAULT texts]. */
export const CANCEL_REASON_CHIPS = ['Customer changed mind', 'Wrong item', 'Customer left', 'Took too long'] as const;
/** 14.4 quick reasons (the refund reason is free text; these only help). */
export const REFUND_REASON_CHIPS = ['Wrong item', 'Bad quality', 'Customer complaint', 'Charged twice'] as const;

export const KIND_LABELS: Record<ApprovalKind, string> = { DISCOUNT: 'Discount', CANCEL: 'Cancel', REFUND: 'Refund', BLACKLIST: 'Blacklist' };

/** Mahir 1.11 (13.5): a BLACKLIST request names its customer, not an order — "Blacklist: Bilal". */
export function blacklistSubject(customerName: string | null | undefined): string {
  return `Blacklist: ${customerName ?? '—'}`;
}

/** 14.3: the kitchen state of a line at the cancel (R-74). */
export const STAGE_TEXT: Record<CancelStage, string> = {
  BEFORE_READY: 'In kitchen',
  AFTER_READY: 'Ready — food made, kept as a spare',
  AFTER_DONE: 'Served',
};

/**
 * Master addition (pos-5-contract 20 c): after Done, or with the order out with a rider, the canceller says
 * whether the food came back to the counter — Yes keeps it as a spare for another customer, No (it stayed with
 * the customer or the rider) keeps none. Required in those cases (no answer is preselected); not asked otherwise.
 */
export function FoodBackQuestion({
  value,
  onChange,
  showError,
  disabled = false,
}: {
  value: boolean | null;
  onChange: (value: boolean) => void;
  showError: boolean;
  disabled?: boolean;
}) {
  return (
    <fieldset className="flex flex-col gap-1.5 rounded-control border border-line px-3 py-2" data-testid="food-came-back">
      <legend className="px-1 text-[13.5px] font-semibold text-ink">Did the food come back to the counter?</legend>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Did the food come back to the counter?">
        {[true, false].map(option => (
          <button
            key={String(option)}
            type="button"
            role="radio"
            aria-checked={value === option}
            disabled={disabled}
            onClick={() => onChange(option)}
            className={`min-h-11 rounded-control border px-4 text-[14px] font-bold ${value === option ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
          >
            {option ? 'Yes — keep it as a spare' : 'No — it stayed with the customer / rider'}
          </button>
        ))}
      </div>
      {showError && value === null ? <p className="text-[12.5px] font-medium text-warning-700">Say whether the food came back.</p> : null}
    </fieldset>
  );
}

/** The reason field with its quick chips (POS-3 free-text rules: 3 … 200 characters). */
export function ReasonField({
  value,
  onChange,
  chips,
  showError,
  label = 'Reason',
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  chips: readonly string[];
  showError: boolean;
  label?: string;
  disabled?: boolean;
}) {
  const problem = showError || value !== '' ? reasonError(value) : null;
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        label={label}
        required
        value={value}
        maxLength={REASON_MAX + 10}
        onChange={event => onChange(event.target.value)}
        error={problem ?? undefined}
        autoComplete="off"
        disabled={disabled}
      />
      <div className="flex flex-wrap gap-1.5" aria-label="Quick reasons">
        {chips.map(chip => (
          <button
            key={chip}
            type="button"
            disabled={disabled}
            onClick={() => onChange(chip)}
            className="min-h-9 rounded-full border border-line-strong px-3 text-[13px] font-semibold text-ink hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50"
          >
            {chip}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The amber "Unpaid bill printed 21:05 for Rs 2,550 — the customer may have this bill" banner (M-3, N-1). */
export function PrintedBillBanner({ print, testId = 'unpaid-print-banner' }: { print: UnpaidPrint | null | undefined; testId?: string }) {
  const text = unpaidPrintText(print);
  if (!text) return null;
  return (
    <p role="note" className="rounded-control border-2 border-warning-600 bg-warning-50 px-3 py-2 text-[13.5px] font-semibold text-warning-700" data-testid={testId}>
      {text} — the customer may have this bill.
    </p>
  );
}

/**
 * The direct actor's confirmation after an unpaid-bill print (`printed_bill_ack`, M-3 / N-1): "Unpaid bill
 * printed 21:05 for Rs 2,550 — the customer may have this bill. Give the discount anyway?".
 */
export function PrintedBillConfirm({
  print,
  question,
  confirmLabel,
  busy,
  onConfirm,
  onBack,
}: {
  print: UnpaidPrint;
  question: string;
  confirmLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onBack: () => void;
}) {
  return (
    <div role="alertdialog" aria-label="Unpaid bill printed" className="flex flex-col gap-2 rounded-control border-2 border-warning-600 bg-warning-50 px-3 py-3" data-testid="unpaid-print-confirm">
      <p className="text-[14px] font-bold text-warning-700">
        {unpaidPrintText(print)} — the customer may have this bill. {question}
      </p>
      <p className="text-[12.5px] text-ink-secondary">Your confirmation is recorded and the day report marks it.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={onBack} disabled={busy}>
          Back
        </Button>
        <Button variant="danger" size="sm" onClick={onConfirm} loading={busy} data-autofocus>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}

/** The print of a `409 UNPAID_BILL_PRINTED` answer (`printed_at`, `total`). */
export function printOf(details: Record<string, unknown> | undefined): UnpaidPrint | null {
  return details && typeof details.printed_at === 'string' && typeof details.total === 'string' ? { printed_at: details.printed_at, total: details.total } : null;
}

/** One `Idempotency-Key` per body (6.1, POS-3 13.9): the same body keeps its key (a retry), a changed body gets a new one. */
export function useActionKey(): (body: unknown) => string {
  const ref = useRef<{ key: string; body: string } | null>(null);
  return (body: unknown) => {
    const text = JSON.stringify(body);
    if (!ref.current || ref.current.body !== text) ref.current = { key: newIdempotencyKey(), body: text };
    return ref.current.key;
  };
}

/** "Bill now Rs 2,550 → after Rs 2,295" figures row. */
export function BeforeAfter({ label, amount, before, after }: { label: string; amount: Money; before: Money; after: Money }) {
  return (
    <div className="grid grid-cols-3 gap-2 rounded-control border border-line bg-canvas-muted px-3 py-2" data-testid="before-after">
      <div className="flex flex-col">
        <span className="text-[11.5px] font-semibold text-ink-muted">{label}</span>
        <span className="text-[17px] font-extrabold tabular-nums text-ink" data-testid="action-amount">
          {formatRs(amount)}
        </span>
      </div>
      <div className="flex flex-col">
        <span className="text-[11.5px] font-semibold text-ink-muted">Bill now</span>
        <span className="text-[15px] font-semibold tabular-nums text-ink">{formatRs(before)}</span>
      </div>
      <div className="flex flex-col">
        <span className="text-[11.5px] font-semibold text-ink-muted">New total</span>
        <span className="text-[17px] font-extrabold tabular-nums text-ink" data-testid="new-total">
          {formatRs(after)}
        </span>
      </div>
    </div>
  );
}
