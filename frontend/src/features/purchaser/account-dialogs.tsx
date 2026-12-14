import { useEffect, useState, type ReactNode } from 'react';
import { Button, Input, Modal } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { newIdempotencyKey } from '../../lib/idempotency';
import { adjustAccount, getOwnOpenShift, giveAdvance, settleAccount, type OwnShiftForAdvance } from './api';
import { balanceRs, checkAmount, paisaOr0, rs, toMoney } from './cash';
import { ADJUST_TEXT, ADVANCE_TEXT, SETTLE_TEXT } from './messages';
import { describeMoneyError, isRetryable } from './money-errors';
import { checkFreeText, oneLine } from './text';
import type { MoneyResult } from './types';

/**
 * The ERP dialogs of a purchaser account (pur-2-contract 13.2): Give advance
 * (hand, or the giver's own open POS drawer), Settle (sends the balance seen
 * as `expected_balance`), Adjust (direction, amount, reason). Each dialog
 * keeps one Idempotency-Key until it succeeds or is closed (8.1), so Retry
 * after a lost answer writes once.
 */
export interface AccountTarget {
  id: string;
  name: string;
}

const NOTE_MAX = 300;
const RETRY_NOTE = 'The entry did not reach the server (or its answer was lost). Retry saves it once — never twice.';

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-[13px] font-medium text-danger-700">
      {children}
    </p>
  );
}

