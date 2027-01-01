import type { BadgeTone } from '../../design-system/components';
import { ApiError, codeSuffix } from '../../lib/api-client';
import { amountText } from '../purchasing/supplier-ledger/messages';
import { describeStockError } from '../stock/format';
import { formatPlainDate } from '../stock/receiving/helpers';
import type { Account, AccountGroup, EntryKind, EntryRow, EntryState, EventKind, MoneyKind, PendingDay, PendingEvent, PendingReason, SourceRef, UncountedPlace } from './types';
import type { PermissionCode } from '../../lib/auth-types';

/* Texts of Mahir 10.1 (owner-approved pictures docs/design/mahir-10/*.dc.html; contract 7 and 11 for the codes). */

export const ACCOUNTS_PATHS = {
  entries: '/accounts/entries',
  ledger: '/accounts/ledger',
  trialBalance: '/accounts/trial-balance',
  chart: '/accounts/chart',
  years: '/accounts/years',
  automatic: '/accounts/automatic',
  toSort: '/accounts/to-sort',
  checks: '/accounts/checks',
} as const;

/** The day report behind an automatic entry (Mahir 10.3). */
export const dayReportPath = (dayId: string) => `/pos/reports/day?day=${encodeURIComponent(dayId)}`;

/** The Counter, opened on its list of Due orders. */
export const DUE_ORDERS_PATH = '/pos?view=due';

/** Why a business day has no entry yet (Mahir 10.3 contract 2.4). */
export const PENDING_LABELS: Record<PendingReason, string> = {
  DAY_OPEN: 'Din band hoga to khud likha jayega',
  WAITING: 'Chand minute mein khud likha jayega',
  MONTH_LOCKED: 'Is ka mahina band hai: Owner mahina dobara khole to likha jayega',
  NO_YEAR: 'Is tareekh ka financial saal nahi bana',
  YEAR_CLOSED: 'Is tareekh ka financial saal band hai',
};

/** Mahir 10.4b: a purchase or stock paper without its entry. */
export const EVENT_LABELS: Record<EventKind, string> = {
  PURCHASE_BILL: 'Bill',
  PURCHASE_RETURN: 'Maal wapas',
  SUPPLIER_PART: 'Supplier ka paisa',
  SUPPLIER_OPENING: 'Supplier ka purana baqaya',
  WASTAGE: 'Zaya maal',
};
/** "Bill GR-000230, Supplier C"; the supplier only where the server names him (Checks). */
export const eventName = (event: Pick<PendingEvent, 'kind' | 'number'> & { supplier_name?: string | null }) =>
  `${EVENT_LABELS[event.kind]}${event.number ? ` ${event.number}` : ''}${event.supplier_name ? `, ${event.supplier_name}` : ''}`;
