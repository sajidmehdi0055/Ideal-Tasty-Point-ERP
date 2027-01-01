import { z } from 'zod';
import type { AccountsDueOrders } from '../../pos/application/accounts-read-contract.js';
import { num, text, type Cell } from '../../platform/text/csv.js';
import { money, signedPaisa } from '../../platform/text/money.js';
import { checkCells, CHECKS_CSV_COLUMNS, compared, type Compared, type CounterChecks, type PartyCheck, type PendingDay, type ToSortLine } from './counter.js';

/**
 * Mahir parity slice 10.4b, entries from purchase and stock (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3 to
 * 5): the events, the month-end food cost, the purchase tax setting, the proposed pairs and the checks S-6 and S-9. The posting
 * rules, the food cost formula and every sum over records are in the database; money travels as decimal strings.
 */

/* ---------- events ---------- */

export type EventKind = 'PURCHASE_BILL' | 'PURCHASE_RETURN' | 'SUPPLIER_PART' | 'SUPPLIER_OPENING' | 'WASTAGE';
export type EventStep = 'SAVED' | 'COUNTED' | 'REVERSED' | 'APPROVED';
/** The answers of acc_post_event (contract 3). */
export type EventAnswer = 'POSTED' | 'NOTHING_TO_POST' | 'ALREADY_POSTED' | 'EVENT_NOT_FOUND' | 'COUNTED_FIRST' | 'NO_OPENING' | 'NOT_SETTLED' | 'BUSY' | 'READ_ONLY_COPY';
/** A bill, return, supplier money, old balance or wastage without its entry yet. */
export interface PendingEvent {
  kind: EventKind;
  source_id: string;
  step: EventStep;
  /** Its paper: GR-, RT-, SP- or WST- number; null for a supplier's old balance. */
  number: string | null;
  event_date: string;
  /** The day the entry would get now: today when the month of `event_date` is locked. */
  entry_date: string;
  /** NO_YEAR: no financial year holds that day; the Owner makes the next one. */
  reason: 'WAITING' | 'NO_YEAR';
}
/** In the checks only, which need the right to the ledger; null: no supplier (wastage). */
export interface NamedPendingEvent extends PendingEvent { supplier_name: string | null }

/** What an automatic entry was made from; `id` opens it (a bill opens its receipt, money its payment or receipt). */
export interface SourceRef { kind: 'POS_DAY' | 'RECEIPT' | 'PURCHASE_RETURN' | 'SUPPLIER_PAYMENT' | 'SUPPLIER' | 'WASTAGE' | 'MONTH'; id: string }

/* ---------- purchase tax (PKQ-256) ---------- */

export const purchaseTaxSchema = z.object({ claimed_back: z.boolean() }).strict();
export interface PurchaseTax {
  /** Touches only bills written after it. */
  claimed_back: boolean;
  /** Both null: nobody changed it yet (yes from the start). */
  changed_by: string | null;
  changed_at: string | null;
  /** What stands on "Kharid ka tax, wapas lena hai" now (debit − credit). */
  claim_balance: string;
}

/* ---------- pairs ---------- */

/** Two lines "to sort" that are very likely the same money: first the cash line, then the supplier's. A person confirms them. */
export interface SortPair { lines: [ToSortLine, ToSortLine]; amount: string }

/* ---------- month close (PKQ-255, PKQ-261) ---------- */