function Choice({ name, checked, disabled, onChange, label, hint }: { name: string; checked: boolean; disabled?: boolean; onChange: () => void; label: string; hint?: string | undefined }) {
  return (
    <label
      className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-control border px-3 py-2 text-[13.5px] ${
        checked ? 'border-action bg-canvas-sunken' : 'border-line-strong bg-canvas'
      } ${disabled ? 'cursor-not-allowed opacity-60' : 'hover:bg-canvas-hover'}`}
    >
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} className="mt-0.5 h-4 w-4 accent-action" />
      <span className="flex flex-col">
        <span className="font-semibold text-ink">{label}</span>
        {hint ? <span className="text-[12.5px] text-ink-muted">{hint}</span> : null}
      </span>
    </label>
  );
}

// --- Give advance (8.6) ------------------------------------------------------------------------------

type ShiftState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; shift: OwnShiftForAdvance | null };

export function GiveAdvanceDialog({
  purchaser,
  canHand,
  canDrawer,
  onDone,
  onClose,
}: {
  purchaser: AccountTarget;
  /** purchaser.advance.give */
  canHand: boolean;
  /** purchaser.advance.drawer and pos.cash.inout */
  canDrawer: boolean;
  onDone: (result: MoneyResult) => void;
  onClose: () => void;
}) {
  const [source, setSource] = useState<'HAND' | 'POS_DRAWER' | null>(canHand ? 'HAND' : null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [saving, setSaving] = useState(false);
  const [shift, setShift] = useState<ShiftState | null>(canDrawer ? { status: 'loading' } : null);
  const [shiftToken, setShiftToken] = useState(0);
  const [key] = useState(newIdempotencyKey);

  useEffect(() => {
    if (!canDrawer) return undefined;
    let ignore = false;
    getOwnOpenShift().then(
      answer => {
        if (ignore) return;
        const open = answer.shift && answer.shift.status === 'OPEN' ? answer.shift : null;
        setShift({ status: 'live', shift: open });
        setSource(current => {
          if (open) return current ?? 'POS_DRAWER';
          return current === 'POS_DRAWER' ? (canHand ? 'HAND' : null) : current;
        });
      },
      (failure: unknown) => {
        if (!ignore) setShift({ status: 'error', message: describeMoneyError(failure) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [canDrawer, canHand, shiftToken]);

  const openShift = shift?.status === 'live' ? shift.shift : null;
  const drawer = openShift ? paisaOr0(openShift.figures.expected_cash) : null;
  const max = source === 'POS_DRAWER' && drawer !== null ? drawer : undefined;
  const checked = checkAmount(amount, max);
  const amountError = checked && 'error' in checked ? (source === 'POS_DRAWER' && max !== undefined ? ADVANCE_TEXT.onlyInDrawer(rs(max)) : checked.error) : undefined;
  const noteCheck = checkFreeText(note, 'Note', { min: 3, max: NOTE_MAX, optional: true });
  const noteError = 'error' in noteCheck ? noteCheck.error : undefined;
  const valid = source !== null && checked !== null && 'paisa' in checked && !noteError && (source === 'HAND' || openShift !== null);
  const fromText = source === 'POS_DRAWER' && openShift ? ADVANCE_TEXT.fromCounter(openShift.counter_name) : ADVANCE_TEXT.fromHand;

  async function give() {
    if (!valid || !checked || !('paisa' in checked) || !source) return;
    setSaving(true);
    setError(null);
    setRetry(false);
    try {
      const body = { amount: toMoney(checked.paisa), source, ...('value' in noteCheck && noteCheck.value ? { note: noteCheck.value } : {}) };
      onDone(await giveAdvance(purchaser.id, body, key));
    } catch (failure) {
      if (isRetryable(failure)) {
        // Stay on the confirmation: Retry sends the same request with the same key.
        setRetry(true);
        setError(RETRY_NOTE);
      } else {
        setConfirming(false);
        setError(describeMoneyError(failure));
        if (failure instanceof ApiError) {
          if (failure.code === 'CASH_OUT_EXCEEDS_DRAWER' && typeof failure.details?.expected_cash === 'string' && openShift) {
            const cash = failure.details.expected_cash;
            setShift({ status: 'live', shift: { ...openShift, figures: { ...openShift.figures, expected_cash: cash } } });
          }
          if (failure.code === 'NO_OPEN_SHIFT' || failure.code === 'SHIFT_NOT_OPEN') setShiftToken(value => value + 1);
        }
      }
    } finally {
      setSaving(false);
    }
  }

  let drawerHint: string | undefined;
  if (shift?.status === 'loading') drawerHint = ADVANCE_TEXT.drawerLoading;
  else if (shift?.status === 'error') drawerHint = shift.message;
  else if (openShift && drawer !== null) drawerHint = ADVANCE_TEXT.drawerShift(openShift.counter_name, rs(drawer));
  else drawerHint = ADVANCE_TEXT.openShiftFirst;

  return (
    <Modal
      open
      size="small"
      title={ADVANCE_TEXT.title(purchaser.name)}
      onClose={onClose}
      dismissible={!saving}
      footer={
        confirming ? (
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={saving}>
              {ADVANCE_TEXT.back}
            </Button>
            <Button onClick={() => void give()} loading={saving}>
              {retry ? 'Retry' : ADVANCE_TEXT.give}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => setConfirming(true)} disabled={!valid}>
              {ADVANCE_TEXT.give}
            </Button>
          </>
        )
      }
    >
      {confirming && checked && 'paisa' in checked ? (
        <div className="flex flex-col gap-3">
          <p className="text-[15px] font-semibold text-ink" data-testid="advance-confirm">
            {ADVANCE_TEXT.confirm(rs(checked.paisa), purchaser.name, fromText)}
          </p>
          {error ? <ErrorLine>{error}</ErrorLine> : null}
        </div>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={event => {
            event.preventDefault();
            if (valid) setConfirming(true);
          }}
        >
          <Input label={ADVANCE_TEXT.amount} inputMode="decimal" autoComplete="off" value={amount} onChange={event => setAmount(event.target.value)} error={amountError} required autoFocus data-autofocus />
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-xs font-semibold text-ink">{ADVANCE_TEXT.from}</legend>
            {canHand ? <Choice name="advance-source" checked={source === 'HAND'} onChange={() => setSource('HAND')} label={ADVANCE_TEXT.hand} /> : null}
            {canDrawer ? (
              <Choice
                name="advance-source"
                checked={source === 'POS_DRAWER'}
                disabled={!openShift}
                onChange={() => setSource('POS_DRAWER')}
                label={ADVANCE_TEXT.drawer}
                hint={drawerHint}
              />
            ) : null}
          </fieldset>
          <Input label={ADVANCE_TEXT.note} value={note} maxLength={NOTE_MAX + 20} onChange={event => setNote(oneLine(event.target.value))} error={noteError} />
          {error ? <ErrorLine>{error}</ErrorLine> : null}
          <button type="submit" hidden />
        </form>
      )}
    </Modal>
  );
}

// --- Settle (8.7) --------------------------------------------------------------------------------------

export function SettleDialog({
  purchaser,
  balance: initialBalance,
  onDone,
  onBalanceChanged,
  onClose,
}: {
  purchaser: AccountTarget;
  balance: string;
  onDone: (result: MoneyResult) => void;
  /** 409 BALANCE_CHANGED: the new balance, for the screen behind. */
  onBalanceChanged: (balance: string) => void;
  onClose: () => void;
}) {
  const [balance, setBalance] = useState(initialBalance);
  const balancePaisa = paisaOr0(balance);
  const full = balancePaisa < 0n ? -balancePaisa : balancePaisa;
  const [amount, setAmount] = useState(() => toMoney(full));
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [saving, setSaving] = useState(false);
  const [key] = useState(newIdempotencyKey);
  const checked = checkAmount(amount, full);
  const noteCheck = checkFreeText(note, 'Note', { min: 1, max: NOTE_MAX, optional: true });
  const noteError = 'error' in noteCheck ? noteCheck.error : undefined;
  const valid = full > 0n && checked !== null && 'paisa' in checked && !noteError;
  const settled = checked && 'paisa' in checked ? checked.paisa : 0n;
  const after = balancePaisa > 0n ? balancePaisa - settled : balancePaisa + settled;

  async function settle() {
    if (!valid || !checked || !('paisa' in checked)) return;
    setSaving(true);
    setError(null);
    setRetry(false);
    try {
      const body = { expected_balance: balance, amount: toMoney(checked.paisa), ...('value' in noteCheck && noteCheck.value ? { note: noteCheck.value } : {}) };
      onDone(await settleAccount(purchaser.id, body, key));
    } catch (failure) {
      if (isRetryable(failure)) {
        setRetry(true);
        setError(RETRY_NOTE);
      } else {
        setError(describeMoneyError(failure));
        if (failure instanceof ApiError && (failure.code === 'BALANCE_CHANGED' || failure.code === 'SETTLEMENT_TOO_LARGE') && typeof failure.details?.balance === 'string') {
          const next = failure.details.balance;
          setBalance(next);
          const nextPaisa = paisaOr0(next);
          setAmount(toMoney(nextPaisa < 0n ? -nextPaisa : nextPaisa));
          onBalanceChanged(next);
        }
        if (failure instanceof ApiError && failure.code === 'NOTHING_TO_SETTLE') {
          setBalance('0.00');
          setAmount('0.00');
          onBalanceChanged('0.00');
        }
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={SETTLE_TEXT.title(purchaser.name)}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void settle()} loading={saving} disabled={!valid}>
            {retry ? 'Retry' : SETTLE_TEXT.save}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={event => {
          event.preventDefault();
          void settle();
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-control border border-line px-3 py-2">
            <p className="text-[12px] font-semibold text-ink-muted">{SETTLE_TEXT.balance}</p>
            <p className="text-[18px] font-extrabold tabular-nums text-ink" data-testid="settle-balance">
              {balanceRs(balancePaisa)}
            </p>
          </div>
          <div className="rounded-control border border-line px-3 py-2">
            <p className="text-[12px] font-semibold text-ink-muted">{SETTLE_TEXT.after}</p>
            <p className="text-[18px] font-extrabold tabular-nums text-ink" data-testid="settle-after">
              {balanceRs(after)}
            </p>
          </div>
        </div>
        {full > 0n ? (
          <p className="text-[14px] font-semibold text-ink" data-testid="settle-direction">
            {balancePaisa > 0n ? SETTLE_TEXT.returns(purchaser.name) : SETTLE_TEXT.pay(purchaser.name)}
          </p>
        ) : (
          <p className="text-[13.5px] text-ink-muted">{SETTLE_TEXT.nothing}</p>
        )}
        <Input
          label={SETTLE_TEXT.amount}
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={event => setAmount(event.target.value)}
          error={checked && 'error' in checked ? checked.error : undefined}
          hint={SETTLE_TEXT.amountHint(rs(full))}
          required
          disabled={full === 0n}
        />
        <Input label={SETTLE_TEXT.note} value={note} maxLength={NOTE_MAX + 20} onChange={event => setNote(oneLine(event.target.value))} error={noteError} />
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// --- Adjust (8.8) ----------------------------------------------------------------------------------------

export function AdjustDialog({
  purchaser,
  onDone,
  onClose,
}: {
  purchaser: AccountTarget;
  onDone: (result: MoneyResult) => void;
  onClose: () => void;
}) {
  const [direction, setDirection] = useState<'PLUS' | 'MINUS' | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [saving, setSaving] = useState(false);
  const [key] = useState(newIdempotencyKey);
  const checked = checkAmount(amount);
  const reasonCheck = checkFreeText(reason, 'Reason', { min: 3, max: NOTE_MAX });
  const reasonError = 'error' in reasonCheck && (showErrors || reason !== '') ? reasonCheck.error : undefined;
  const valid = direction !== null && checked !== null && 'paisa' in checked && 'value' in reasonCheck && reasonCheck.value !== null;

  async function save() {
    setShowErrors(true);
    if (!valid || !checked || !('paisa' in checked) || !('value' in reasonCheck) || !reasonCheck.value) return;
    setSaving(true);
    setError(null);
    setRetry(false);
    try {
      const signed = direction === 'MINUS' ? -checked.paisa : checked.paisa;
      onDone(await adjustAccount(purchaser.id, { amount: toMoney(signed), reason: reasonCheck.value }, key));
    } catch (failure) {
      if (isRetryable(failure)) {
        setRetry(true);
        setError(RETRY_NOTE);
      } else setError(describeMoneyError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={ADJUST_TEXT.title(purchaser.name)}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            {retry ? 'Retry' : ADJUST_TEXT.save}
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
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-xs font-semibold text-ink">
            {ADJUST_TEXT.direction}
            <span className="text-danger-600"> *</span>
          </legend>
          <Choice name="adjust-direction" checked={direction === 'PLUS'} onChange={() => setDirection('PLUS')} label={ADJUST_TEXT.plus} />
          <Choice name="adjust-direction" checked={direction === 'MINUS'} onChange={() => setDirection('MINUS')} label={ADJUST_TEXT.minus} />
          {showErrors && direction === null ? <ErrorLine>{ADJUST_TEXT.needDirection}</ErrorLine> : null}
        </fieldset>
        <Input
          label={ADJUST_TEXT.amount}
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={event => setAmount(event.target.value)}
          error={checked && 'error' in checked ? checked.error : showErrors && !checked ? 'Type the amount.' : undefined}
          required
        />
        <Input
          label={ADJUST_TEXT.reason}
          value={reason}
          maxLength={NOTE_MAX + 20}
          onChange={event => setReason(oneLine(event.target.value))}
          error={reasonError}
          hint={ADJUST_TEXT.reasonHint}
          required
        />
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
