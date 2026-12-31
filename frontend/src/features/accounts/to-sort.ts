import { formatPlain, fromPaisa, paisaOf, parseAmount } from '../../lib/money';
import { amountText } from '../purchasing/supplier-ledger/messages';
import { KIND_LABELS } from './messages';
import type { Account, SortInput, SortPair, ToSortLine } from './types';

/* Mahir 10.3 "To sort" (contract 6, 9): the pure steps between the list and a sorting entry. Whole paisa, no floats. */

export interface Pick {
  line: ToSortLine;
  /** How much of it is sorted now, as typed. */
  amount: string;
}
export interface Target {
  id: number;
  account: string;
  /** null: not typed, it takes what the other rows leave. */
  amount: string | null;
}
export interface SortDraft {
  picks: readonly Pick[];
  targets: readonly Target[];
  /** null: the proposed date. */
  date: string | null;
  narration: string;
}
export const EMPTY_DRAFT: SortDraft = { picks: [], targets: [{ id: 1, account: '', amount: null }], date: null, narration: '' };

/** A debit line: where did this money go. A credit line: where did it come from. */
export const isOut = (line: Pick['line']) => paisaOf(line.debit) > 0n;
export const newPick = (line: ToSortLine): Pick => ({ line, amount: formatPlain(paisaOf(line.left_amount)) });
export const canPick = (line: ToSortLine) => !line.reversal_waiting && paisaOf(line.left_amount) > 0n;

/** "Kya hua" of a line, from the rule that wrote it. */
export function lineTitle(line: ToSortLine): string {
  const out = isOut(line);
  switch (line.rule) {
    case 'C1':
      return 'Bill ki payment';
    case 'C3':
      return 'Rider ne pichle din ke order ka paisa diya';
    case 'C8':
      return 'Counter ka kharcha, khata nahi chuna';
    case 'C10':
      return out ? 'Cash out' : 'Cash in';
    case 'C11':
      return 'Udhaar ki wasooli';
    case 'C13':
      return 'Refund';
    case 'C14':
      return `Float pichli ginti se ${amountText(out ? line.debit : line.credit)} ${out ? 'kam' : 'zyada'}`;
    case 'P2':
      return 'Maal lete waqt supplier ko diya';
    case 'P4':
      return 'Supplier ko payment';
    case 'P5':
      return 'Supplier ne paisa wapas diya';
    case 'P6':
      return 'Supplier ka cheque';
    case 'P8':
      return 'Supplier ki payment, ulti entry';
    default:
      return KIND_LABELS[line.kind];
  }
}
export const lineReason = (line: ToSortLine) => line.remark ?? (line.rule === null ? (line.narration ?? '') : '');

/** Refusals that say the list is out of date: it is read again. */
export const READ_AGAIN: readonly string[] = ['ALREADY_SORTED', 'LINE_NOT_FOUND', 'ENTRY_NOT_POSTED'];

/* Mahir 10.4b: two lines that are very likely the same money. */

export const pairId = (pair: SortPair) => pair.lines.map(line => line.line_id).join(':');
/** A supplier line's remark is "SP-000058, Supplier A". */
export function paperOf(line: ToSortLine): { number: string; rest: string } {
  const [number = '', ...rest] = (line.remark ?? '').split(', ');
  return { number, rest: rest.join(', ') };
}
export const pairDate = (pair: SortPair) => (pair.lines[0].date > pair.lines[1].date ? pair.lines[0].date : pair.lines[1].date);
/** Both lines in full against each other: no other account is needed. */
export function pairInput(pair: SortPair, date: string): SortInput {
  const paper = pair.lines[1];
  const what = pair.lines[0].rule === 'P8' ? 'Supplier ki payment aur us ki ulti entry' : `${lineTitle(pair.lines[0])} aur ${lineTitle(paper)} ek hi paisa hai`;
  return {
    entry_date: date,
    narration: [what, paper.remark].filter(Boolean).join(': '),
    settles: pair.lines.map(line => ({ line_id: line.line_id, amount: pair.amount })),
    lines: [],
  };
}

/** Σ out − Σ in of the chosen amounts; unreadable ones count as zero (their field shows its own error on save). */
export function netOf(picks: readonly Pick[]): bigint {
  return picks.reduce((sum, { line, amount }) => sum + (isOut(line) ? 1n : -1n) * (parseAmount(amount) ?? 0n), 0n);
}
const size = (value: bigint) => (value < 0n ? -value : value);

