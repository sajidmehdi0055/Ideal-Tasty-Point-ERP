import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Input, NoAccessState, useToast } from '../../design-system/components';
import { useCan, useCurrentUser } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { newIdempotencyKey } from '../../lib/idempotency';
import { PUR2_EXPENSE_KEY } from '../../lib/pending-send-owner';
import { safeStorageGet, safeStorageSet } from '../../lib/safe-storage';
import { recordExpense } from './api';
import { checkAmount, toMoney } from './cash';
import { addDays, BACK_DATE_DAYS, formatDay, isPlainDate, karachiToday } from './format';
import { forget } from './memory';
import { EXPENSE_TEXT } from './messages';
import { describeMoneyError, isRetryable } from './money-errors';
import { checkFreeText, oneLine } from './text';
import { Banner } from './ui';

/**
 * 13.1 Add expense (`/buy/account/expense`, purchaser.expense.record): amount,
 * reason (required), date (today; today − 2 … today, Asia/Karachi). One
 * Idempotency-Key per form, kept until success (a retry after a lost answer
 * records the expense once). The half-entered form survives the idle logout
 * in sessionStorage (`itp.pur2.expense`, the PUR-1 13.4 pattern); it is
 * cleared on success and on sign-out.
 */
export const EXPENSE_STORE_KEY = PUR2_EXPENSE_KEY;
export const REASON_MIN = 3;
export const REASON_MAX = 300;

interface StoredExpense {
  v: 1;
  userId: string;
  key: string;
  amount: string;
  reason: string;
  spentOn: string;
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function loadStored(userId: string): StoredExpense | null {
  const target = storage();
  const raw = target ? safeStorageGet(target, EXPENSE_STORE_KEY) : null;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredExpense>;
    if (parsed.v !== 1 || parsed.userId !== userId || typeof parsed.key !== 'string') return null;
    return {
      v: 1,
      userId,
      key: parsed.key,
      amount: typeof parsed.amount === 'string' ? parsed.amount : '',
      reason: typeof parsed.reason === 'string' ? parsed.reason : '',
      spentOn: typeof parsed.spentOn === 'string' ? parsed.spentOn : '',
    };
  } catch {
    return null;
  }
}

function clearStored(): void {
  try {
    storage()?.removeItem(EXPENSE_STORE_KEY);
  } catch {
    // Best-effort only.
  }
}

export function AddExpensePage({ now }: { now?: Date | undefined } = {}) {
  const can = useCan();
  if (!can('purchaser.expense.record')) return <NoAccessState title="No access to expenses" who="" message={NO_PERMISSION_MESSAGE} />;
  return <ExpenseForm now={now} />;
}

function ExpenseForm({ now }: { now: Date | undefined }) {
  const user = useCurrentUser();
  const toast = useToast();
  const navigate = useNavigate();
  const latest = karachiToday(now);
  const earliest = addDays(latest, -BACK_DATE_DAYS);
  const [restored] = useState(() => loadStored(user.id));
  const [form, setForm] = useState<StoredExpense>(
    () => restored ?? { v: 1, userId: user.id, key: newIdempotencyKey(), amount: '', reason: '', spentOn: latest },
  );
  const [showErrors, setShowErrors] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const target = storage();
    if (target) safeStorageSet(target, EXPENSE_STORE_KEY, JSON.stringify(form));
  }, [form]);

  const amount = checkAmount(form.amount);
  const reason = checkFreeText(form.reason, 'Reason', { min: REASON_MIN, max: REASON_MAX });
  const dateValid = isPlainDate(form.spentOn) && form.spentOn >= earliest && form.spentOn <= latest;
  const amountError = amount && 'error' in amount ? amount.error : showErrors && !amount ? EXPENSE_TEXT.needAmount : undefined;
  const reasonError = 'error' in reason ? (showErrors || form.reason !== '' ? reason.error : undefined) : undefined;
  const dateError = dateValid ? undefined : EXPENSE_TEXT.dateOutside(formatDay(earliest), formatDay(latest));

  function patch(next: Partial<StoredExpense>) {
    setForm(current => ({ ...current, ...next }));
  }

  async function save(event?: FormEvent) {
    event?.preventDefault();
    setShowErrors(true);
    if (!amount || 'error' in amount || 'error' in reason || !reason.value || !dateValid) return;
    setSaving(true);
    setNotice(null);
    setRetry(false);
    try {
      await recordExpense({ amount: toMoney(amount.paisa), reason: reason.value, spent_on: form.spentOn }, form.key);
      clearStored();
      forget(`account:${user.id}`);
      toast.success({ title: EXPENSE_TEXT.saved });
      navigate('/buy/account');
    } catch (failure) {
      if (isRetryable(failure)) {
        setRetry(true);
        setNotice(EXPENSE_TEXT.networkSave);
      } else setNotice(describeMoneyError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={event => void save(event)} noValidate aria-label={EXPENSE_TEXT.title}>
      <Link to="/buy/account" className="text-[13px] font-semibold text-primary-700 hover:underline">
        {EXPENSE_TEXT.back}
      </Link>
      {restored && (restored.amount || restored.reason) ? <Banner tone="info">{EXPENSE_TEXT.restored}</Banner> : null}
      <section className="flex flex-col gap-4 rounded-card border border-line bg-canvas px-4 py-4 shadow-card">
        <Input
          label={EXPENSE_TEXT.amount}
          inputMode="decimal"
          autoComplete="off"
          value={form.amount}
          onChange={event => patch({ amount: event.target.value })}
          error={amountError}
          required
          disabled={saving}
          className="h-11 text-[15px]"
        />
        <Input
          label={EXPENSE_TEXT.reason}
          value={form.reason}
          placeholder={EXPENSE_TEXT.reasonPlaceholder}
          maxLength={REASON_MAX + 20}
          onChange={event => patch({ reason: oneLine(event.target.value) })}
          error={reasonError}
          hint={EXPENSE_TEXT.reasonHint}
          required
          disabled={saving}
          className="h-11 text-[15px]"
        />
        <Input
          label={EXPENSE_TEXT.date}
          type="date"
          value={form.spentOn}
          min={earliest}
          max={latest}
          onChange={event => patch({ spentOn: event.target.value })}
          error={dateError}
          hint={EXPENSE_TEXT.dateHint(formatDay(earliest), formatDay(latest))}
          required
          disabled={saving}
          className="h-11 text-[15px]"
        />
      </section>
      {notice ? <Banner tone={retry ? 'warning' : 'danger'}>{notice}</Banner> : null}
      <Button type="submit" className="min-h-12 text-[15px]" loading={saving}>
        {EXPENSE_TEXT.save}
      </Button>
    </form>
  );
}