export interface UncountedPlace { location_id: string; name: string; items: number; open_counts: number }
export interface UnvaluedItem {
  item_id: string; item_name: string; location_id: string | null; location_name: string | null; quantity: string;
  /** The item's base unit, read now (a stored close holds none); null: the item is not known. */
  unit: string | null;
  reason: 'NO_RATE' | 'MINUS';
}
/** Food used = opening + purchases − returned + returned_lost − wasted + late_opening − closing = adjusted + count_difference + returned_lost + other_used. */
export interface FoodFigures {
  opening_stock: string;
  /** Bills without tax. */
  purchases: string;
  /** Goods given back, at cost; `returned_lost`: the part of it the supplier did not credit. */
  returned: string;
  returned_lost: string;
  wasted: string;
  adjusted: string;
  count_difference: string;
  other_used: string;
  /** Opening stock written after the books began, at the rate of the closing stock: P12, to the Owner's capital (late-opening-stock-contract.md). */
  late_opening: string;
  closing_stock: string;
  food_used: string;
  /** Food used + wastage. */
  food_cost: string;
}
export interface MonthClose {
  /** 1 at the first lock, one more for each lock after a reopening. */
  close_no: number;
  /** Null: nothing was left to post. */
  entry: { id: string; number: string } | null;
  figures: FoodFigures;
  /** Not empty: "ginti poori nahi", closed by the Owner with the software's figure for these places. */
  uncounted: UncountedPlace[];
  unvalued: UnvaluedItem[];
  closed_by: string | null;
  closed_at: string;
}
export const MONTH_BLOCKERS = ['MONTH_LOCKED', 'YEAR_CLOSED', 'MONTH_NOT_OVER', 'MONTH_HAS_WAITING', 'MONTH_HAS_UNPOSTED', 'EARLIER_MONTH_OPEN'] as const;
export type MonthBlocker = typeof MONTH_BLOCKERS[number];
export interface MonthState {
  id: string;
  start_date: string;
  end_date: string;
  status: 'OPEN' | 'LOCKED';
  blocked_by: MonthBlocker[];
  waiting_entries: number;
  unposted_days: Omit<PendingDay, 'closed_at'>[];
  unposted_events: PendingEvent[];
  /** First day of the earliest month that must be locked before this one. */
  earlier_month: string | null;
}
export interface ClosePreviewData extends MonthState {
  /** Null: a month before the books begin (or none have begun); it is locked without a food cost. */
  figures: FoodFigures | null;
  uncounted: UncountedPlace[];
  unvalued: UnvaluedItem[];
  /** PKQ-265: orders of the month and earlier still in Due orders. A warning only: it never keeps the month open. Names null: hidden from the caller. */
  due_orders: AccountsDueOrders;
}
export interface ClosePreview extends ClosePreviewData {
  /** The caller may lock it now (with `accept_uncounted` when `needs_owner`). */
  can_lock: boolean;
  /** A place was not counted: only an Owner locks, naming exactly the places of `uncounted`. */
  needs_owner: boolean;
}

/* ---------- checks ---------- */

/** S-6 at the end of one day: what we owe the suppliers; null while an event up to it has no entry. */
export interface SupplierCheck { date: string; suppliers: PartyCheck | null }
/** S-9a, the bills, returns and wastage of one day by their own date; null while one of them has no entry. */
export interface StockCheck { date: string; purchases: Compared | null; returned: Compared | null; wasted: Compared | null }
/** Written on a later day than its own because its month was locked: named, no difference. */
export interface LateEntry { id: string; number: string; kind: EventKind; narration: string; event_date: string; entry_date: string }
export interface UnratedWastage {
  number: string;
  date: string;
  /** The items without a rate; `quantity` in the item's base unit at that time. */
  items: { name: string; quantity: string; unit: string }[];
  /** Some items had a rate and are in an entry; false: no entry at all. */
  partly: boolean;
}
/** Opening stock of a locked month that its last close does not know: closed before 202612310960. `quantity` in the item's base unit. */
export interface UnbookedOpening { item_name: string; location_name: string; date: string; quantity: string; unit: string }
export interface PurchaseChecks {
  suppliers: SupplierCheck[];
  stock: StockCheck[];
  /** S-9b, a locked month: the stock account at its end against the closing stock of its last lock. `report_value` (6.1) is for information. */
  closing_stock: (Compared & { report_value: string }) | null;
  late: LateEntry[];
  unrated_wastage: UnratedWastage[];
  /** Put right by closing the month again; no difference of an amount, so not in `differences`. */
  unbooked_opening: UnbookedOpening[];
  /** S-8: every event without its entry, of any month. */
  pending_events: NamedPendingEvent[];
}
export type Checks = CounterChecks & PurchaseChecks;

