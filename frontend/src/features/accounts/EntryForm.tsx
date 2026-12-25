import { useState } from 'react';
import { Button, Input, Select, useToast } from '../../design-system/components';
import { PlusIcon } from '../../design-system/icons';
import { useCan } from '../../lib/auth';
import { karachiToday } from '../../lib/format';
import { newIdempotencyKey } from '../../lib/idempotency';
import { fromPaisa, parseAmount } from '../pos/money';
import { amountText } from '../purchasing/supplier-ledger/messages';
import { ErrorBox } from '../purchasing/supplier-ledger/parts';
import { BillFilePicker, uploadBillFiles, type FileTransport } from '../stock/receiving/components/BillFiles';
import { createEntry, fetchEntryFile, uploadEntryFile } from './api';
import { accountLabel, describeAccountsError, KIND_LABELS, STATE_CHIP } from './messages';
import { HAND_KINDS, MAX_ENTRY_LINES, NARRATION_MAX, REFERENCE_MAX, REMARK_MAX, type Account, type AccountGroup, type EntryDetail, type EntryInput, type HandKind } from './types';

/** The voucher photos use the purchase bill's file code with the entry's routes and Roman Urdu texts. */
export const ENTRY_FILE_TRANSPORT: FileTransport = {
  upload: async (entryId, body, mediaType, key) => {
    const file = await uploadEntryFile(entryId, body, mediaType, key);
    return { ...file, uploaded_by_name: file.uploaded_by_name ?? '—' };
  },
  fetch: fetchEntryFile,
  describe: describeAccountsError,
  labels: { add: 'Photo lagayein', empty: 'Is entry par koi photo ya PDF nahi.' },
};

type SimpleKind = Exclude<HandKind, 'JOURNAL'>;
interface Side {
  side: 'debit' | 'credit';
  label: string;
  /** The accounts offered: these groups, or the one account the software knows by this key. */
  groups?: readonly AccountGroup[];
  systemKey?: string;
}
/**
 * The two accounts of the four simple tabs, in the order they are asked. Kharcha is the picture's; the other three
 * are not drawn there (reported as OPEN). The server takes any account that is written by hand: Journal offers them all.
 */
export const SIMPLE_FORMS: Record<SimpleKind, readonly [Side, Side]> = {
  EXPENSE: [
    { side: 'debit', label: 'Kis cheez ka kharcha', groups: ['EXPENSE'] },
    { side: 'credit', label: 'Paisa kahan se gaya', groups: ['ASSET'] },
  ],
  MONEY_IN: [
    { side: 'credit', label: 'Kis cheez ka paisa', groups: ['INCOME', 'OWNER', 'LIABILITY'] },
    { side: 'debit', label: 'Paisa kahan aaya', groups: ['ASSET'] },
  ],
  TRANSFER: [
    { side: 'credit', label: 'Kahan se', groups: ['ASSET'] },
    { side: 'debit', label: 'Kahan', groups: ['ASSET'] },
  ],
  OWNER_DREW: [
    { side: 'debit', label: 'Khata', systemKey: 'OWNER_DRAWINGS' },
    { side: 'credit', label: 'Paisa kahan se gaya', groups: ['ASSET'] },
  ],
};

interface JournalLine {
  id: number;
  account: string;
  debit: string;
  credit: string;
  remark: string;
}
const blankLine = (id: number): JournalLine => ({ id, account: '', debit: '', credit: '', remark: '' });
const AMOUNT_HINT = 'Raqam likhein, maslan 40000 ya 99.50.';

/** Σ of the typed amounts of one side, in paisa; unreadable ones count as zero (their line shows its own error on save). */
const sumOf = (lines: readonly JournalLine[], side: 'debit' | 'credit') => lines.reduce((sum, line) => sum + (parseAmount(line[side]) ?? 0n), 0n);

interface EntryFormProps {
  /** Every account of the branch (`GET /api/accounts/accounts`). */
  accounts: readonly Account[];
  onSaved: (saved: EntryDetail) => void;
}

/**
 * The form of "Hath se entry" (contract 7 `POST /entries`; picture Voucher). The four simple tabs make a two-line
 * entry; Journal takes two or more lines and saves only when both sides are equal (the server and the database check
 * it again). Photos go up right after the entry is saved, as the purchase bill's.
 */