/** The amounts of the accounts as the form shows them: the first untyped row takes what the typed ones leave. */
export function targetAmounts(targets: readonly Target[], net: bigint): string[] {
  const typed = targets.reduce((sum, target) => sum + (target.amount === null ? 0n : (parseAmount(target.amount) ?? 0n)), 0n);
  const rest = size(net) - typed;
  const follower = targets.findIndex(target => target.amount === null);
  return targets.map((target, index) => target.amount ?? (index === follower && rest > 0n ? formatPlain(rest) : ''));
}

export interface SortSums {
  /** What the accounts must hold together; 0: the lines clear each other. */
  chosen: bigint;
  told: bigint;
  difference: bigint;
}
export function sortSums(draft: SortDraft): SortSums {
  const net = netOf(draft.picks);
  const told = net === 0n ? 0n : targetAmounts(draft.targets, net).reduce((sum, amount) => sum + (parseAmount(amount) ?? 0n), 0n);
  return { chosen: size(net), told, difference: size(net) - told };
}

/** Every chosen amount is readable and both sides are equal: no account is needed. */
export const clearsItself = (picks: readonly Pick[]) => picks.every(pick => (parseAmount(pick.amount) ?? 0n) > 0n) && netOf(picks) === 0n;

/** Exactly two lines of opposite sides that are not equal yet: the smaller amount for both ("aapas mein barabar"). */
export function matchedPair(picks: readonly Pick[]): readonly Pick[] | null {
  const [first, second] = picks;
  if (picks.length !== 2 || !first || !second || isOut(first.line) === isOut(second.line)) return null;
  const [a, b] = [paisaOf(first.line.left_amount), paisaOf(second.line.left_amount)];
  const amount = formatPlain(a < b ? a : b);
  if (parseAmount(first.amount) === parseAmount(amount) && parseAmount(second.amount) === parseAmount(amount)) return null;
  return picks.map(pick => ({ ...pick, amount }));
}

/** Accounts a sorting entry may name: written by hand, and the cash difference for cash that is really gone. */
export function sortAccounts(accounts: readonly Account[], cash: boolean): Account[] {
  return accounts.filter(
    account =>
      account.active && account.party_kind === null && account.system_key !== 'CASH_TO_SORT' && account.system_key !== 'BANK_TO_SORT' && (account.hand_allowed || (cash && account.system_key === 'CASH_DIFFERENCE')),
  );
}

export const latestDate = (picks: readonly Pick[]) => picks.reduce((latest, { line }) => (line.date > latest ? line.date : latest), '');

export type SortErrors = Readonly<Record<string, string>>;
export const AMOUNT_HINT = 'Raqam likhein, maslan 4500 ya 99.50.';

/** The request, or what is still wrong, by field (`pick:<line>`, `account:<row>`, `amount:<row>`, `date`, `narration`, `form`). */
export function sortInput(draft: SortDraft, date: string, accounts: readonly Account[]): { input: SortInput } | { errors: SortErrors } {
  const errors: Record<string, string> = {};
  for (const { line, amount } of draft.picks) {
    const value = parseAmount(amount);
    if (value === null || value <= 0n) errors[`pick:${line.line_id}`] = AMOUNT_HINT;
    else if (value > paisaOf(line.left_amount)) errors[`pick:${line.line_id}`] = `Is line mein sirf ${amountText(line.left_amount)} baqi hai.`;
  }
  const net = netOf(draft.picks);
  const amounts = targetAmounts(draft.targets, net);
  const lines: SortInput['lines'] = [];
  if (net !== 0n) {
    draft.targets.forEach((target, index) => {
      const text = amounts[index]!;
      // An added row that was left empty is no line.
      if (!target.account && !text.trim() && draft.targets.length > 1) return;
      const value = parseAmount(text);
      if (!accounts.some(account => account.id === target.account)) errors[`account:${target.id}`] = 'Khata chunein.';
      if (value === null || value <= 0n) errors[`amount:${target.id}`] = AMOUNT_HINT;
      else lines.push({ account_id: target.account, [net > 0n ? 'debit' : 'credit']: fromPaisa(value) });
    });
    if (Object.keys(errors).length === 0 && sortSums(draft).difference !== 0n) errors.form = 'Farq 0 hona chahiye: jitna chuna hai utna hi batayein.';
  }
  const earliest = latestDate(draft.picks);
  if (!date) errors.date = 'Tareekh chunein.';
  else if (date < earliest) errors.date = 'Tareekh chuni hui line se pehle ki nahi ho sakti.';
  if (!draft.narration.trim()) errors.narration = 'Tafseel likhein.';
  if (Object.keys(errors).length > 0) return { errors };
  return {
    input: {
      entry_date: date,
      narration: draft.narration.trim(),
      settles: draft.picks.map(({ line, amount }) => ({ line_id: line.line_id, amount: fromPaisa(parseAmount(amount)!) })),
      lines,
    },
  };
}
