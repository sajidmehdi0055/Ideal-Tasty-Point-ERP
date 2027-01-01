import { formatRs } from '../../platform/text/money.js';
import {
  created, date, dateText, hidden, HIDDEN_CHANGED, NAME_MISSING, named, qty, rowsOf, rs, scalar, txt, words, yesNo, type ActionEntry, type Field, type RowView,
} from './row-view.js';
import {
  ADDRESS_LABEL_WORDS, BOOKING_STATUS_WORDS, COMPLAINT_PRIORITY_WORDS, COMPLAINT_STATUS_WORDS, CUSTOMER_TYPE_WORDS, ENTRY_KIND_WORDS, MONEY_KIND_WORDS, MONTH_STATUS_WORDS,
} from './words.js';

/** Mahir 11.1: the sections Customers and Accounting. The customer's name is shown; phone, address, email, birthday, special days, allergy and preference never (contract 5.5). */

/** With its year in `date_of_birth`, without it in `birthday` (CRM-4): one line, also when it moves from one to the other. */
const birthday: Field = {
  derive: x => (x.row.before_data !== null && ['date_of_birth', 'birthday'].some(key => (x.before(key) ?? x.after(key) ?? null) !== null)
    ? [{ label: 'Salgirah', kind: 'hidden', before: null, after: HIDDEN_CHANGED }] : []),
};
/** CRM-3: set (on a call or on the page) or empty; there is no reason beside it. */
const noContact: Field = {
  derive: x => {
    const [before, after] = [x.before('no_contact_via'), x.after('no_contact_via')].map(via => (via === undefined ? null : via === null ? 'Nahi' : 'Haan'));
    return after === before ? [] : [{ label: 'Rabta na karein', kind: 'yes_no', before: before ?? null, after: after ?? null }];
  },
};
const customerFields: Field[] = [
  txt('name', 'Naam'), hidden('phone', 'Phone'), hidden('alt_phone', 'Doosra phone'), hidden('landline', 'Landline'), hidden('email', 'Email'),
  birthday, hidden('special_days', 'Khaas din'), noContact, hidden('ntn', 'NTN'), hidden('allergy', 'Allergy'), hidden('preference', 'Pasand'), txt('city', 'Shehar'), words('customer_type', 'Qism', CUSTOMER_TYPE_WORDS), txt('group_name', 'Group'),
  yesNo('credit_allowed', 'Udhaar ki ijazat'), rs('credit_limit', 'Udhaar ki had'), yesNo('blacklisted', 'Blacklist'), txt('blacklist_reason', 'Blacklist ki wajah'),
  named('blacklist_approved_by', 'Kis ne manzoor kiya', 'person'), txt('note', 'Note'), yesNo('active', 'Chalu'),
];
function customerText(x: RowView): string {
  const name = x.self('customer');
  if (x.after('blacklisted') === true) return `ne customer ${name} ko blacklist kiya`;
  if (x.after('blacklisted') === false) return `ne customer ${name} ko blacklist se hataya`;
  return `ne customer ${name} badla`;
}
const request = (x: RowView) => `udhaar ki darkhwast #${x.self('credit_request')}`;
const requestWhere = (x: RowView) => x.info('credit_request', x.row.entity_id)?.customer ?? null;
const requestOrder = (x: RowView) => x.info('credit_request', x.row.entity_id)?.order_number ?? null;
const note = txt('decision_note', 'Note');

const guest = (x: RowView) => x.text('guest_name') ?? 'mehman';
const bookingFields: Field[] = [
  words('status', 'Haal', BOOKING_STATUS_WORDS), date('starts_at', 'Kab'), qty('guests', 'Log'),
  { derive: x => { const tables = rowsOf(x.after('tables')).map(table => scalar(table.name)).filter(Boolean).join(', '); return tables ? [{ label: 'Table', kind: 'text', before: null, after: tables }] : []; } },
  txt('request', 'Farmaish'), txt('note', 'Note'),
];
const booking = (did: string): ActionEntry => ({ text: x => `ne ${guest(x)} ki booking ${did}`, where: x => dateText(x.after('starts_at')), fields: bookingFields });
const complaintFields: Field[] = [
  words('status', 'Haal', COMPLAINT_STATUS_WORDS), words('priority', 'Kitni zaroori', COMPLAINT_PRIORITY_WORDS), named('assigned_to', 'Kis ke zimme', 'person'),
  date('due_at', 'Kab tak'), txt('note', 'Note'),
];
/** CRM-3 (PKQ-390): what was done with a call, to whom it was given and its day. Which answer, the note and the reason are not in the row. */
const callPerson = named('assigned_to', 'Kis ko di', 'person');
const callDay = date('due_date', 'Kab tak');
const call = (text: ActionEntry['text'], fields: readonly Field[] = []): ActionEntry => ({ text, where: x => x.info('follow_up_call', x.row.entity_id)?.customer ?? null, fields });
function callChanged(x: RowView): string {
  const given = x.before('assigned_to') === x.after('assigned_to') ? null : `${x.person(x.after('assigned_to')) ?? NAME_MISSING} ko di`;
  const moved = x.before('due_date') === x.after('due_date') ? null : 'tareekh badli';
  return given === null ? `ne follow-up call ki ${moved ?? 'tafseel badli'}` : `ne follow-up call ${[given, moved].filter(Boolean).join(' aur ')}`;
}
const complaintOrder = (x: RowView) => x.info('complaint', x.row.entity_id)?.order_number ?? null;

