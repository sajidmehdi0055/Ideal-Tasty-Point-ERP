import { useState } from 'react';
import { Button, ErrorBox, Input, Select, useToast } from '../../design-system/components';
import { PlusIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { karachiToday } from '../../lib/format';
import { fromPaisa } from '../../lib/money';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { amountText, shortDay } from '../purchasing/supplier-ledger/messages';
import { getYears } from './api';
import { accountLabel, describeAccountsError, describeSortError, STATE_CHIP } from './messages';
import { Block } from './parts';
import { clearsItself, EMPTY_DRAFT, isOut, latestDate, lineReason, lineTitle, matchedPair, netOf, sortAccounts, sortInput, sortSums, targetAmounts, type Pick, type SortDraft, type SortErrors, type Target } from './to-sort';
import { MAX_ENTRY_LINES, NARRATION_MAX, type Account, type EntryDetail, type SortInput, type ToSortAccount } from './types';

const NO_ERRORS: SortErrors = {};
const paisaText = (value: bigint) => amountText(fromPaisa(value));
/** Refusals that say the list is out of date: it is read again, what was typed stays. */
const READ_AGAIN: readonly string[] = ['ALREADY_SORTED', 'LINE_NOT_FOUND', 'ENTRY_NOT_POSTED'];

interface SortFormProps {
  account: ToSortAccount;
  accounts: readonly Account[];
  /** At least one chosen line. */
  draft: SortDraft;
  onDraft: (update: (current: SortDraft) => SortDraft) => void;
  /**
   * Held by the page, because this form is left with its tab while an answer is still on its way: whether a save is
   * running, the last refusal, and the sending itself (one key per body until it is saved).
   */
  submitting: boolean;
  onSubmitting: (submitting: boolean) => void;
  formError: string | undefined;
  onFormError: (error: string | undefined) => void;
  onSend: (input: SortInput) => Promise<EntryDetail>;
  /** Read the list again. */
  onRead: () => void;
}

/**
 * "Sort karein" under the list (Mahir 10.3 contract 6; picture Sort): part amounts of the chosen lines, then the accounts
 * the money really went to or came from; lines that clear each other need none. The Owner's own entry counts at once,
 * everyone else's waits for him (PKQ-192).
 */
export function SortForm({ account, accounts, draft, onDraft, submitting, onSubmitting: setSubmitting, formError, onFormError: setFormError, onSend, onRead }: SortFormProps) {
  const can = useCan();
  const owner = can('accounts.entry.approve');
  const toast = useToast();
  const [errors, setErrors] = useState<SortErrors>(NO_ERRORS);

  // The line's own day while its month is open, else today. Who may not read the months gets the line's day; the server refuses a locked one.
  const seesYears = can('accounts.ledger.view') || can('accounts.period.lock');
  const years = useKeyedLoad(seesYears ? 'years' : null, getYears, describeAccountsError).load;
  const lineDay = latestDate(draft.picks);
  const month = years.status === 'live' ? years.data.years.flatMap(year => year.months).find(entry => entry.start_date <= lineDay && lineDay <= entry.end_date) : undefined;
  const date = draft.date ?? (month?.status === 'LOCKED' ? karachiToday() : lineDay);

  const net = netOf(draft.picks);
  const sums = sortSums(draft);
  const amounts = targetAmounts(draft.targets, net);
  // The lines clear each other: what went out is what came in.
  const cleared = clearsItself(draft.picks) ? netOf(draft.picks.filter(pick => isOut(pick.line))) : null;
  const pair = matchedPair(draft.picks);
  const usable = sortAccounts(accounts, account === 'CASH');
  const options = usable.map(entry => ({ value: entry.id, label: accountLabel(entry) }));

  function change(update: (current: SortDraft) => SortDraft) {
    setErrors(NO_ERRORS);
    setFormError(undefined);
    onDraft(update);
  }
  const setPick = (id: string, amount: string) => change(current => ({ ...current, picks: current.picks.map(pick => (pick.line.line_id === id ? { ...pick, amount } : pick)) }));
  const setTarget = (id: number, patch: Partial<Target>) => change(current => ({ ...current, targets: current.targets.map(target => (target.id === id ? { ...target, ...patch } : target)) }));

  async function save() {
    if (submitting) return;
    const checked = sortInput(draft, date, usable);
    setFormError(undefined);
    if ('errors' in checked) return setErrors(checked.errors);
    setErrors(NO_ERRORS);
    setSubmitting(true);
    try {
      const saved = await onSend(checked.input);
      toast.success({ title: `${saved.number}: ${STATE_CHIP[saved.state].label}`, detail: saved.narration });
      onDraft(() => EMPTY_DRAFT);
      onRead();
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : '';
      const today = karachiToday();
      if (code === 'MONTH_LOCKED' && date < today) {
        // The proposal falls back to today (contract 6); the user looks at it and saves again.
        onDraft(current => ({ ...current, date: today }));
        setFormError(`${describeSortError(failure)} Tareekh aaj ki kar di gayi hai, dekh kar dobara save karein.`);
      } else setFormError(describeSortError(failure));
      const { line_id: lineId, left_amount: left } = (failure instanceof ApiError && failure.details) || {};
      if (code === 'ALREADY_SORTED' && typeof left === 'string') {
        onDraft(current => ({ ...current, picks: current.picks.map(pick => (pick.line.line_id === lineId ? { ...pick, line: { ...pick.line, left_amount: left } } : pick)) }));
      }
      if (READ_AGAIN.includes(code)) onRead();
    } finally {
      setSubmitting(false);
    }
  }

  const pickName = ({ line }: Pick) => `${shortDay(line.date)}, ${lineReason(line) || lineTitle(line)}`;
  const count = draft.picks.length;
  return (
    <Block heading={`Sort karein, ${count} ${count === 1 ? 'line chuni hai' : 'lines chuni hain'}`} id="accounts-sort">
      <form
        aria-label="Sort karein"
        noValidate
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
        className="flex flex-col gap-4 px-4 pb-4"
      >
        {formError ? <ErrorBox>{formError}</ErrorBox> : null}
        <h3 className="text-sm font-bold text-ink">Chuni hui lines</h3>
        {draft.picks.map(pick => (
          <div key={pick.line.line_id} data-testid="sort-pick" className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 sm:grid-cols-[minmax(0,1fr)_200px_auto]">
            <div className="col-span-2 sm:col-span-1">
              <Input label={pickName(pick)} value={`Baqi ${amountText(pick.line.left_amount)}`} readOnly disabled />
            </div>
            <Input
              label="Kitna sort karna hai"
              aria-label={`${pickName(pick)}: kitna sort karna hai`}
              inputMode="decimal"
              value={pick.amount}
              onChange={event => setPick(pick.line.line_id, event.target.value)}
              error={errors[`pick:${pick.line.line_id}`]}
              disabled={submitting}
              className="bg-canvas text-right tabular-nums"
            />
            <Button
              variant="danger-text"
              size="xs"
              className="mt-[26px]"
              aria-label={`${pickName(pick)}: hatayein`}
              onClick={() => change(current => ({ ...current, picks: current.picks.filter(entry => entry.line.line_id !== pick.line.line_id) }))}
              disabled={submitting}
            >
              ✕
            </Button>
          </div>
        ))}
        {pair ? (
          <Button variant="secondary" size="sm" className="w-fit" onClick={() => change(current => ({ ...current, picks: pair }))} disabled={submitting}>
            Aapas mein barabar karein
          </Button>
        ) : null}
        {net === 0n ? (
          cleared ? <p className="text-[13.5px] font-semibold text-success-700">Yeh lines aapas mein barabar hain: kisi khate ki zaroorat nahi.</p> : null
        ) : (
          <>
            <h3 className="text-sm font-bold text-ink">{net > 0n ? 'Yeh paisa asal mein kahan gaya' : 'Yeh paisa asal mein kahan se aaya'}</h3>
            {draft.targets.map((target, index) => (
              <div key={target.id} data-testid="sort-target" className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 sm:grid-cols-[minmax(0,1fr)_200px_auto]">
                <div className="col-span-2 sm:col-span-1">
                  <Select
                    label="Khata"
                    aria-label={`Khata ${index + 1}`}
                    placeholder="Khata chunein"
                    options={options}
                    value={target.account}
                    onChange={event => setTarget(target.id, { account: event.target.value })}
                    error={errors[`account:${target.id}`]}
                    disabled={submitting}
                  />
                </div>
                <Input
                  label="Raqam (Rs)"
                  aria-label={`Raqam ${index + 1} (Rs)`}
                  inputMode="decimal"
                  value={amounts[index]}
                  onChange={event => setTarget(target.id, { amount: event.target.value })}
                  error={errors[`amount:${target.id}`]}
                  disabled={submitting}
                  className="bg-canvas text-right tabular-nums"
                />
                <Button
                  variant="danger-text"
                  size="xs"
                  className="mt-[26px]"
                  aria-label={`Khata ${index + 1} hatayein`}
                  onClick={() => change(current => ({ ...current, targets: current.targets.filter(entry => entry.id !== target.id) }))}
                  disabled={submitting || draft.targets.length === 1}
                >
                  ✕
                </Button>
              </div>
            ))}
            <Button
              variant="secondary"
              size="sm"
              className="w-fit"
              onClick={() => change(current => ({ ...current, targets: [...current.targets, { id: Math.max(...current.targets.map(target => target.id)) + 1, account: '', amount: null }] }))}
              disabled={submitting || draft.targets.length + count >= MAX_ENTRY_LINES}
            >
              <PlusIcon className="h-3.5 w-3.5" /> Aur khata
            </Button>
          </>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
          <Input label="Tareekh" type="date" min={lineDay} value={date} onChange={event => change(current => ({ ...current, date: event.target.value }))} error={errors.date} disabled={submitting} className="bg-canvas" />
          <Input label="Tafseel" value={draft.narration} maxLength={NARRATION_MAX} onChange={event => change(current => ({ ...current, narration: event.target.value }))} error={errors.narration} disabled={submitting} className="bg-canvas" />
        </div>
        {errors.form ? <ErrorBox>{errors.form}</ErrorBox> : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[13.5px] text-ink-secondary">
            <p aria-live="polite" data-testid="sort-sums" className="tabular-nums">
              {cleared ? `Gaya ${paisaText(cleared)} · Aaya ${paisaText(cleared)}` : `Chuna ${paisaText(sums.chosen)} · Bataya ${paisaText(sums.told)}`} · Farq <strong className={sums.difference === 0n ? 'text-success-700' : 'text-danger-600'}>{paisaText(sums.difference)}</strong>
            </p>
            {owner ? null : <p>Owner ki OK ke baad ginti hogi.</p>}
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => change(() => EMPTY_DRAFT)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              {owner ? 'Save karein' : 'Save, Owner ko bhejein'}
            </Button>
          </div>
        </div>
      </form>
    </Block>
  );
}
