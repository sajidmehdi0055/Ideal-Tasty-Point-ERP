import { formatPlain, fromPaisa, paisaOf, parseAmount } from '../../lib/money';
import { longDate } from './messages';
import { ACCOUNT_GROUPS, type Account, type OpeningBlocker, type OpeningEntry, type OpeningLineInput, type OpeningPreview, type OpeningSoftwareRow, type OpeningTypedAccount } from './types';

/* Mahir 10.2 opening balances (contract 3, 10): the pure steps between the preview and the page. Whole paisa, no floats. */

/** What the Owner typed, by account id. */
export type TypedAmounts = Readonly<Record<string, string>>;
export interface Sides {
  debit: bigint;
  credit: bigint;
}
export const REASON_MAX = 500;

const sidesOf = (amount: bigint): Sides => ({ debit: amount > 0n ? amount : 0n, credit: amount < 0n ? -amount : 0n });
/** An asset is typed under "Hamare paas", everything else under "Dena hai". */
export const typedUnder = (account: Pick<Account, 'account_group'>): keyof Sides => (account.account_group === 'ASSET' ? 'debit' : 'credit');

/** The typed amount on its side; a minus (a bank account below zero) puts it on the other side. Null when unreadable or empty. */
export function typedSides(account: Pick<Account, 'account_group'>, text: string): Sides | null {
  const minus = /^\s*[-−]/.test(text);
  const paisa = parseAmount(text.replace(/^\s*[-−]/, ''));
  if (paisa === null) return null;
  return sidesOf(minus === (typedUnder(account) === 'credit') ? paisa : -paisa);
}

const net = (row: { debit: string; credit: string }) => paisaOf(row.debit) - paisaOf(row.credit);

/** A correction starts with the saved amounts (0 where 0 was answered); an account without one stays empty and is asked again. */
export function typedFromSaved(preview: OpeningPreview): TypedAmounts {
  return Object.fromEntries(
    preview.typed_accounts.flatMap(account => {
      if (!account.saved) return [];
      const natural = typedUnder(account) === 'debit' ? net(account.saved) : -net(account.saved);
      return [[account.id, `${natural < 0n ? '-' : ''}${formatPlain(natural < 0n ? -natural : natural)}`]];
    }),
  );
}
const NOT_BY_HAND: readonly (string | null)[] = ['COUNTER_CASH', 'STOCK', 'OWNER_CAPITAL'];
const isHandRow = (account: Account) => account.party_kind === null && !NOT_BY_HAND.includes(account.system_key);

/** Saved typed rows whose account can no longer be typed (switched off since): a correction would leave them out. */
export function droppedRows(preview: OpeningPreview): OpeningEntry['rows'] {
  const ids = new Set(preview.typed_accounts.map(account => account.id));
  return (preview.saved_entry?.rows ?? []).filter(row => isHandRow(row.account) && !ids.has(row.account.id));
}

export type OpeningFormRow = { kind: 'software'; account: Account; row: OpeningSoftwareRow } | { kind: 'typed'; account: OpeningTypedAccount };

/**
 * Shown from the start: what must be answered, and the ordinary assets (machinery, advance; picture Year). Any other
 * account comes with "Khata shamil karein".
 */
const shownFromStart = (account: OpeningTypedAccount) => account.required || (account.account_group === 'ASSET' && account.system_key === null);

/** The rows of the form in chart order, and the accounts that can still be added. */
export function formRows(preview: OpeningPreview, typed: TypedAmounts, added: readonly string[]): { rows: OpeningFormRow[]; more: OpeningTypedAccount[] } {
  const isShown = (account: OpeningTypedAccount) => shownFromStart(account) || account.saved !== null || added.includes(account.id) || (typed[account.id] ?? '').trim() !== '';
  const rows: OpeningFormRow[] = [
    ...preview.software_rows.map(row => ({ kind: 'software' as const, account: row.account, row })),
    ...preview.typed_accounts.filter(isShown).map(account => ({ kind: 'typed' as const, account })),
  ];
  const group = (row: OpeningFormRow) => ACCOUNT_GROUPS.indexOf(row.account.account_group);
  rows.sort((a, b) => group(a) - group(b) || (a.account.code < b.account.code ? -1 : 1));
  return { rows, more: preview.typed_accounts.filter(account => !isShown(account)) };
}

/** The Owner's capital is the difference (contract 2): credit when we have more than we owe, else debit. Both totals are then equal. */
export function openingTotals(preview: OpeningPreview, typed: TypedAmounts): { capital: Sides; total: bigint } {
  const sides: Sides[] = [
    ...preview.software_rows.map(row => ({ debit: paisaOf(row.debit), credit: paisaOf(row.credit) })),
    ...preview.typed_accounts.map(account => typedSides(account, typed[account.id] ?? '') ?? { debit: 0n, credit: 0n }),
  ];
  const debit = sides.reduce((sum, side) => sum + side.debit, 0n);
  const credit = sides.reduce((sum, side) => sum + side.credit, 0n);
  return { capital: sidesOf(credit - debit), total: debit > credit ? debit : credit };
}

export interface OpeningChange {
  /** Null for the Owner's capital when the saved entry had none. */
  account: Account | null;
  before: Sides;
  after: Sides;
}
const NOTHING: Sides = { debit: 0n, credit: 0n };

/**
 * A correction: every account whose figure is another one than in the saved entry (contract 5). The software's own come
 * first, stock before all: nobody typed those. Then the typed ones, then the Owner's capital.
 */