export const CUSTOMER_ENTRIES: Readonly<Record<string, ActionEntry>> = {
  'CUSTOMER CREATE': created('customer', customerFields.slice(1)),
  'CUSTOMER UPDATE': { text: customerText, fields: customerFields, partial: true },
  'CUSTOMER OPENING_BALANCE': {
    text: x => `ne customer ${x.self('customer')} ka purana udhaar likha, ${x.rs('amount')}`, fields: [rs('amount', 'Purana udhaar'), txt('note', 'Note')],
  },
  'CUSTOMER_ADDRESS CREATE': {
    text: x => `ne customer ${x.name('customer', x.after('customer_id'))} ka naya pata likha`,
    fields: [words('label', 'Kaunsa', ADDRESS_LABEL_WORDS), named('delivery_area_id', 'Area', 'delivery_area'), yesNo('active', 'Chalu')],
  },
  'CUSTOMER_ADDRESS UPDATE': {
    text: x => `ne customer ${x.name('customer', x.after('customer_id'))} ka pata badla`, partial: true,
    fields: [
      words('label', 'Kaunsa', ADDRESS_LABEL_WORDS), hidden('address_text', 'Pata'), hidden('landmark', 'Nishani'), named('delivery_area_id', 'Area', 'delivery_area'),
      yesNo('active', 'Chalu'),
    ],
  },
  'COLLECTION COLLECT': {
    text: x => `ne customer ${x.name('customer', x.after('customer_id'))} se udhaar ke ${x.rs('amount')} liye`, where: x => x.name('shift', x.after('shift_id')),
    fields: [
      rs('amount', 'Raqam'), txt('method_name', 'Kaise'),
      { derive: x => [{ label: 'Udhaar', kind: 'rs', before: balance(x.after('balance_before')), after: balance(x.after('balance_after')) }] },
    ],
  },
  'CREDIT_REQUEST REQUEST': {
    text: x => `ne order #${x.name('order', x.after('order_id'))} ke ${x.rs('credit_amount')} udhaar ki ijazat mangi`, order: x => x.name('order', x.after('order_id')),
    where: x => x.name('customer', x.after('customer_id')),
    fields: [rs('credit_amount', 'Udhaar'), rs('bill_total', 'Bill'), rs('credit_limit', 'Udhaar ki had'), rs('over_by', 'Had se zyada'), txt('note', 'Note')],
  },
  'CREDIT_REQUEST APPROVE': { text: x => `ne ${request(x)} manzoor ki`, where: requestWhere, order: requestOrder, fields: [note] },
  'CREDIT_REQUEST REJECT': { text: x => `ne ${request(x)} radd ki`, where: requestWhere, order: requestOrder, fields: [note] },
  'CREDIT_REQUEST CANCEL': {
    text: x => `ne ${request(x)} ${x.after('cancel_reason') === 'PAID_OTHERWISE' ? 'khatam ki, payment doosre tareeqe se hui' : 'wapas li'}`, where: requestWhere, order: requestOrder, fields: [],
  },
  'BOOKING CREATED': booking('likhi'),
  'BOOKING CHANGED': booking('badli'),
  'BOOKING BOOKED': booking('pakki ki'),
  'BOOKING WAITING': booking('intezar mein rakhi'),
  'BOOKING SEATED': { ...booking('ke mehman bithaye'), text: x => `ne ${guest(x)} ko table par bithaya` },
  'BOOKING DONE': booking('mukammal ki'),
  'BOOKING CANCELLED': booking('cancel ki'),
  'BOOKING NO_SHOW': { ...booking(''), text: x => `ne likha ke ${guest(x)} nahi aaye` },
  'BOOKING RELEASED': booking('ki table chhori'),
  'COMPLAINT CREATE': { text: x => `ne shikayat #${x.self('complaint')} likhi`, where: complaintWhere, order: complaintOrder, fields: complaintFields },
  'COMPLAINT UPDATE': { text: x => `ne shikayat #${x.self('complaint')} badli`, where: complaintWhere, order: complaintOrder, fields: complaintFields },
  'FOLLOW_UP_CALL MADE': call(x => `ne follow-up call banayi aur ${x.person(x.after('assigned_to')) ?? NAME_MISSING} ko di`, [callPerson, callDay]),
  'FOLLOW_UP_CALL CHANGED': call(callChanged, [callPerson, callDay]),
  'FOLLOW_UP_CALL ANSWERED': call(() => 'ne follow-up call ka jawab likha'),
  'FOLLOW_UP_CALL CANCELLED': call(() => 'ne follow-up call cancel ki'),
  // "Rabta na karein" on the customer's page closes his open call.
  'FOLLOW_UP_CALL STOPPED': call(() => 'ne follow-up call band ki, customer se rabta na karein'),
};
function complaintWhere(x: RowView): string | null {
  return x.info('complaint', x.row.entity_id)?.customer ?? null;
}
/** The balance as recorded; an advance is recorded below zero. */
function balance(value: unknown): string | null {
  const text = scalar(value);
  if (text === null) return null;
  return text.startsWith('-') ? `${formatRs(text.slice(1))} advance` : formatRs(text);
}

