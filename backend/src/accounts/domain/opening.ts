import { z } from 'zod';
import { AppError } from '../../errors.js';
import { requestHash } from '../../platform/idempotency/idempotency.js';
import { money, paisa, signedPaisa } from '../../platform/text/money.js';
import { plainText } from '../../platform/text/plain-text.js';
import { idSchema, rupees } from '../../platform/validation/schemas.js';
import type { SystemKey } from './chart.js';
import type { Account, EntryState } from './ledger.js';

/**
 * Mahir parity slice 10.2, opening balances (docs/engineering/mahir-10.2-opening-balances-contract.md): request schema,
 * answer shapes, and the pure steps from the read figures of POS and Inventory to the lines of the opening entry.
 * Debit = "Hamare paas", credit = "Dena hai". Money travels as decimal strings; sums are exact (whole paisa).
 */

/** Contract 2: an opening entry and its reversal (the database refuses more). */
export const OPENING_MAX_LINES = 5000;

/* ---------- request ---------- */

const openingLineSchema = z.object({ account_id: idSchema, debit: rupees('debit').optional(), credit: rupees('credit').optional() }).strict()
  .refine(line => (line.debit === undefined) !== (line.credit === undefined), 'Send exactly one of debit and credit (0 is allowed)');
export type OpeningLineInput = z.infer<typeof openingLineSchema>;

export const openingInputSchema = z.object({
  /** Both as the preview answered them. */
  cut_off_at: z.iso.datetime({ precision: 3 }),
  figures_hash: z.string().regex(/^[0-9a-f]{64}$/),
  lines: z.array(openingLineSchema).max(OPENING_MAX_LINES)
    .refine(lines => new Set(lines.map(line => line.account_id)).size === lines.length, 'One line per account'),
  accept_unvalued_stock: z.boolean().default(false),
  /** A correction: the opening entry it replaces, and why. */
  replaces_entry_id: idSchema.optional(),
  reason: plainText('reason', 1, 500).optional(),
}).strict().refine(value => (value.replaces_entry_id === undefined) === (value.reason === undefined),
  { message: 'A correction needs replaces_entry_id and reason together', path: ['reason'] });
export type OpeningInput = z.infer<typeof openingInputSchema>;

/* ---------- answers ---------- */

/** One counter, customer, supplier or rider of a software row; exactly one side is above zero (a counter counted at 0: none). */
export interface OpeningPart {
  id: string;
  name: string;
  debit: string;
  credit: string;
  /** Counter cash only: when that shift was closed and its cash counted; else null. */
  counted_at: string | null;
}
export interface OpeningSoftwareRow {
  account: Account;
  debit: string;
  credit: string;
  /** The names behind the row; empty for stock. */
  parts: OpeningPart[];
}
/** Stock that is in no total: no rate, or a quantity below zero. `location_name` null: on the way between places. */
export interface UnvaluedStock {
  item_id: string;
  item_code: string;
  item_name: string;
  location_id: string | null;
  location_name: string | null;
  quantity: string;
  reason: 'NO_RATE' | 'MINUS';
}
export interface OpeningFigures {
  start_date: string;
  cut_off_at: string;
  /** SHA-256 of the software figures; the save compares it. */
  figures_hash: string;
  /** Counter cash, customers, suppliers and stock always; the two rider accounts and Due orders only when not 0. */
  software_rows: OpeningSoftwareRow[];
  unvalued_stock: UnvaluedStock[];
}
export interface OpeningTypedAccount extends Account {
  /** Cash, bank, wallet and office cash: the save needs a line for it, 0 allowed. */
  required: boolean;
  /**
   * A correction: what the saved entry says of it, so that the page can start with it. A money account without a line was
   * answered 0. null: a first entry, an account that was not in the saved one, or one that was made (or changed) later.
   */
  saved: OpeningAmounts | null;
}
export interface OpeningAmounts { debit: string; credit: string }
export const OPENING_BLOCKERS = ['OPENING_TOO_EARLY', 'MONTH_LOCKED', 'ENTRIES_BEFORE_START', 'OPENING_DAY_NOT_CLOSED'] as const;
export type OpeningBlocker = typeof OPENING_BLOCKERS[number];
export interface OpeningPreview extends OpeningFigures {
  typed_accounts: OpeningTypedAccount[];
  /** The saved opening entry a new save would correct; null = the first one. */
  replaces_entry_id: string | null;
  /** That entry with its figure per account and the Owner's capital, to show old and new side by side; null = the first one. */
  saved_entry: OpeningEntry | null;
  /** The codes that would refuse a save now. */
  blocked_by: OpeningBlocker[];
  /** The business day before the start day that is still open. */
  open_day_date: string | null;
}
export interface OpeningRow {
  account: Account;
  debit: string;
  credit: string;
  /** On the stock row: how many items were left out. */
  remark: string | null;
}
export interface OpeningEntry {
  id: string;
  number: string;
  entry_date: string;
  cut_off_at: string;
  state: EntryState;
  created_by_name: string | null;
  created_at: string;
  rows: OpeningRow[];
  totals: { debit: string; credit: string };
}
export interface OpeningBalances {
  /** The day of the saved entry, else the first day of the first open month; null when there is none. */
  start_date: string | null;
  entry: OpeningEntry | null;
}