export function openingChanges(preview: OpeningPreview, typed: TypedAmounts): OpeningChange[] {
  if (!preview.saved_entry) return [];
  const before = new Map(preview.saved_entry.rows.map(row => [row.account.id, { account: row.account, sides: { debit: paisaOf(row.debit), credit: paisaOf(row.credit) } }]));
  const after = new Map<string, { account: Account; sides: Sides }>([
    ...preview.software_rows.map(row => [row.account.id, { account: row.account, sides: { debit: paisaOf(row.debit), credit: paisaOf(row.credit) } }] as const),
    ...preview.typed_accounts.map(account => [account.id, { account, sides: typedSides(account, typed[account.id] ?? '') ?? NOTHING }] as const),
  ]);
  const isCapital = (account: Account) => account.system_key === 'OWNER_CAPITAL';
  const saved = [...before.values()].find(row => isCapital(row.account));
  const rank = ({ account }: OpeningChange) => (account!.system_key === 'STOCK' ? 0 : isHandRow(account!) ? 2 : 1);
  const accounts = [...new Map([...before, ...after]).values()].map(row => row.account).filter(account => !isCapital(account));
  return [
    ...accounts.map(account => ({ account, before: before.get(account.id)?.sides ?? NOTHING, after: after.get(account.id)?.sides ?? NOTHING })).sort((a, b) => rank(a) - rank(b)),
    { account: saved?.account ?? null, before: saved?.sides ?? NOTHING, after: openingTotals(preview, typed).capital },
  ].filter(change => change.before.debit !== change.after.debit || change.before.credit !== change.after.credit);
}

/** One line per typed account; an account left empty is not sent. */
export function openingLines(preview: OpeningPreview, typed: TypedAmounts): OpeningLineInput[] {
  return preview.typed_accounts.flatMap((account): OpeningLineInput[] => {
    const sides = typedSides(account, typed[account.id] ?? '');
    if (!sides) return [];
    if (sides.debit === 0n && sides.credit === 0n) return [{ account_id: account.id, [typedUnder(account)]: '0.00' }];
    return [sides.debit > 0n ? { account_id: account.id, debit: fromPaisa(sides.debit) } : { account_id: account.id, credit: fromPaisa(sides.credit) }];
  });
}

/** What stops the save on this row, or null. */
export function amountProblem(account: OpeningTypedAccount, text: string): string | null {
  if (text.trim() === '') return account.required ? 'Raqam likhein, na ho to 0.' : null;
  return typedSides(account, text) ? null : 'Raqam aise likhein: 40000 ya 99.50.';
}

/** Names the list of left out stock: a tick given for one list does not count for another. */
export const stockListKey = (preview: OpeningPreview) => JSON.stringify(preview.unvalued_stock.map(row => [row.item_id, row.location_id, row.quantity, row.reason]));

/** The accounts whose software figure is another one now (OPENING_FIGURES_CHANGED). */
export function changedAccounts(before: OpeningPreview, after: Pick<OpeningPreview, 'software_rows'>): string[] {
  const shown = (row: OpeningSoftwareRow | undefined) => (row ? JSON.stringify([row.debit, row.credit, row.parts.map(part => [part.id, part.debit, part.credit])]) : '');
  const old = new Map(before.software_rows.map(row => [row.account.id, row]));
  const now = new Map(after.software_rows.map(row => [row.account.id, row]));
  return [...new Map([...old, ...now]).values()].filter(row => shown(old.get(row.account.id)) !== shown(now.get(row.account.id))).map(row => row.account.name);
}

const SYSTEM_SOURCES: Record<string, string> = {
  COUNTER_CASH: 'Cashier ki aakhri ginti se (khud)',
  CUSTOMERS: 'Customers ki list se (khud)',
  RIDER_CASH: 'Riders ke hisab se (khud)',
  RIDER_DEBT: 'Riders ke hisab se (khud)',
  SUPPLIERS: 'Suppliers ki list se (khud)',
  STOCK: 'Stock ki ginti se (khud)',
  OWNER_CAPITAL: 'Baqi raqam (khud)',
};
/** "Raqam kahan se" (contract 10). */
export function sourceText(account: Account): string {
  const system = account.system_key ? SYSTEM_SOURCES[account.system_key] : undefined;
  if (system) return system;
  if (account.money_kind === 'BANK') return 'Bank statement se';
  if (account.money_kind === 'WALLET') return 'App ka balance';
  if (account.money_kind === 'CASH') return 'Ginti karke';
  return 'Andaza, aap batayein';
}

/** Why the server would refuse a save now, and what to do first (contract 9 `blocked_by`). */
export function blockerText(code: OpeningBlocker, preview: OpeningPreview): string {
  const start = longDate(preview.start_date);
  switch (code) {
    case 'OPENING_TOO_EARLY':
      return `Hisaab ${start} se shuru hota hai. Us din se pehle save nahi ho sakta.`;
    case 'MONTH_LOCKED':
      return `${start} ka mahina band hai. Pehle upar "Mahine" mein use dobara kholein.`;
    case 'ENTRIES_BEFORE_START':
      return `${start} se pehle ki koi entry abhi hisaab mein hai, ya Owner ki OK ka intezar kar rahi hai. Pehle us ki ulti entry karein ya use radd karein.`;
    case 'OPENING_DAY_NOT_CLOSED':
      return `${preview.open_day_date ? longDate(preview.open_day_date) : 'Shuru ke din se pehle'} ka business day abhi khula hai. Pehle use band karein.`;
    default:
      return `Abhi save nahi ho sakta (${String(code)}).`;
  }
}