export interface PurchaseCheckFigures {
  /** The compared days: from the start day, up to today. */
  dates: string[];
  pending: NamedPendingEvent[];
  /** Credit − debit per day and supplier; date null = before the first one. */
  supplier_ledger: { date: string | null; supplier_id: string; amount: string }[];
  supplier_list: { date: string; supplier_id: string; supplier_name: string; balance: string }[];
  names: ReadonlyMap<string, string>;
  stock_ledger: { date: string; purchases: string; returned: string; wasted: string }[];
  stock_list: { date: string; purchases: string; returned: string; wasted: string }[];
  closing_stock: { ledger: string; closed: string; report: string } | null;
  late: LateEntry[];
  unrated_wastage: UnratedWastage[];
  unbooked_opening: UnbookedOpening[];
}

function byDate<Row extends { date: string | null }>(rows: readonly Row[]): Map<string | null, Row[]> {
  const result = new Map<string | null, Row[]>();
  for (const row of rows) {
    const group = result.get(row.date);
    if (group) group.push(row);
    else result.set(row.date, [row]);
  }
  return result;
}

export function buildPurchaseChecks(startDate: string, f: PurchaseCheckFigures): PurchaseChecks {
  const dayOf = (event: PendingEvent) => (event.event_date < startDate ? startDate : event.event_date);
  const firstOpen = f.pending.filter(x => x.kind !== 'WASTAGE').map(dayOf).sort()[0];
  const openStock = new Set(f.pending.filter(x => x.kind === 'PURCHASE_BILL' || x.kind === 'PURCHASE_RETURN' || x.kind === 'WASTAGE').map(x => x.event_date));

  const listed = byDate(f.supplier_list);
  const moved = byDate(f.supplier_ledger);
  const ledger = new Map<string, bigint>();
  const add = (rows: readonly { supplier_id: string; amount: string }[] = []) => {
    for (const x of rows) ledger.set(x.supplier_id, (ledger.get(x.supplier_id) ?? 0n) + signedPaisa(x.amount));
  };
  add(moved.get(null));
  const suppliers = f.dates.map((date): SupplierCheck => {
    add(moved.get(date));
    if (firstOpen !== undefined && date >= firstOpen) return { date, suppliers: null };
    const list = new Map((listed.get(date) ?? []).map(x => [x.supplier_id, { name: x.supplier_name, amount: signedPaisa(x.balance) }]));
    let [ours, theirs] = [0n, 0n];
    const differing: PartyCheck['differing'] = [];
    for (const id of new Set([...ledger.keys(), ...list.keys()])) {
      const [a, b] = [ledger.get(id) ?? 0n, list.get(id)?.amount ?? 0n];
      ours += a;
      theirs += b;
      if (a !== b) differing.push({ id, name: list.get(id)?.name ?? f.names.get(id) ?? null, ...compared(a, b) });
    }
    return { date, suppliers: { ...compared(ours, theirs), equal: differing.length === 0, differing } };
  });

  const booked = new Map(f.stock_ledger.map(x => [x.date, x]));
  const papers = new Map(f.stock_list.map(x => [x.date, x]));
  const stock = f.dates.map((date): StockCheck => {
    if (openStock.has(date)) return { date, purchases: null, returned: null, wasted: null };
    const of = (key: 'purchases' | 'returned' | 'wasted') => compared(signedPaisa(booked.get(date)?.[key] ?? '0'), signedPaisa(papers.get(date)?.[key] ?? '0'));
    return { date, purchases: of('purchases'), returned: of('returned'), wasted: of('wasted') };
  });
  return {
    suppliers, stock,
    closing_stock: f.closing_stock && { ...compared(signedPaisa(f.closing_stock.ledger), signedPaisa(f.closing_stock.closed)), report_value: money(signedPaisa(f.closing_stock.report)) },
    late: f.late, unrated_wastage: f.unrated_wastage, unbooked_opening: f.unbooked_opening, pending_events: f.pending,
  };
}