/* ---------- figures ---------- */

export type PosPart = 'COUNTER_CASH' | 'CUSTOMER' | 'RIDER_CASH' | 'RIDER_DEBT' | 'DUE_ORDERS';
export interface PosFigure { part: PosPart; party_id: string | null; party_name: string | null; amount: string; counted_at: Date | null }
export interface SupplierFigure { supplier_id: string; supplier_name: string; amount: string }
export interface StockFigure {
  item_id: string; item_code: string; item_name: string; location_id: string | null; location_name: string | null;
  quantity: string; unit_cost: string | null; cost_source: string | null; value: string | null;
}
export interface RawFigures { pos: PosFigure[]; suppliers: SupplierFigure[]; stock: StockFigure[] }

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The figures in an order of their own, without names: renaming a customer changes no figure. */
export function figuresHash(startDate: string, raw: RawFigures): string {
  const rows = (values: (string | null)[][]) => values.map(value => JSON.stringify(value)).sort(byText);
  return requestHash('opening-figures', {
    start_date: startDate,
    pos: rows(raw.pos.map(x => [x.part, x.party_id, x.amount])),
    suppliers: rows(raw.suppliers.map(x => [x.supplier_id, x.amount])),
    stock: rows(raw.stock.map(x => [x.item_id, x.location_id, x.quantity, x.unit_cost, x.cost_source, x.value])),
  });
}

/** > 0 on the debit side, < 0 on the credit side. */
const sides = (amount: bigint) => ({ debit: money(amount > 0n ? amount : 0n), credit: money(amount < 0n ? -amount : 0n) });
const totalOf = (rows: readonly { debit: string; credit: string }[]) => ({
  debit: rows.reduce((sum, row) => sum + paisa(row.debit), 0n), credit: rows.reduce((sum, row) => sum + paisa(row.credit), 0n),
});