const entry = (did: string, fields: Field[]): ActionEntry => ({
  text: x => `ne accounting entry ${x.name('acc_entry', x.after('entry_id') ?? x.after('id'))} ${did}`,
  where: x => x.info('acc_entry', x.after('entry_id') ?? x.after('id'))?.narration ?? null, fields,
});
const accountFields: Field[] = [txt('code', 'Code'), txt('name', 'Naam'), txt('account_group', 'Group'), yesNo('hand_allowed', 'Haath se entry'),
  words('money_kind', 'Paisa kahan', MONEY_KIND_WORDS), yesNo('active', 'Chalu')];
/** Which account takes an expense head or a payment method of the Counter (10.3). */
const link = (did: string): ActionEntry => ({
  text: x => (scalar(x.after('expense_head_id')) !== null ? `ne kharche "${x.name('expense_head', x.after('expense_head_id'))}" ka khata ${did}`
    : `ne payment ke tareeqe "${x.name('payment_method', x.after('payment_method_id'))}" ka khata ${did}`),
  fields: [named('account_id', 'Khata', 'acc_account')],
});
const written = entry('likhi', [
  words('kind', 'Qism', ENTRY_KIND_WORDS), { derive: x => { const amount = x.info('acc_entry', x.after('id'))?.amount; return amount ? [{ label: 'Raqam', kind: 'rs', before: null, after: formatRs(amount) }] : []; } },
  date('entry_date', 'Tareekh'), txt('narration', 'Tafseel'), yesNo('needs_decision', 'Manzoori chahiye'),
]);
const month = (did: string): ActionEntry => ({
  text: () => `ne accounts ka mahina ${did}`, where: x => `${dateText(x.after('start_date'))} se ${dateText(x.after('end_date'))}`,
  fields: [words('status', 'Haal', MONTH_STATUS_WORDS), txt('reason', 'Wajah', { always: true })],
});

export const ACCOUNT_ENTRIES: Readonly<Record<string, ActionEntry>> = {
  'ACCOUNTS ACCOUNT_CREATE': created('khata', accountFields),
  'ACCOUNTS ACCOUNT_UPDATE': { text: x => `ne khata ${x.text('name')} badla`, fields: accountFields },
  'ACCOUNTS YEAR_CREATE': { text: x => `ne accounts ka naya saal ${x.text('name')} banaya`, fields: [date('start_date', 'Shuru'), date('end_date', 'Aakhir')] },
  'ACCOUNTS MONTH_LOCK': month('band kiya'),
  'ACCOUNTS MONTH_REOPEN': month('dobara khola'),
  // Only what a person writes: an entry the system posts by itself has no person and is no row (contract 3).
  'ACCOUNTS ENTRY_CREATE': { ...written, text: x => (x.after('kind') === 'OPENING' ? `ne accounts ka shuru ka hisaab ${x.name('acc_entry', x.after('id'))} likha` : written.text(x)) },
  'ACCOUNTS LINK_CREATE': link('chuna'),
  'ACCOUNTS LINK_UPDATE': link('badla'),
  'ACCOUNTS ENTRY_APPROVE': entry('manzoor ki', [txt('reason', 'Wajah')]),
  'ACCOUNTS ENTRY_REJECT': entry('radd ki', [txt('reason', 'Wajah')]),
  // 10.4b: every save of the setting is a row of its own (no before).
  'ACCOUNTS PURCHASE_TAX_SET': { text: () => 'ne "Kharid ka tax" ki setting badli', fields: [yesNo('claimed_back', 'Sarkar se wapas lena hai')] },
  'ACCOUNTS FILE_ADD': entry('ke saath photo lagayi', []),
};