export function EntryForm({ accounts, onSaved }: EntryFormProps) {
  const toast = useToast();
  const [kind, setKind] = useState<HandKind>('EXPENSE');
  const [date, setDate] = useState(() => karachiToday());
  const [chosen, setChosen] = useState<[string, string]>(['', '']);
  const [amount, setAmount] = useState('');
  const [narration, setNarration] = useState('');
  const [reference, setReference] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [lines, setLines] = useState<JournalLine[]>(() => [blankLine(1), blankLine(2)]);
  const [nextLine, setNextLine] = useState(3);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  // The Owner's own entry counts at once (PKQ-192 Q-7 a); everyone else's waits for him.
  const owner = useCan()('accounts.entry.approve');

  const usable = accounts.filter(account => account.active && account.hand_allowed);
  const optionsOf = (side: Side) =>
    usable.filter(account => (side.systemKey ? account.system_key === side.systemKey : side.groups!.includes(account.account_group))).map(account => ({ value: account.id, label: accountLabel(account) }));
  const simple = kind === 'JOURNAL' ? null : SIMPLE_FORMS[kind];
  const fixed = simple?.map(side => (side.systemKey ? (usable.find(account => account.system_key === side.systemKey) ?? null) : undefined)) ?? [];
  const accountOf = (index: 0 | 1) => (fixed[index] !== undefined ? fixed[index] : (usable.find(account => account.id === chosen[index]) ?? null));
  const paisa = parseAmount(amount);
  const journalDebit = sumOf(lines, 'debit');
  const journalCredit = sumOf(lines, 'credit');

  function clear(field: string) {
    setErrors(current => (current[field] ? { ...current, [field]: '' } : current));
    setFormError(undefined);
  }

  function changeKind(next: HandKind) {
    setKind(next);
    setChosen(['', '']);
    setErrors({});
    setFormError(undefined);
  }

  function reset() {
    setChosen(['', '']);
    setAmount('');
    setNarration('');
    setReference('');
    setFiles([]);
    setLines([blankLine(nextLine), blankLine(nextLine + 1)]);
    setNextLine(nextLine + 2);
    setErrors({});
    setFormError(undefined);
    setRequestKey(newIdempotencyKey());
  }

  function setLine(id: number, patch: Partial<JournalLine>) {
    setLines(current => current.map(line => (line.id === id ? { ...line, ...patch } : line)));
    setErrors({});
    setFormError(undefined);
  }

  function checked(): EntryInput | null {
    const found: Record<string, string> = {};
    if (!date) found.date = 'Tareekh chunein.';
    if (!narration.trim()) found.narration = 'Tafseel likhein.';
    const head = { kind, entry_date: date, narration: narration.trim(), ...(reference.trim() ? { reference: reference.trim() } : {}) };
    let entryLines: EntryInput['lines'] = [];
    if (simple) {
      const [first, second] = [accountOf(0), accountOf(1)];
      if (!first) found.account0 = 'Khata chunein.';
      if (!second) found.account1 = 'Khata chunein.';
      if (first && second && first.id === second.id) found.account1 = 'Dono khate alag hone chahiye.';
      if (paisa === null || paisa <= 0n) found.amount = AMOUNT_HINT;
      if (first && second && paisa !== null) {
        entryLines = [first, second].map((account, index) => ({ account_id: account.id, [simple[index]!.side]: fromPaisa(paisa) }));
        // Debit first, as the server's lines are read.
        entryLines.sort((a, b) => Number(b.debit !== undefined) - Number(a.debit !== undefined));
      }
    } else {
      const used = lines.filter(line => line.account || line.debit.trim() || line.credit.trim() || line.remark.trim());
      for (const line of used) {
        const [debit, credit] = [line.debit.trim(), line.credit.trim()];
        const value = parseAmount(debit || credit);
        if (!line.account) found[`line${line.id}`] = 'Khata chunein.';
        else if ((debit !== '') === (credit !== '') || value === null || value <= 0n) found[`line${line.id}`] = 'Dr ya Cr mein se ek taraf raqam likhein, zero se zyada.';
      }
      if (used.length < 2) found.journal = 'Journal mein kam az kam do lines likhein.';
      else if (Object.keys(found).every(key => !key.startsWith('line')) && journalDebit !== journalCredit) {
        found.journal = `Dono taraf ka total barabar nahi: Dr ${amountText(fromPaisa(journalDebit))}, Cr ${amountText(fromPaisa(journalCredit))}.`;
      }
      entryLines = used.map(line => ({
        account_id: line.account,
        ...(line.debit.trim() ? { debit: fromPaisa(parseAmount(line.debit) ?? 0n) } : { credit: fromPaisa(parseAmount(line.credit) ?? 0n) }),
        ...(line.remark.trim() ? { remark: line.remark.trim() } : {}),
      }));
    }
    setErrors(found);
    setFormError(undefined);
    return Object.keys(found).length > 0 ? null : { ...head, lines: entryLines };
  }

  async function save() {
    const input = checked();
    if (!input || submitting) return;
    setSubmitting(true);
    try {
      const saved = await createEntry(input, requestKey);
      const upload = files.length > 0 ? await uploadBillFiles(saved.id, files, ENTRY_FILE_TRANSPORT) : null;
      toast.success({ title: `${saved.number}: ${STATE_CHIP[saved.state].label}`, detail: `${KIND_LABELS[saved.kind]} · ${saved.narration}` });
      if (upload && upload.failed.length > 0) {
        toast.error({ title: 'Bill ki photo nahi lagi', detail: `${upload.failed.map(entry => entry.message).join(' ')} Entry khol kar photo dobara lagayein.` });
      }
      reset();
      onSaved(saved);
    } catch (error) {
      setFormError(describeAccountsError(error));
    } finally {
      setSubmitting(false);
    }
  }

  const summary =
    simple && paisa !== null && paisa > 0n && accountOf(0) && accountOf(1)
      ? [0, 1]
          .map(index => ({ account: accountOf(index as 0 | 1)!, side: simple[index]!.side }))
          .sort((a, b) => Number(b.side === 'debit') - Number(a.side === 'debit'))
          .map(({ account, side }) => `${account.name} ${side === 'debit' ? '+' : '−'}${amountText(fromPaisa(paisa))}`)
          .join(' · ')
      : '';
  const journalOptions = usable.map(account => ({ value: account.id, label: accountLabel(account) }));

  return (
    <>
      <div role="group" aria-label="Entry ki qisam" className="flex flex-wrap gap-2">
        {HAND_KINDS.map(value => (
          <Button key={value} variant={kind === value ? 'primary' : 'secondary'} aria-pressed={kind === value} onClick={() => changeKind(value)} disabled={submitting}>
            {KIND_LABELS[value]}
          </Button>
        ))}
      </div>
      <section className="rounded-card border border-line bg-canvas shadow-card">
        <form
          aria-label="Entry"
          noValidate
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
          className="flex flex-col gap-4 p-4"
        >
          {formError ? <ErrorBox>{formError}</ErrorBox> : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[150px_1fr_1fr_150px]">
            <Input
              label="Tareekh"
              type="date"
              value={date}
              onChange={event => {
                setDate(event.target.value);
                clear('date');
              }}
              error={errors.date || undefined}
              disabled={submitting}
            />
            {simple
              ? simple.map((side, index) =>
                  side.systemKey ? (
                    <Input key={side.label} label={side.label} value={fixed[index] ? accountLabel(fixed[index]) : ''} readOnly disabled error={errors[`account${index}`] || undefined} />
                  ) : (
                    <Select
                      key={`${kind}-${side.label}`}
                      label={side.label}
                      options={optionsOf(side)}
                      placeholder="Khata chunein"
                      value={chosen[index] ?? ''}
                      onChange={event => {
                        setChosen(current => (index === 0 ? [event.target.value, current[1]] : [current[0], event.target.value]));
                        clear(`account${index}`);
                      }}
                      error={errors[`account${index}`] || undefined}
                      disabled={submitting}
                    />
                  ),
                )
              : null}
            {simple ? (
              <Input
                label="Raqam (Rs)"
                inputMode="decimal"
                value={amount}
                onChange={event => {
                  setAmount(event.target.value);
                  clear('amount');
                }}
                error={errors.amount || undefined}
                disabled={submitting}
              />
            ) : null}
          </div>
          {simple ? null : (
            <div className="flex flex-col gap-2">
              <table aria-label="Journal ki lines" className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="text-left text-xs font-semibold text-ink-muted">
                    <th scope="col" className="pb-1.5 pr-2">Khata</th>
                    <th scope="col" className="w-[130px] pb-1.5 pr-2 text-right">Dr (Rs)</th>
                    <th scope="col" className="w-[130px] pb-1.5 pr-2 text-right">Cr (Rs)</th>
                    <th scope="col" className="pb-1.5 pr-2">Note</th>
                    <th scope="col" className="w-10 pb-1.5"><span className="sr-only">Hatayein</span></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, index) => {
                    const cell = 'h-10 w-full rounded-control border border-line-strong bg-canvas px-2.5 text-[13px] text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted';
                    const error = errors[`line${line.id}`];
                    return (
                      <tr key={line.id} data-testid="journal-line" className="align-top">
                        <td className="pb-2 pr-2">
                          <select aria-label={`Line ${index + 1}: khata`} aria-invalid={error ? true : undefined} value={line.account} onChange={event => setLine(line.id, { account: event.target.value })} disabled={submitting} className={cell}>
                            <option value="">Khata chunein</option>
                            {journalOptions.map(option => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          {error ? <p role="alert" className="pt-1 text-xs font-medium text-danger-600">{error}</p> : null}
                        </td>
                        <td className="pb-2 pr-2">
                          <input aria-label={`Line ${index + 1}: Dr`} inputMode="decimal" value={line.debit} onChange={event => setLine(line.id, { debit: event.target.value })} disabled={submitting} className={`${cell} text-right tabular-nums`} />
                        </td>
                        <td className="pb-2 pr-2">
                          <input aria-label={`Line ${index + 1}: Cr`} inputMode="decimal" value={line.credit} onChange={event => setLine(line.id, { credit: event.target.value })} disabled={submitting} className={`${cell} text-right tabular-nums`} />
                        </td>
                        <td className="pb-2 pr-2">
                          <input aria-label={`Line ${index + 1}: note`} value={line.remark} maxLength={REMARK_MAX} onChange={event => setLine(line.id, { remark: event.target.value })} disabled={submitting} className={cell} />
                        </td>
                        <td className="pb-2">
                          <Button variant="danger-text" size="xs" aria-label={`Line ${index + 1} hatayein`} onClick={() => setLines(current => current.filter(entry => entry.id !== line.id))} disabled={submitting || lines.length <= 2}>
                            ✕
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr data-testid="journal-total" className="font-bold text-ink">
                    <th scope="row" className="pr-2 text-left">Kul</th>
                    <td className="pr-4 text-right tabular-nums">{amountText(fromPaisa(journalDebit))}</td>
                    <td className="pr-4 text-right tabular-nums">{amountText(fromPaisa(journalCredit))}</td>
                    <td colSpan={2} className={journalDebit === journalCredit ? 'text-success-700' : 'text-danger-600'}>
                      {journalDebit === journalCredit ? (journalDebit > 0n ? 'Barabar' : '') : `Farq ${amountText(fromPaisa(journalDebit > journalCredit ? journalDebit - journalCredit : journalCredit - journalDebit))}`}
                    </td>
                  </tr>
                </tfoot>
              </table>
              {errors.journal ? <ErrorBox>{errors.journal}</ErrorBox> : null}
              <Button
                variant="secondary"
                size="sm"
                className="w-fit"
                disabled={submitting || lines.length >= MAX_ENTRY_LINES}
                onClick={() => {
                  setLines(current => [...current, blankLine(nextLine)]);
                  setNextLine(nextLine + 1);
                }}
              >
                <PlusIcon className="h-3.5 w-3.5" /> Line barhayein
              </Button>
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[2fr_1fr_1.4fr]">
            <Input
              label="Tafseel"
              value={narration}
              maxLength={NARRATION_MAX}
              onChange={event => {
                setNarration(event.target.value);
                clear('narration');
              }}
              error={errors.narration || undefined}
              disabled={submitting}
            />
            <Input label="Reference / cheque no." value={reference} maxLength={REFERENCE_MAX} onChange={event => setReference(event.target.value)} disabled={submitting} />
            <BillFilePicker files={files} onChange={setFiles} disabled={submitting} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span aria-live="polite" data-testid="entry-summary" className="text-[13.5px] text-ink-secondary">
              {summary}
            </span>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={reset} disabled={submitting}>
                Saaf karein
              </Button>
              <Button type="submit" loading={submitting}>
                {owner ? 'Save karein' : 'Save, Owner ko bhejein'}
              </Button>
            </div>
          </div>
        </form>
      </section>
    </>
  );
}