export function openingFigures(startDate: string, cutOffAt: string, raw: RawFigures, chart: readonly Account[]): OpeningFigures {
  const account = (key: SystemKey): Account => {
    const found = chart.find(a => a.system_key === key);
    if (!found) throw new Error(`The chart has no account ${key}`);
    return found;
  };
  const named = (key: SystemKey, people: { id: string; name: string; amount: bigint; countedAt?: Date | null }[]): OpeningSoftwareRow => {
    const parts = people.map(({ id, name, amount, countedAt }) => ({ id, name, ...sides(amount), counted_at: countedAt?.toISOString() ?? null })).sort((a, b) => byText(a.name, b.name) || byText(a.id, b.id));
    const total = totalOf(parts);
    return { account: account(key), debit: money(total.debit), credit: money(total.credit), parts };
  };
  const plain = (key: SystemKey, amount: bigint): OpeningSoftwareRow => ({ account: account(key), ...sides(amount), parts: [] });
  const people = (part: PosPart) => raw.pos.filter(x => x.part === part)
    .map(x => ({ id: x.party_id!, name: x.party_name!, amount: signedPaisa(x.amount), countedAt: x.counted_at }));
  const rows = [
    named('COUNTER_CASH', people('COUNTER_CASH')),
    named('RIDER_CASH', people('RIDER_CASH')),
    named('CUSTOMERS', people('CUSTOMER')),
    named('RIDER_DEBT', people('RIDER_DEBT')),
    // UI Counter 7: without names (a Due order may have a typed name only).
    plain('DUE_ORDERS', raw.pos.filter(x => x.part === 'DUE_ORDERS').reduce((sum, x) => sum + signedPaisa(x.amount), 0n)),
    plain('STOCK', raw.stock.reduce((sum, x) => sum + (x.value === null ? 0n : signedPaisa(x.value)), 0n)),
    // The list says what we owe him: the credit side.
    named('SUPPLIERS', raw.suppliers.map(x => ({ id: x.supplier_id, name: x.supplier_name, amount: -signedPaisa(x.amount) }))),
  ];
  return {
    start_date: startDate, cut_off_at: cutOffAt, figures_hash: figuresHash(startDate, raw),
    software_rows: rows.filter(row => (row.account.party_kind !== 'RIDER' || row.parts.length > 0)
      && (row.account.system_key !== 'DUE_ORDERS' || row.debit !== '0.00')),
    unvalued_stock: raw.stock.filter(x => x.value === null).map(x => ({
      item_id: x.item_id, item_code: x.item_code, item_name: x.item_name, location_id: x.location_id, location_name: x.location_name, quantity: x.quantity,
      reason: x.quantity.startsWith('-') ? 'MINUS' as const : 'NO_RATE' as const,
    })).sort((a, b) => byText(a.item_name, b.item_name) || byText(a.item_id, b.item_id) || byText(a.location_name ?? '', b.location_name ?? '')),
  };
}

/* ---------- accounts to type ---------- */

/** Written by the software here, or never part of an opening (contract 3, "Not typed"). */
const NOT_TYPED: readonly SystemKey[] = ['COUNTER_CASH', 'DUE_ORDERS', 'STOCK', 'OWNER_CAPITAL', 'OWNER_DRAWINGS', 'PAST_PROFIT', 'CASH_TO_SORT', 'BANK_TO_SORT'];

export function isTyped(account: Account): boolean {
  return account.active && account.party_kind === null && ['ASSET', 'LIABILITY', 'OWNER'].includes(account.account_group)
    && (account.system_key === null || !NOT_TYPED.includes(account.system_key));
}
export const typedAccounts = (chart: readonly Account[]): OpeningTypedAccount[] =>
  chart.filter(isTyped).map(account => ({ ...account, required: account.money_kind !== null, saved: null }));

/** For a correction: the saved amounts, and 0 for the accounts of `answeredZero`. */
export function withSaved(accounts: readonly OpeningTypedAccount[], entry: OpeningEntry, answeredZero: ReadonlySet<string>): OpeningTypedAccount[] {
  const rows = new Map(entry.rows.map(row => [row.account.id, { debit: row.debit, credit: row.credit }]));
  return accounts.map(account => ({ ...account, saved: rows.get(account.id) ?? (answeredZero.has(account.id) ? { debit: '0.00', credit: '0.00' } : null) }));
}