export const EVENT_REASONS: Record<PendingEvent['reason'], string> = {
  WAITING: 'Abhi baari aani hai, ek minute mein likha jayega',
  NO_YEAR: PENDING_LABELS.NO_YEAR,
};
/** "Store 2 aur Kitchen" */
export function andList(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} aur ${names.at(-1)}`;
}

const SOURCES: Record<SourceRef['kind'], { label: string; to: (id: string) => string; may: (can: (code: PermissionCode) => boolean) => boolean }> = {
  POS_DAY: { label: 'day report', to: dayReportPath, may: can => can('pos.report.view') },
  RECEIPT: { label: 'purchase bill', to: id => `/stock/purchase-bills?open=${id}`, may: can => can('receipt.view') && can('purchase.view') },
  PURCHASE_RETURN: { label: 'purchase return', to: id => `/stock/purchase-returns?open=${id}`, may: can => can('receipt.view') && can('purchase.view') },
  SUPPLIER_PAYMENT: { label: 'supplier payment', to: id => `/supplier-payments?open=${id}`, may: can => can('supplier.payment.view') },
  SUPPLIER: { label: 'supplier ka hisaab', to: id => `/supplier-balances/${id}`, may: can => can('supplier.balance.view') },
  WASTAGE: { label: 'wastage', to: id => `/stock/wastage?open=${id}`, may: can => can('wastage.view') },
  MONTH: { label: 'mahine ki laagat', to: id => `${ACCOUNTS_PATHS.years}?month=${id}`, may: can => can('accounts.ledger.view') },
};
/** The page behind an automatic entry; null when the login may not read it. */
export function sourceLink(entry: Pick<EntryRow, 'source_day_id' | 'source_ref'>, can: (code: PermissionCode) => boolean): { to: string; label: string } | null {
  const ref = entry.source_ref ?? (entry.source_day_id ? { kind: 'POS_DAY' as const, id: entry.source_day_id } : null);
  const source = ref && SOURCES[ref.kind];
  return source?.may(can) ? { to: source.to(encodeURIComponent(ref!.id)), label: source.label } : null;
}

/** The six fixed groups, in the order and words of picture Main. */
export const GROUP_HEADINGS: Record<AccountGroup, string> = {
  ASSET: '1 · Hamare paas kya hai (assets)',
  LIABILITY: '2 · Humein kya dena hai (liabilities)',
  OWNER: '3 · Owner',
  INCOME: '4 · Aamdani (income)',
  FOOD_COST: '5 · Khane ki laagat (food cost)',
  EXPENSE: '6 · Kharche (expenses)',
};

export const MONEY_KIND_LABELS: Record<MoneyKind, string> = { CASH: 'Cash', BANK: 'Bank', WALLET: 'Wallet' };

export const KIND_LABELS: Record<EntryKind, string> = {
  EXPENSE: 'Kharcha',
  MONEY_IN: 'Paisa aaya',
  TRANSFER: 'Cash se bank / bank se cash',
  OWNER_DREW: 'Owner ne nikala',
  JOURNAL: 'Journal',
  REVERSAL: 'Ulti entry',
  AUTO: 'Khud bani',
  SORT: 'Sort',
  OPENING: 'Purane baqaye',
  YEAR_CLOSE: 'Saal band',
};

export const STATE_CHIP: Record<EntryState, { label: string; tone: BadgeTone }> = {
  WAITING: { label: 'Owner ki OK ka intezar', tone: 'warning' },
  POSTED: { label: 'Hisaab mein lag gayi', tone: 'success' },
  REJECTED: { label: 'Radd', tone: 'danger' },
  REVERSAL_WAITING: { label: 'Ulti entry, OK baqi', tone: 'info' },
  REVERSED: { label: 'Ulti ho gayi', tone: 'neutral' },
};

export const NOT_SET_UP_TITLE = 'Hisaab abhi shuru nahi hua';
export const NOT_SET_UP_OWNER = 'Owner "Years & months" mein shuru ki tareekh deta hai; khaton ki list aur pehla financial saal usi waqt bante hain.';
export const REASON_LABELS = { reason: 'Wajah', missing: 'Wajah likhein.' } as const;

/** "1110 · HBL", as every list of accounts in the pictures. */
export const accountLabel = (account: Pick<Account, 'code' | 'name'>) => `${account.code} · ${account.name}`;

const ZERO = /^-?0*(\.0*)?$/;
/** A figure of a report: "310,000", "−3,200", and nothing for zero (pictures Ledger and Trial balance). */
export function figure(amount: string): string {
  return ZERO.test(amount) ? '' : amountText(amount);
}
/** A balance: zero is shown. */
export const balanceText = (amount: string) => amountText(amount);

const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "January 2027" of a plain date. */
export function monthName(date: string): string {
  return `${LONG_MONTHS[Number(date.slice(5, 7)) - 1] ?? date.slice(5, 7)} ${date.slice(0, 4)}`;
}

/** "1 January 2027" of a plain date (picture Year). */
export const longDate = (date: string) => `${Number(date.slice(8, 10))} ${monthName(date)}`;

/** The words over a report: "01 Jan 2027 se 31 Jan 2027 tak"; one whole month by its name. */
export function rangeText(from: string | undefined | null, to: string | undefined | null): string {
  if (from && to && wholeMonth(from, to)) return monthName(from);
  return `${from ? formatPlainDate(from) : 'Shuru'} se ${to ? formatPlainDate(to) : 'aaj'} tak`;
}

/** `from` is the first and `to` the last day of the same calendar month. */
export function wholeMonth(from: string, to: string): boolean {
  if (from.slice(0, 7) !== to.slice(0, 7) || !from.endsWith('-01')) return false;
  const [year, month] = [Number(to.slice(0, 4)), Number(to.slice(5, 7))];
  return Number(to.slice(8, 10)) === new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The line under an entry's state: why it was rejected, or the number of its reversal. */
export function stateNote(row: Pick<EntryRow, 'state' | 'decision' | 'reversal' | 'reverses'>): string | null {
  if (row.state === 'REJECTED') return row.decision?.reason ?? null;
  if (row.reversal) return `Ulti entry: ${row.reversal.number}`;
  if (row.reverses) return `${row.reverses.number} ki ulti entry`;
  return null;
}

const NOT_BALANCED: Record<string, string> = {
  TOO_FEW_LINES: 'Entry mein kam az kam do lines honi chahiye.',
  LINE_ONE_SIDE: 'Har line mein Dr ya Cr mein se sirf ek taraf raqam hoti hai, zero se zyada.',
  SIDES_DIFFER: 'Dono taraf ka total barabar nahi. Barabar ho to hi save hota hai.',
};

const CODES: Record<string, string> = {
  // Chart (contract 7).
  ACCOUNT_CODE_EXISTS: 'Yeh code pehle se kisi aur khate ka hai.',
  ACCOUNT_NAME_EXISTS: 'Is naam ka khata pehle se hai.',
  ACCOUNT_IN_USE: 'Is khate mein entry ho chuki hai, is ka group ab nahi badal sakta.',
  SYSTEM_ACCOUNT: 'Is khate mein software khud likhta hai: yeh band nahi ho sakta aur is ka group nahi badalta.',
  ACCOUNT_NOT_FOUND: 'Yeh khata is branch mein nahi mila.',
  // Set-up, years and months.
  ALREADY_SET_UP: 'Hisaab pehle hi shuru ho chuka hai. Page dobara kholein.',
  NOT_SET_UP: 'Hisaab abhi shuru nahi hua. Pehle Owner "Years & months" mein shuru ki tareekh de.',
  YEAR_OVERLAP: 'In tareekhon ka financial saal pehle se hai.',
  YEAR_NOT_NEXT: 'Agla saal pichle saal ke aakhri din ke agle din se shuru hota hai.',
  YEAR_CLOSED: 'Is tareekh ka financial saal band hai.',
  MONTH_NOT_OVER: 'Mahina us ke aakhri din ke baad hi band ho sakta hai.',
  MONTH_HAS_WAITING: 'Is mahine ki koi entry abhi Owner ki OK ka intezar kar rahi hai. Pehle us ka faisla karein.',
  MONTH_STATE_CHANGED: 'Is dauran yeh mahina band ya dobara khul chuka hai. List dobara dekhein.',
  MONTH_NOT_FOUND: 'Yeh mahina nahi mila.',
  // Entries.
  MONTH_LOCKED: 'Is tareekh ka mahina band hai, is mein entry nahi ho sakti.',
  NO_YEAR: 'Is tareekh ka koi financial saal nahi bana.',
  ACCOUNT_INACTIVE: 'Chuna hua khata band hai. Doosra khata chunein.',
  ACCOUNT_NOT_BY_HAND: 'Is khate mein sirf software khud likhta hai, hath se entry nahi hoti.',
  PARTY_REQUIRED: 'Is khate ki line par naam (customer, supplier, rider ya staff) ka masla hai: jis khate ko naam chahiye us par lazmi hai, baqi par nahi lagta.',
  PARTY_NOT_FOUND: 'Line ka customer, supplier, rider ya staff nahi mila.',
  ENTRY_NOT_FOUND: 'Yeh entry nahi mili, ya aap ki likhi hui nahi.',
  ENTRY_NOT_WAITING: 'Is entry ka faisla pehle hi ho chuka hai.',
  ENTRY_NOT_POSTED: 'Ulti entry sirf us entry ki hoti hai jo hisaab mein lag chuki ho.',
  REVERSAL_EXISTS: 'Is entry ki ulti entry pehle se hai.',
  ENTRY_IS_AUTOMATIC: 'Khud bani entry hath se ulti nahi hoti: use us ki asal jagah par theek karein.',
  ENTRY_IS_REVERSAL: 'Ulti entry ki ulti entry nahi hoti.',
  ENTRY_IS_OPENING: 'Purane baqaye ki ulti entry nahi hoti: "Years & months" mein "Durust karein" se theek hote hain.',
  // Opening balances (Mahir 10.2).
  MONEY_KIND_NOT_ALLOWED: 'Cash, bank ya wallet sirf us aam khate par lagta hai jo "Hamare paas kya hai" ke group mein ho.',
  MONTH_BEFORE_START: 'Hisaab is mahine ke baad shuru hota hai, is liye yeh mahina band hi rehta hai.',
  OPENING_EXISTS: 'Purane baqaye pehle hi save ho chuke hain. Theek karne ke liye "Durust karein" istemal karein.',
  OPENING_FIGURES_CHANGED: 'Is dauran software ki raqam badal gayi, kuch save nahi hua. Nayi raqam dekh kar dobara save karein.',
  OPENING_TRY_AGAIN: 'Isi waqt koi aur record save ho raha hai. Chand second baad dobara save karein.',
  OPENING_DAY_NOT_CLOSED: 'Hisaab shuru hone se pehle ka business day abhi khula hai. Pehle use band karein.',
  OPENING_UNVALUED_STOCK: 'Kuch stock ka rate nahi ya woh minus mein hai. List dekhein aur "In ke baghair save karein" par tick lagayein.',
  OPENING_CUT_OFF_FIXED: 'Khud banne wali entries shuru ho chuki hain, is liye durusti pehle wali tareekh aur waqt par hi hoti hai. Raqam dobara layi gayi hai.',
  OPENING_TOO_EARLY: 'Hisaab shuru hone ka din abhi nahi aaya. Us din se pehle purane baqaye save nahi hote.',
  ENTRIES_BEFORE_START: 'Shuru ke din se pehle ki koi entry abhi hisaab mein hai. Pehle us ki ulti entry karein.',
  OPENING_MONEY_MISSING: 'Har cash, bank aur wallet ki raqam likhna lazmi hai; kuch na ho to 0 likhein.',
  OPENING_ACCOUNT_NOT_TYPED: 'Is khate ki purani raqam yahan nahi likhi jati.',
  OPENING_EMPTY: 'Har raqam 0 hai, save karne ko kuch nahi.',
  OPENING_TOO_MANY_LINES: 'Purane baqaye mein bohat zyada naam hain, ek entry mein nahi aate.',
  OPENING_CUT_OFF_INVALID: 'Yeh raqam ab purani ho chuki hai. Raqam dobara layi gayi hai, dekh kar phir save karein.',
  // Entries from the counter (Mahir 10.3).
  MONTH_HAS_UNPOSTED: 'Is mahine ka koi din ya kaghaz abhi hisaab mein nahi laga. Us ke baad mahina band ho sakta hai.',
  // Purchase, stock and the month close (Mahir 10.4b).
  MONTH_COUNT_MISSING: 'Mahine ke aakhri din har jagah ki ginti poori nahi. Phir bhi sirf Owner band kar sakta hai.',
  EARLIER_MONTH_OPEN: 'Mahine tarteeb se band hote hain. Pehle pichla mahina band karein.',
  TRY_AGAIN: 'Isi waqt koi aur record save ho raha hai, mahina band nahi hua. Chand second baad dobara karein.',
  LINE_IS_SORTED: 'Is entry ki koi line "To sort" mein sort ho chuki hai. Pehle us sort ki ulti entry karein.',
  ALREADY_SORTED: 'Is line mein itni raqam baqi nahi: koi aur ise sort kar chuka hai, ya sort Owner ki OK ke intezar mein hai.',
  SORT_BEFORE_LINE: 'Sort ki tareekh chuni hui line se pehle ki nahi ho sakti.',
  LINE_NOT_FOUND: 'Yeh line ab "To sort" ki list mein nahi. List dobara dekhein.',
  LINK_ACCOUNT_NOT_ALLOWED: 'Yeh khata yahan nahi lag sakta: kharche ke liye kharche ka chalu khata, payment ke tareeqe ke liye chalu bank ya wallet chunein.',
  METHOD_NOT_LINKABLE: 'Cash, card aur udhaar ka khata pakka hai, badalta nahi.',
  EXPENSE_HEAD_NOT_FOUND: 'Yeh counter ka kharcha nahi mila. Page dobara kholein.',
  PAYMENT_METHOD_NOT_FOUND: 'Yeh payment ka tareeqa nahi mila. Page dobara kholein.',
  NO_OPENING: 'Purane baqaye abhi save nahi hue, is liye khud banne wali entries shuru nahi huin.',
  POSTING_OFF_HERE: 'Khud banne wali entries sirf restaurant ke asal server par likhi jati hain, is copy par nahi.',
  IDEMPOTENCY_CONFLICT: 'Yeh form pehle hi doosri raqam ya tafseel ke saath save ho chuka hai. List dekh kar dobara likhein.',
  // Ledger, trial balance and the CSV files.
  REPORT_TOO_LARGE: '5000 se zyada lines aa rahi hain. Tareekh ya filter kam karein.',
  // Voucher photos: the codes of the purchase bill's files (Mahir 4.2).
  BILL_FILE_TOO_LARGE: 'File 5 MB se bari hai.',
  BILL_FILE_TYPE_NOT_ALLOWED: 'Sirf photo (JPEG, PNG, WebP) ya PDF lagti hai.',
  BILL_FILE_INVALID: 'Yeh file parhi nahi ja saki. Photo dobara lein ya doosri PDF lagayein.',
  BILL_FILE_LIMIT: 'Ek entry par zyada se zyada 5 files lagti hain.',
  BILL_FILE_RATE_LIMITED: 'Server files mein masroof hai. Thori der baad dobara karein.',
  BILL_FILE_STORAGE_UNAVAILABLE: 'Server abhi files save nahi kar sakta. Owner ko batayein.',
  BILL_FILE_NOT_FOUND: 'Yeh file nahi mili.',
  BILL_FILE_MISSING: 'Yeh file server par maujood nahi rahi. Owner ko batayein.',
  BILL_FILE_INTEGRITY: 'Yeh file kharab ho gayi hai, khul nahi sakti. Owner ko batayein.',
  NETWORK_ERROR: 'Server tak nahi pahunch sake. Network check kar ke dobara karein.',
};

/** Every code of contract 7 and 11 has its own text; tests check the list. */
export const ACCOUNTS_ERROR_CODES: readonly string[] = [...Object.keys(CODES), 'ENTRY_NOT_BALANCED'];

/** 409s that mean someone else was first: the list is read again. */
const STALE_CODES: readonly string[] = ['ENTRY_NOT_WAITING', 'ENTRY_NOT_POSTED', 'REVERSAL_EXISTS', 'MONTH_STATE_CHANGED', 'ALREADY_SET_UP', 'OPENING_EXISTS'];
export const isStale = (error: unknown) => error instanceof ApiError && STALE_CODES.includes(error.code);

/** A long list is cut: the whole one stands on the page. */
const someNames = (names: readonly string[]) => (names.length > 8 ? `${names.slice(0, 8).join(', ')} aur ${names.length - 8} aur` : names.join(', '));

/** What the extra fields of an answer add to its text (contract 10.1, 11 and 10.2, 13). */
function extraText({ code, details = {} }: ApiError): string {
  const names = (list: unknown) => (Array.isArray(list) ? list : [list]).map(account => (account as Partial<Account> | undefined)?.name).filter(Boolean).join(', ');
  if (code === 'YEAR_NOT_NEXT' && typeof details.next_start === 'string') return ` Agli tareekh: ${formatPlainDate(details.next_start)}.`;
  if (code === 'OPENING_DAY_NOT_CLOSED' && typeof details.open_day_date === 'string') return ` Khula din: ${formatPlainDate(details.open_day_date)}.`;
  if (code === 'OPENING_MONEY_MISSING' && names(details.accounts)) return ` Baqi: ${names(details.accounts)}.`;
  if (code === 'OPENING_ACCOUNT_NOT_TYPED' && names(details.account)) return ` Khata: ${names(details.account)}.`;
  if (code === 'MONTH_HAS_UNPOSTED' && Array.isArray(details.unposted_days)) {
    const days = (details.unposted_days as Partial<PendingDay>[]).flatMap(day => (day.business_date ? [`${formatPlainDate(day.business_date)} (${day.reason === 'DAY_OPEN' ? 'khula hai' : 'likha nahi gaya'})`] : []));
    const papers = Array.isArray(details.unposted_events) ? (details.unposted_events as PendingEvent[]).map(eventName) : [];
    return `${days.length > 0 ? ` Baqi din: ${days.join(', ')}.` : ''}${papers.length > 0 ? ` Baqi kaghaz: ${someNames(papers)}.` : ''}`;
  }
  if (code === 'MONTH_COUNT_MISSING' && Array.isArray(details.places) && details.places.length > 0) return ` Jagah: ${andList((details.places as UncountedPlace[]).map(place => place.name))}.`;
  if (code === 'EARLIER_MONTH_OPEN' && typeof details.earlier_month === 'string') return ` Baqi: ${monthName(details.earlier_month)}.`;
  if (code === 'ALREADY_SORTED' && typeof details.left_amount === 'string') return ` Ab baqi: Rs ${balanceText(details.left_amount)}.`;
  if (code === 'SORT_BEFORE_LINE' && typeof details.line_date === 'string') return ` Line ki tareekh: ${formatPlainDate(details.line_date)}.`;
  if (code === 'OPENING_TOO_MANY_LINES' && typeof details.max_lines === 'number') return ` ${String(details.lines)} lines hain, zyada se zyada ${details.max_lines}.`;
  return '';
}

/** A reversal: before the books begin it stands on the entry's own day, so that month must be open (10.2 contract 5, PKQ-259). */
export function describeReversalError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'MONTH_LOCKED') {
    return `Jab tak purane baqaye save nahi hue, ulti entry usi entry ki tareekh mein lagti hai, aur us ka mahina band hai. Pehle Owner "Years & months" mein woh mahina dobara khole. ${codeSuffix(error)}`;
  }
  return describeAccountsError(error);
}

/** Sorting: the entry that is not posted is the one the chosen line belongs to. */
export function describeSortError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'ENTRY_NOT_POSTED') {
    return `Chuni hui line ki asal entry ki ulti entry Owner ki OK ke intezar mein hai, is liye abhi sort nahi ho sakti. ${codeSuffix(error)}`;
  }
  return describeAccountsError(error);
}

export function describeAccountsError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'ENTRY_NOT_BALANCED') {
      const reason = typeof error.details?.reason === 'string' ? error.details.reason : 'SIDES_DIFFER';
      return `${NOT_BALANCED[reason] ?? NOT_BALANCED.SIDES_DIFFER} ${codeSuffix(error)}`;
    }
    if (error.code === 'VALIDATION_ERROR') {
      const issue = error.issues?.[0];
      return `Form ki koi cheez server ne nahi maani${issue ? `: ${issue.message}` : '.'} ${codeSuffix(error)}`;
    }
    const text = CODES[error.code];
    if (text) {
      return `${text}${extraText(error)} ${codeSuffix(error)}`;
    }
  }
  return describeStockError(error);
}
