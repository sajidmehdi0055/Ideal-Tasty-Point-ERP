import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, Input, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { formatDateTime, formatTime } from '../../../lib/format';
import { newIdempotencyKey } from '../../stock/receiving/idempotency';
import { addCashEntry, closeShift, openShift } from '../api';
import { BANK_TEXT, describePosError } from '../messages';
import { bankRowsOf, formatMoney, formatRs, fromPaisa, paisaOf, parseAmount, sumMoney } from '../money';
import { retryable } from '../order/send-utils';
import type { CashEntry, ShiftDetail, ShiftFigures, ShiftSummary } from '../types';

/**
 * Shift pieces shared by the Counter, My shift and Shifts
 * (docs/engineering/pos-3-contract.md 8, 13.2, 13.6, 13.7): open with a
 * float, cash in / out with a reason (`Idempotency-Key`, kept for Retry),
 * close with counted vs expected (the cashier sees the figures, PKQ-06; a
 * reason is required for a difference, PKQ-36), and the figures view.
 */
export const REASON_MIN = 3;
export const REASON_MAX = 200;
export const CLOSE_NOTE_MAX = 300;
const FLOAT_MAX_PAISA = 1_000_000_000n; // 10 000 000.00 (6.7)

export type DifferenceTone = 'short' | 'excess' | 'even';
export function differenceTone(difference: bigint): DifferenceTone {
  return difference < 0n ? 'short' : difference > 0n ? 'excess' : 'even';
}
const TONE_CLASS: Record<DifferenceTone, string> = {
  short: 'text-danger-700',
  excess: 'text-warning-700',
  even: 'text-success-700',
};

/** "−50" (short, red), "+20" (excess, amber), "0" (green). */
export function Difference({ value, className = '' }: { value: bigint | string | null; className?: string }) {
  if (value === null) return <span className="text-ink-muted">—</span>;
  const paisa = typeof value === 'bigint' ? value : paisaOf(value);
  const tone = differenceTone(paisa);
  const text = paisa === 0n ? '0' : `${paisa > 0n ? '+' : '−'}${formatMoney(fromPaisa(paisa < 0n ? -paisa : paisa))}`;
  return (
    <span className={`font-bold tabular-nums ${TONE_CLASS[tone]} ${className}`} data-tone={tone} data-testid="difference">
      {text}
    </span>
  );
}

// --- Open shift (8.2, 13.2) ------------------------------------------------------------------------
export interface CounterChoice {
  id: string;
  name: string;
  open_shift: { cashier_name: string } | null;
}