/** Contract 3: only accounts that are typed, and an answer for every money account. */
export function checkTypedLines(lines: readonly OpeningLineInput[], chart: readonly Account[]): void {
  const byId = new Map(chart.map(account => [account.id, account]));
  const named = (account: Account) => ({ id: account.id, code: account.code, name: account.name });
  for (const line of lines) {
    const account = byId.get(line.account_id);
    if (!account) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found', { account_id: line.account_id });
    if (!isTyped(account)) throw openingAccountNotTyped({ account: named(account) });
  }
  const given = new Set(lines.map(line => line.account_id));
  const missing = typedAccounts(chart).filter(account => account.required && !given.has(account.id)).map(named);
  if (missing.length > 0) {
    throw new AppError(400, 'OPENING_MONEY_MISSING', 'Every cash, bank and wallet account needs its balance; write 0 where there is none', { accounts: missing });
  }
}
export const openingAccountNotTyped = (details?: Record<string, unknown>) =>
  new AppError(400, 'OPENING_ACCOUNT_NOT_TYPED', 'The opening balance of this account is not typed here', details);

/* ---------- lines ---------- */

export interface OpeningLine {
  account_id: string; debit: string; credit: string; customer_id: string | null; supplier_id: string | null; rider_id: string | null; remark: string | null;
}

/** How many items the stock figure leaves out; null when none. */
function leftOutText(figures: OpeningFigures): string | null {
  const items = new Set(figures.unvalued_stock.map(x => x.item_id)).size;
  return items === 0 ? null : `${items} items ke baghair (rate nahi ya minus stock)`;
}
/** Also in the narration: a stock of 0 has no line that could carry the remark. */
export function openingNarration(figures: OpeningFigures): string {
  const without = leftOutText(figures);
  return `Purane baqaye${without === null ? '' : `, stock ${without}`}`;
}

/** The lines of the entry in chart order, one per name; the last one is the Owner's capital with the difference (contract 2). */
export function openingLines(figures: OpeningFigures, typed: readonly OpeningLineInput[], chart: readonly Account[]): OpeningLine[] {
  const without = leftOutText(figures);
  const software = new Map(figures.software_rows.map(row => [row.account.id, row]));
  const hand = new Map(typed.map(line => [line.account_id, line]));
  const line = (accountId: string, debit: string, credit: string, extra: Partial<OpeningLine> = {}): OpeningLine =>
    ({ account_id: accountId, debit, credit, customer_id: null, supplier_id: null, rider_id: null, remark: null, ...extra });
  const lines = chart.flatMap(account => {
    const row = software.get(account.id);
    if (row && account.party_kind !== null) {
      const id = (kind: Account['party_kind'], part: OpeningPart) => account.party_kind === kind ? part.id : null;
      return row.parts.map(part => line(account.id, part.debit, part.credit,
        { customer_id: id('CUSTOMER', part), supplier_id: id('SUPPLIER', part), rider_id: id('RIDER', part) }));
    }
    if (row) {
      return [line(account.id, row.debit, row.credit, { remark: account.system_key === 'STOCK' ? without : null })];
    }
    const own = hand.get(account.id);
    return own ? [line(account.id, own.debit ?? '0', own.credit ?? '0')] : [];
  }).filter(x => paisa(x.debit) !== 0n || paisa(x.credit) !== 0n);
  if (lines.length === 0) throw new AppError(400, 'OPENING_EMPTY', 'There is no opening balance to save: every amount is 0');
  const total = totalOf(lines);
  if (total.debit !== total.credit) {
    const capital = sides(total.credit - total.debit);
    lines.push(line(chart.find(account => account.system_key === 'OWNER_CAPITAL')!.id, capital.debit, capital.credit));
  }
  if (lines.length > OPENING_MAX_LINES) {
    throw new AppError(400, 'OPENING_TOO_MANY_LINES', `The opening entry has at most ${OPENING_MAX_LINES} lines`, { lines: lines.length, max_lines: OPENING_MAX_LINES });
  }
  return lines;
}