/** The checks of the counter and of purchase and stock as one answer; `all_equal` also needs every event to have its entry and the month's opening stock in its close. */
export function joinChecks(counter: CounterChecks, purchase: PurchaseChecks): Checks {
  const amounts = [...purchase.stock.flatMap(x => [x.purchases, x.returned, x.wasted]), purchase.closing_stock];
  const differences = amounts.filter(x => x !== null && x.difference !== '0.00').length + purchase.suppliers.filter(x => x.suppliers !== null && !x.suppliers.equal).length;
  return {
    ...counter, ...purchase, differences: counter.differences + differences,
    all_equal: counter.all_equal && differences === 0 && purchase.pending_events.length === 0 && purchase.unbooked_opening.length === 0,
  };
}

/** "2.500000" as "2.5". */
const plain = (quantity: string) => quantity.replace(/\.?0+$/, '');

export const PURCHASE_CHECK_CSV_COLUMNS = ['Suppliers', 'Suppliers that differ', 'Purchases', 'Goods returned', 'Wastage'] as const;
const EMPTY_DAY: Cell[] = CHECKS_CSV_COLUMNS.map(() => text(null));
/**
 * A row for every business day, the figures of purchase and stock on the last one of a date; a date without a business day has a
 * row only when one of them differs. Below, each under its own heading and only when there are any: the closing stock of a locked
 * month, the events without an entry, the wastage without a rate and the opening stock that is not in the books.
 */
export function checksRows(checks: Checks): Cell[][] {
  const suppliers = new Map(checks.suppliers.map(x => [x.date, x.suppliers]));
  const stock = new Map(checks.stock.map(x => [x.date, x]));
  const purchase = (date: string): Cell[] => {
    const [owed, goods] = [suppliers.get(date) ?? null, stock.get(date)];
    return [num(owed?.difference), num(owed?.differing.length), num(goods?.purchases?.difference), num(goods?.returned?.difference), num(goods?.wasted?.difference)];
  };
  const differs = (date: string) => {
    const [owed, goods] = [suppliers.get(date) ?? null, stock.get(date)];
    return (owed !== null && !owed.equal) || [goods?.purchases, goods?.returned, goods?.wasted].some(x => x && x.difference !== '0.00');
  };
  const lastOfDate = new Map(checks.days.map(day => [day.business_date, day.day_id]));
  const rows = checks.days.map(day => ({
    date: day.business_date, cells: [...checkCells(day), ...(lastOfDate.get(day.business_date) === day.day_id ? purchase(day.business_date) : PURCHASE_CHECK_CSV_COLUMNS.map(() => num(null)))],
  }));
  for (const { date } of checks.suppliers) if (!lastOfDate.has(date) && differs(date)) rows.push({ date, cells: [text(date), ...EMPTY_DAY.slice(1), ...purchase(date)] });
  const result = rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map(x => x.cells);
  const section = (heading: string[], lines: Cell[][]) => { if (lines.length > 0) result.push(heading.map(x => text(x)), ...lines); };
  section(['Stock at the end of the locked month', 'Ledger', 'Closing stock', 'Difference', 'Stock value report'], checks.closing_stock
    ? [[text(checks.month), num(checks.closing_stock.ledger), num(checks.closing_stock.source), num(checks.closing_stock.difference), num(checks.closing_stock.report_value)]] : []);
  section(['Not written yet', 'Kind', 'Number', 'Supplier', 'Reason'], checks.pending_events.map(x => [text(x.event_date), text(x.kind), text(x.number), text(x.supplier_name), text(x.reason)]));
  section(['Wastage without a rate', 'Number', 'Items', 'Written'], checks.unrated_wastage.map(x => [text(x.date), text(x.number), text(x.items.map(item => `${item.name} ${plain(item.quantity)} ${item.unit}`).join(', ')), text(x.partly ? 'Partly' : 'No')]));
  section(['Opening stock not in the books', 'Item', 'Place', 'Quantity', 'Unit'], checks.unbooked_opening.map(x => [text(x.date), text(x.item_name), text(x.location_name), num(plain(x.quantity)), text(x.unit)]));
  return result;
}