export function OpenShiftDialog({
  counters,
  defaultCounterId,
  onOpened,
  onClose,
}: {
  counters: CounterChoice[];
  defaultCounterId: string | null;
  onOpened: (shift: ShiftSummary | ShiftDetail) => void;
  onClose: () => void;
}) {
  const free = counters.filter(counter => !counter.open_shift);
  const [counterId, setCounterId] = useState<string | null>(
    free.find(counter => counter.id === defaultCounterId)?.id ?? (free.length === 1 ? free[0]!.id : null),
  );
  const [float, setFloat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const floatPaisa = float.trim() === '' ? null : parseAmount(float);
  const floatError = float.trim() !== '' && (floatPaisa === null || floatPaisa > FLOAT_MAX_PAISA) ? 'Type the cash in the drawer, like 5000 (0 is allowed).' : undefined;

  async function open() {
    if (!counterId || floatPaisa === null || floatError) return;
    setSaving(true);
    setError(null);
    try {
      onOpened(await openShift({ pos_counter_id: counterId, opening_float: fromPaisa(floatPaisa) }));
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'SHIFT_ALREADY_OPEN') {
        const shift = failure.details?.shift as ShiftSummary | undefined;
        // 6.7: the same counter again (a lost answer) is a success.
        if (shift && shift.counter_id === counterId) {
          onOpened(shift);
          return;
        }
        setError(`You already have a shift open${shift ? ` at ${shift.counter_name} since ${formatTime(shift.opened_at)}` : ''}. Close it first.`);
      } else setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title="Open shift"
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void open()} loading={saving} disabled={!counterId || floatPaisa === null || floatError !== undefined}>
            Open shift
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={event => {
          event.preventDefault();
          void open();
        }}
      >
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-xs font-semibold text-ink">Counter</legend>
          <div className="grid grid-cols-2 gap-2">
            {counters.map(counter => (
              <button
                key={counter.id}
                type="button"
                disabled={counter.open_shift !== null}
                aria-pressed={counterId === counter.id}
                onClick={() => setCounterId(counter.id)}
                className={`min-h-14 rounded-control border px-3 py-2 text-left text-[14px] font-semibold disabled:cursor-not-allowed disabled:opacity-60 ${
                  counterId === counter.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
                }`}
              >
                {counter.name}
                {counter.open_shift ? <span className="block text-[12px] font-normal">Open: {counter.open_shift.cashier_name}</span> : null}
              </button>
            ))}
          </div>
          {counters.length === 0 ? <p className="text-[12.5px] text-warning-700">No POS counter is set up. An Owner adds one under POS setup → Counters.</p> : null}
        </fieldset>
        <Input
          label="Float: cash in the drawer now"
          inputMode="decimal"
          value={float}
          onChange={event => setFloat(event.target.value)}
          error={floatError}
          hint="Count the drawer and type what you find (may be 0)."
          required
          autoFocus
          data-autofocus
        />
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// --- Cash in / out (13.6) --------------------------------------------------------------------------
export function CashEntryDialog({
  shift,
  kind,
  onSaved,
  onClose,
}: {
  shift: ShiftDetail;
  kind: 'CASH_IN' | 'CASH_OUT';
  onSaved: (shift: ShiftDetail) => void;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 13.9: one key per dialog submission, kept for Retry while the body is the same. */
  const keyRef = useRef<{ key: string; body: string } | null>(null);
  const drawer = paisaOf(shift.figures.expected_cash);
  const amountPaisa = amount.trim() === '' ? null : parseAmount(amount);
  let amountError: string | undefined;
  if (amount.trim() !== '' && (amountPaisa === null || amountPaisa === 0n)) amountError = 'Type an amount above 0, like 500.';
  else if (kind === 'CASH_OUT' && amountPaisa !== null && amountPaisa > drawer) amountError = `The drawer has only ${formatRs(drawer)}.`;
  const reasonText = reason.trim();
  const reasonError = reason !== '' && reasonText.length < REASON_MIN ? `Write at least ${REASON_MIN} characters.` : reasonText.length > REASON_MAX ? `At most ${REASON_MAX} characters.` : undefined;
  const valid = amountPaisa !== null && amountPaisa > 0n && !amountError && reasonText.length >= REASON_MIN && !reasonError;

  async function save() {
    if (!valid || amountPaisa === null) return;
    const body = { kind, amount: fromPaisa(amountPaisa), reason: reasonText };
    const text = JSON.stringify(body);
    if (!keyRef.current || keyRef.current.body !== text) keyRef.current = { key: newIdempotencyKey(), body: text };
    setSaving(true);
    setError(null);
    setRetry(false);
    try {
      onSaved(await addCashEntry(shift.id, body, keyRef.current.key));
    } catch (failure) {
      if (retryable(failure)) {
        setRetry(true);
        setError('The entry did not reach the server (or its answer was lost). Retry saves it once — never twice.');
      } else {
        keyRef.current = null;
        setError(describePosError(failure));
      }
    } finally {
      setSaving(false);
    }
  }

  const title = kind === 'CASH_IN' ? 'Cash in' : 'Cash out';
  return (
    <Modal
      open
      size="small"
      title={title}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={!valid}>
            {retry ? 'Retry' : title}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
      >
        {kind === 'CASH_OUT' ? (
          <p className="text-[13.5px] text-ink-secondary" data-testid="drawer-now">
            In the drawer now: <strong className="text-ink">{formatRs(drawer)}</strong>
          </p>
        ) : null}
        <Input label="Amount" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} error={amountError} required autoFocus data-autofocus />
        <Input
          label="Reason"
          value={reason}
          maxLength={REASON_MAX + 20}
          onChange={event => setReason(event.target.value)}
          error={reasonError}
          hint={kind === 'CASH_OUT' ? 'e.g. "Milk bought", "Drop to the safe"' : 'e.g. "Change from the safe"'}
          required
        />
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// --- Close (8.4) -----------------------------------------------------------------------------------
const NOTES = [5000, 1000, 500, 100, 50, 20, 10] as const;

export function CloseShiftDialog({
  shift,
  closingOther,
  onClosed,
  onFigures,
  onClose,
}: {
  shift: ShiftDetail;
  /** A Manager / Owner closing a shift left open (13.7). */
  closingOther: boolean;
  onClosed: (shift: ShiftDetail) => void;
  /** 409 SHIFT_CHANGED: the new figures for the page behind the dialog. */
  onFigures: (figures: ShiftFigures) => void;
  onClose: () => void;
}) {
  const [expected, setExpected] = useState(shift.figures.expected_cash);
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [helper, setHelper] = useState(false);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [coins, setCoins] = useState('');

  const countedPaisa = counted.trim() === '' ? null : parseAmount(counted);
  const difference = countedPaisa === null ? null : countedPaisa - paisaOf(expected);
  const noteText = note.trim();
  const needsNote = difference !== null && difference !== 0n;
  const valid = countedPaisa !== null && (!needsNote || (noteText.length >= 1 && noteText.length <= CLOSE_NOTE_MAX));
  const helperTotal = useMemo(() => {
    let sum = 0n;
    for (const value of NOTES) {
      const count = Number.parseInt(notes[value] ?? '', 10);
      if (Number.isFinite(count) && count > 0) sum += BigInt(count) * BigInt(value) * 100n;
    }
    return sum + (parseAmount(coins) ?? 0n);
  }, [notes, coins]);

  async function close() {
    if (countedPaisa === null) return;
    if (needsNote && noteText.length === 0) {
      setNoteError('Write the reason for the difference (required).');
      return;
    }
    if (noteText.length > CLOSE_NOTE_MAX) {
      setNoteError(`At most ${CLOSE_NOTE_MAX} characters.`);
      return;
    }
    setSaving(true);
    setError(null);
    setChanged(false);
    try {
      onClosed(await closeShift(shift.id, { counted_cash: fromPaisa(countedPaisa), expected_cash: expected, ...(noteText ? { note: noteText } : {}) }));
    } catch (failure) {
      const details = failure instanceof ApiError ? (failure.details ?? {}) : {};
      if (failure instanceof ApiError && failure.code === 'SHIFT_CHANGED' && details.figures) {
        const figures = details.figures as ShiftFigures;
        setExpected(figures.expected_cash);
        setChanged(true);
        onFigures(figures);
      } else if (failure instanceof ApiError && failure.code === 'SHIFT_NOT_OPEN' && details.shift) {
        // A repeat after a lost answer: the shift is closed; show the result.
        onClosed(details.shift as ShiftDetail);
        return;
      } else if (failure instanceof ApiError && failure.code === 'CLOSE_NOTE_REQUIRED') {
        setNoteError('Write the reason for the difference (required).');
      } else setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="medium"
      title={closingOther ? `Close ${shift.cashier_name}'s shift` : 'Close my shift'}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void close()} loading={saving} disabled={!valid}>
            Close shift
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="close-shift-dialog">
        {closingOther ? (
          <p className="rounded-control bg-warning-50 px-3 py-2 text-[13.5px] font-semibold text-warning-700">
            You are closing {shift.cashier_name}'s shift; count the drawer now.
          </p>
        ) : null}
        <p className="text-[13.5px] text-ink-secondary">
          {shift.counter_name} · opened {formatDateTime(shift.opened_at)}
        </p>
        {changed ? (
          <p role="alert" className="rounded-control bg-info-50 px-3 py-2 text-[13px] font-medium text-info-700">
            Money came in or went out since you opened this. The expected cash is now {formatRs(expected)} — count again and close.
          </p>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-control border border-line px-3 py-2">
            <p className="text-[12px] font-semibold text-ink-muted">Expected cash in drawer</p>
            <p className="text-[24px] font-extrabold tabular-nums text-ink" data-testid="close-expected">
              {formatRs(expected)}
            </p>
          </div>
          <div className="sm:col-span-1">
            <Input label="Counted cash" inputMode="decimal" value={counted} onChange={event => setCounted(event.target.value)} required autoFocus data-autofocus />
          </div>
          <div className="rounded-control border border-line px-3 py-2">
            <p className="text-[12px] font-semibold text-ink-muted">Difference</p>
            <p className="text-[24px]">
              <Difference value={difference} />
            </p>
            {difference !== null && difference !== 0n ? (
              <p className={`text-[12px] font-semibold ${difference < 0n ? 'text-danger-700' : 'text-warning-700'}`}>{difference < 0n ? 'Short' : 'Excess'}</p>
            ) : null}
          </div>
        </div>
        <div>
          <Button size="sm" variant="ghost" onClick={() => setHelper(value => !value)} aria-expanded={helper}>
            {helper ? 'Hide note counter' : 'Count notes…'}
          </Button>
          {helper ? (
            <div className="mt-2 grid grid-cols-2 gap-2 rounded-control border border-line p-3 sm:grid-cols-4" data-testid="note-counter">
              {NOTES.map(value => (
                <label key={value} className="flex items-center gap-1.5 text-[13px] text-ink">
                  <span className="w-12 text-right tabular-nums">{formatMoney(String(value))} ×</span>
                  <input
                    inputMode="numeric"
                    aria-label={`Notes of ${value}`}
                    value={notes[value] ?? ''}
                    onChange={event => setNotes(current => ({ ...current, [value]: event.target.value.replace(/[^0-9]/g, '') }))}
                    className="h-9 w-16 rounded-control border border-line-strong px-2 text-[13px]"
                  />
                </label>
              ))}
              <label className="flex items-center gap-1.5 text-[13px] text-ink">
                <span className="w-12 text-right">Coins</span>
                <input inputMode="decimal" aria-label="Coins" value={coins} onChange={event => setCoins(event.target.value)} className="h-9 w-16 rounded-control border border-line-strong px-2 text-[13px]" />
              </label>
              <div className="col-span-2 flex items-center gap-2 sm:col-span-4">
                <span className="text-[13.5px] font-semibold text-ink">Total {formatRs(helperTotal)}</span>
                <Button size="xs" variant="secondary" onClick={() => setCounted(fromPaisa(helperTotal).replace(/\.00$/, ''))}>
                  Use as counted
                </Button>
              </div>
            </div>
          ) : null}
        </div>
        <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
          <span>
            Reason for the difference{needsNote ? <span className="ml-0.5 text-danger-600">*</span> : ' (only when counted ≠ expected)'}
          </span>
          <textarea
            value={note}
            rows={2}
            maxLength={CLOSE_NOTE_MAX + 20}
            aria-invalid={noteError ? true : undefined}
            onChange={event => {
              setNote(event.target.value);
              setNoteError(undefined);
            }}
            className={`rounded-control border px-3 py-2 text-[13.5px] font-normal text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${noteError ? 'border-danger-600' : 'border-line-strong'}`}
          />
          {noteError ? (
            <span role="alert" className="font-medium text-danger-600">
              {noteError}
            </span>
          ) : needsNote && noteText.length === 0 ? (
            <span className="font-medium text-warning-700">A reason is required when the counted cash differs (the Manager sees it at review).</span>
          ) : null}
        </label>
        {shift.figures.pending_credit_requests > 0 ? (
          <p className="text-[13px] font-medium text-warning-700">
            {shift.figures.pending_credit_requests} credit approval(s) still waiting: withdraw them or wait for the decision before closing.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

// --- Figures (8.3, 13.6) ---------------------------------------------------------------------------
const ENTRY_LABELS: Record<CashEntry['kind'], string> = {
  FLOAT: 'Float', SALE: 'Cash sale', COLLECTION: 'Collection', CASH_IN: 'Cash in', CASH_OUT: 'Cash out',
  // POS-4 (pos-4-contract 6.11, 14.9).
  RIDER_CHANGE: 'Change to rider', RIDER_CHANGE_BACK: 'Change back',
  // POS-5 (pos-5-contract 5.6, 14.8).
  REFUND: 'Cash refund', RIDER_DEBT: 'Rider debt paid',
};

/** What an entry refers to: its reason, bill, collection, rider slip or rider receipt. */
function entryRef(entry: CashEntry): string {
  if (entry.reason) return entry.reason;
  if (entry.bill_number) return `Bill ${entry.bill_number}`;
  if (entry.collection_number) return `Collection ${entry.collection_number}`;
  // POS-5 (6.2): REFUND names its refund; RIDER_DEBT its debt payment and rider.
  if (entry.refund_number) return `Refund ${entry.refund_number}`;
  if (entry.debt_payment_number) return `Rider debt ${entry.debt_payment_number}${entry.rider_name ? ` · ${entry.rider_name}` : ''}`;
  // RIDER_CHANGE_BACK carries its rider receipt and the slip the change was given on (integration, pos-4-contract 21).
  if (entry.rider_receipt_number) return `Rider receipt ${entry.rider_receipt_number}${entry.rider_slip_number ? ` (slip ${entry.rider_slip_number})` : ''}`;
  if (entry.rider_slip_number) return `Rider slip ${entry.rider_slip_number}`;
  return '';
}

function Tile({ label, value, big = false, wrap = false, testId }: { label: string; value: ReactNode; big?: boolean; wrap?: boolean; testId?: string }) {
  return (
    <div className={`flex min-w-0 flex-col gap-0.5 rounded-card border bg-canvas px-4 py-3 shadow-card ${big ? 'border-action' : 'border-line'}`} data-testid={testId}>
      <dt className={`${wrap ? 'break-words' : 'truncate'} text-[12.5px] font-semibold text-ink-muted`}>{label}</dt>
      {/* QA MINOR-2 (pos-4-contract 22): "Rs" and the number never break apart. */}
      <dd className={`${big ? 'text-[32px]' : 'text-[22px]'} whitespace-nowrap font-extrabold tabular-nums text-ink`}>{value}</dd>
    </div>
  );
}

/**
 * The shift's figures. `compact` (the Shifts detail dialog, QA MINOR-2): at most three columns and labels that wrap,
 * whatever the screen width (the dialog is narrow); My shift keeps the page grid (up to six columns).
 */
export function ShiftFiguresView({ shift, compact = false }: { shift: ShiftDetail; compact?: boolean }) {
  const f = shift.figures;
  const closed = shift.status === 'CLOSED';
  return (
    <div className="flex flex-col gap-4">
      <dl aria-label="Shift figures" className={`grid grid-cols-2 gap-3 ${compact ? 'sm:grid-cols-3' : 'md:grid-cols-3 xl:grid-cols-6'}`} data-compact={compact || undefined}>
        <div className={compact ? 'col-span-2 sm:col-span-3' : 'col-span-2 md:col-span-3 xl:col-span-2'}>
          <Tile label={closed ? 'Expected cash (at close)' : 'Expected cash in drawer'} value={formatRs(shift.expected_cash ?? f.expected_cash)} big wrap={compact} testId="tile-expected" />
        </div>
        <Tile label="Cash sales" value={formatRs(f.cash_sales)} wrap={compact} testId="tile-cash-sales" />
        <Tile label="Collections (cash)" value={formatRs(f.cash_collections)} wrap={compact} testId="tile-collections" />
        <Tile label="Cash in" value={formatRs(f.cash_in)} wrap={compact} testId="tile-cash-in" />
        <Tile label="Cash out" value={formatRs(f.cash_out)} wrap={compact} testId="tile-cash-out" />
        <Tile label="Float" value={formatRs(f.opening_float)} wrap={compact} testId="tile-float" />
        {/* POS-4 (14.9): change to riders, change back, cash from riders (part of the cash sales). */}
        <Tile label="Change to riders" value={formatRs(f.rider_change_out ?? '0.00')} wrap={compact} testId="tile-rider-change-out" />
        <Tile label="Change back" value={formatRs(f.rider_change_back ?? '0.00')} wrap={compact} testId="tile-rider-change-back" />
        <Tile label="Cash from riders" value={formatRs(f.rider_cash ?? '0.00')} wrap={compact} testId="tile-rider-cash" />
        {/* POS-5 (5.6, 14.8): cash refunds out of the drawer, and riders' debt paid into it (PKQ-70). */}
        <Tile label="Cash refunds" value={formatRs(f.cash_refunds ?? '0.00')} wrap={compact} testId="tile-cash-refunds" />
        {paisaOf(f.rider_debt_received ?? '0.00') > 0n ? <Tile label="Rider debt paid" value={formatRs(f.rider_debt_received)} wrap={compact} testId="tile-rider-debt" /> : null}
      </dl>
      {closed ? (
        <div className="flex flex-wrap items-center gap-4 rounded-card border border-line bg-canvas px-4 py-3 text-[14px]" data-testid="shift-close-result">
          <span>
            Counted <strong className="tabular-nums">{formatRs(shift.counted_cash ?? '0')}</strong>
          </span>
          <span>
            Difference <Difference value={shift.cash_difference} />
          </span>
          {shift.close_note ? <span className="text-ink-secondary">Reason: {shift.close_note}</span> : null}
          {shift.reviewed ? (
            <Badge tone="success" dot>
              Reviewed{shift.reviewed_by_name ? ` by ${shift.reviewed_by_name}` : ''}
            </Badge>
          ) : (
            <Badge tone="warning">Not reviewed</Badge>
          )}
          {shift.review_note ? <span className="text-ink-secondary">Review: {shift.review_note}</span> : null}
        </div>
      ) : null}
      <section aria-label="Sales by method" className="rounded-card border border-line bg-canvas px-4 py-3 shadow-card">
        <h2 className="mb-2 text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Sales by method</h2>
        <ul className="grid grid-cols-1 gap-x-6 gap-y-1 text-[14px] sm:grid-cols-2">
          {f.by_method.map(method => (
            <li key={method.method_id} className="flex justify-between gap-3" data-testid={`method-${method.kind}`}>
              <span>
                {method.method_name} <span className="text-ink-muted">({method.count})</span>
              </span>
              <span className="tabular-nums">
                {formatRs(method.sales)}
                {paisaOf(method.collections) > 0n ? <span className="text-ink-muted"> · collected {formatRs(method.collections)}</span> : null}
              </span>
            </li>
          ))}
          {bankRowsOf(f.by_method).length > 0 ? (
            // Mahir 1.9 (F-9): the subtotal of the per-bank lines (not cash: never in the expected cash).
            <li className="flex justify-between gap-3 font-semibold" data-testid="method-bank-total">
              <span>
                {BANK_TEXT.bankTotal} <span className="font-normal text-ink-muted">({bankRowsOf(f.by_method).reduce((sum, row) => sum + row.count, 0)})</span>
              </span>
              <span className="tabular-nums">{formatRs(sumMoney(bankRowsOf(f.by_method).map(row => row.sales)))}</span>
            </li>
          ) : null}
          {f.by_method.length === 0 ? <li className="text-ink-muted">No payment yet.</li> : null}
        </ul>
        <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-ink-secondary">
          <span>
            Bills <strong className="text-ink">{f.bill_count}</strong>
          </span>
          <span>
            Sales total <strong className="text-ink">{formatRs(f.sales_total)}</strong>
          </span>
          <span>
            Credit <strong className="text-ink">{formatRs(f.credit_total)}</strong>
          </span>
          <span data-testid="pending-requests">
            Credit approvals waiting <strong className={f.pending_credit_requests > 0 ? 'text-warning-700' : 'text-ink'}>{f.pending_credit_requests}</strong>
          </span>
        </p>
      </section>
      <section aria-label="Cash account" className="rounded-card border border-line bg-canvas shadow-card">
        <h2 className="px-4 pt-3 text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Cash account (newest first)</h2>
        <ul className="flex flex-col divide-y divide-line" aria-label="Cash entries">
          {shift.entries.map(entry => (
            <li key={entry.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-[13.5px]">
              <span className="w-12 text-ink-muted tabular-nums">{formatTime(entry.created_at)}</span>
              <span className="w-28 font-semibold text-ink">{ENTRY_LABELS[entry.kind] ?? entry.kind}</span>
              <span className={`w-28 text-right font-semibold tabular-nums ${paisaOf(entry.amount) < 0n ? 'text-danger-700' : 'text-ink'}`}>{formatRs(entry.amount)}</span>
              <span className="min-w-0 flex-1 text-ink-secondary">
                {entryRef(entry)}
              </span>
            </li>
          ))}
        </ul>
        {shift.entries_truncated ? <p className="px-4 py-2 text-[12.5px] text-ink-muted">Showing the newest 300 entries.</p> : null}
      </section>
    </div>
  );
}
