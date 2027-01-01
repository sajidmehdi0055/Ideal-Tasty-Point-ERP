import { ApiError, codeSuffix } from '../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { MONTHS } from '../../lib/format';
import { formatMoney } from './money';

/**
 * Plain-English messages for the POS-1 error codes (docs/engineering/pos-1-contract.md
 * 5.8), in the pattern of features/stock/counts/messages.ts: the reason, what
 * to do, and "(status · CODE)" for support.
 */

const NOT_FOUND: Record<string, string> = {
  POS_DEPARTMENT_NOT_FOUND: 'This department no longer exists for your branch.',
  POS_COUNTER_NOT_FOUND: 'This POS counter no longer exists for your branch.',
  POS_TABLE_NOT_FOUND: 'This table no longer exists for your branch.',
  MENU_CATEGORY_NOT_FOUND: 'This menu category no longer exists for your branch.',
  // Mahir 3.6a (B-3).
  MENU_BULK_TARGET_NOT_FOUND: 'An item or size in this bulk save no longer exists for your branch.',
  MENU_ITEM_NOT_FOUND: 'This menu item or deal no longer exists for your branch.',
  MENU_SIZE_NOT_FOUND: 'This size no longer exists on the item.',
  // Mahir 3.1 (mahir-3.1-variants-categories-contract.md).
  MENU_VARIANT_NOT_FOUND: 'This variant no longer exists for your branch.',
  // Mahir 3.5 (mahir-3.5-menu-changes-undo-contract.md D-11).
  MENU_CHANGE_NOT_FOUND: 'Yeh tabdeeli list mein nahi mili (shayad kisi aur branch ki hai).',
  ADDON_GROUP_NOT_FOUND: 'This add-on group no longer exists for your branch.',
  ADDON_NOT_FOUND: 'This add-on no longer exists in its group.',
  PRICE_TARGET_NOT_FOUND: 'One of the prices you changed belongs to a size or add-on that no longer exists.',
  // POS-2 (pos-2-contract 6.13).
  POS_ORDER_NOT_FOUND: 'This order no longer exists for your branch.',
  POS_BUSINESS_DAY_NOT_FOUND: 'This business day no longer exists for your branch.',
  // POS-3 (pos-3-contract 6.12).
  POS_SHIFT_NOT_FOUND: 'This shift does not exist for your branch, or it is not yours to see.',
  POS_BILL_NOT_FOUND: 'This bill no longer exists for your branch.',
  PAYMENT_METHOD_NOT_FOUND: 'This payment method no longer exists for your branch.',
  CUSTOMER_NOT_FOUND: 'This customer no longer exists for your branch.',
  // Mahir 1.2 (mahir-1.2-customer-address-contract.md 3).
  ADDRESS_NOT_FOUND: 'This address no longer exists for the customer.',
  CREDIT_REQUEST_NOT_FOUND: 'This credit request does not exist, or it is not yours to see.',
  // POS-4 (pos-4-contract 6.12).
  DELIVERY_AREA_NOT_FOUND: 'This delivery area no longer exists for your branch.',
  POS_RIDER_NOT_FOUND: 'This rider no longer exists for your branch.',
  RIDER_HANDOVER_NOT_FOUND: 'This hand-over no longer exists for your branch.',
  RIDER_SLIP_NOT_FOUND: 'This rider slip no longer exists for your branch.',
  RIDER_RECEIPT_NOT_FOUND: 'This rider receipt no longer exists for your branch.',
  // POS-5 (pos-5-contract 6.12).
  DISCOUNT_NOT_FOUND: 'This discount no longer exists for your branch.',
  APPROVAL_REQUEST_NOT_FOUND: 'This approval request does not exist, or it is not yours to see.',
  REFUND_NOT_FOUND: 'This refund no longer exists for your branch.',
  RIDER_WRITEOFF_NOT_FOUND: 'This write-off no longer exists for your branch.',
  POS_ORDER_LINE_NOT_FOUND: 'An item you chose is no longer on this order.',
  PAYMENT_PART_NOT_FOUND: 'A payment you chose is not part of this bill.',
  BUSINESS_DAY_NOT_FOUND: 'This business day does not exist for your branch.',
  SPARE_NOT_FOUND: 'This spare no longer exists for your branch.',
  RIDER_DEBT_PAYMENT_NOT_FOUND: "This rider's debt payment no longer exists for your branch.",
  // Mahir 3.6b (mahir-3.6b-price-groups-contract.md P-3 … P-5).
  PRICE_GROUP_NOT_FOUND: 'This price group no longer exists for your branch.',
  PRICE_GROUP_TARGET_NOT_FOUND: 'A price group or size of this save no longer exists for your branch.',
};

const DUPLICATE: Record<string, string> = {
  DUPLICATE_DEPARTMENT_NAME: 'A department with this name already exists',
  DUPLICATE_COUNTER_NAME: 'A POS counter with this name already exists',
  DUPLICATE_TABLE_NAME: 'A table with this name already exists',
  DUPLICATE_MENU_CATEGORY_NAME: 'A category with this name already exists',
  DUPLICATE_MENU_ITEM_NAME: 'A menu item or deal with this name already exists',
  DUPLICATE_MENU_ITEM_CODE: 'A menu item or deal with this code already exists',
  DUPLICATE_SIZE_NAME: 'This item already has a size with this name',
  DUPLICATE_ADDON_GROUP_NAME: 'An add-on group with this name already exists',
  DUPLICATE_ADDON_NAME: 'This group already has an add-on with this name',
  DUPLICATE_PAYMENT_METHOD_NAME: 'A payment method with this name already exists',
  DUPLICATE_DELIVERY_AREA_NAME: 'A delivery area with this name already exists',
  DUPLICATE_PRICE_GROUP_NAME: 'A price group with this name already exists',
  DUPLICATE_RIDER_NAME: 'A rider with this name already exists',
  // Mahir 9.2: its own Roman Urdu text in BOOKING_CODE_TEXT.
  DUPLICATE_HALL_NAME: 'Is naam ka hall pehle se hai',
  // Mahir 1.4 (contract 5.5): its own Roman Urdu text in WAITER_TEXT.
  DUPLICATE_WAITER_NAME: 'Is naam ka waiter pehle se hai',
  // Mahir 1.5 (contract 5.5): its own Roman Urdu text in READY_NOTE_TEXT.
  DUPLICATE_READY_NOTE_NAME: 'Yeh note pehle se list mein hai',
  // Mahir 3.1 (D-1): a variant name, or a letter, used by another variant of the branch.
  DUPLICATE_VARIANT_NAME: 'A variant with this name already exists',
  DUPLICATE_VARIANT_LETTER: 'Another variant already has this letter',
};

/** Mahir 1.4 (mahir-1.4-waiter-covers-contract.md 5.5): the Counter's Roman Urdu messages of the waiter codes. */
export const WAITER_TEXT: Record<string, string> = {
  POS_WAITER_NOT_FOUND: 'Waiter nahi mila; list dobara kholein.',
  DUPLICATE_WAITER_NAME: 'Is naam ka waiter pehle se hai.',
  WAITER_INACTIVE: 'Yeh waiter band hai; doosra waiter chunein.',
  NOT_A_DINE_IN_ORDER: 'Waiter aur mehman sirf dine-in order par.',
};

/** Mahir 1.4 (5.5): covers outside 1 … 99. */
export const COVERS_RANGE_MESSAGE = 'Mehman 1 se 99 tak likhein.';

/** Mahir 1.5 (mahir-1.5-remarks-contract.md 5.5): the Roman Urdu messages of the ready-note codes. */
export const READY_NOTE_TEXT: Record<string, string> = {
  POS_READY_NOTE_NOT_FOUND: 'Note nahi mila; list dobara kholein.',
  DUPLICATE_READY_NOTE_NAME: 'Yeh note pehle se list mein hai.',
};

/** Mahir 9.4 (mahir-9.4-groups-levels-contract.md 6): customer groups and levels. */
const CUSTOMER_LABEL_TEXT: Record<string, string> = {
  CUSTOMER_GROUP_NOT_FOUND: 'Group nahi mila; page dobara kholein.',
  CUSTOMER_LEVEL_NOT_FOUND: 'Level nahi mila; page dobara kholein.',
  CUSTOMER_GROUP_INVALID: 'Yeh group nahi mila ya band hai; doosra group chunein.',
  CUSTOMER_LEVEL_INVALID: 'Yeh level nahi mila ya band hai; doosra level chunein.',
  DUPLICATE_CUSTOMER_GROUP_NAME: 'Is naam ka group pehle se hai (shayad band ho; usay chalu karein).',
  DUPLICATE_CUSTOMER_LEVEL_NAME: 'Is naam ka level pehle se hai (shayad band ho; usay chalu karein).',
  DUPLICATE_CUSTOMER_LEVEL_RANK: 'Is tarteeb par pehle se aik level hai; doosra number likhein.',
  CUSTOMER_LEVEL_LIMIT: 'Aik waqt mein zyada se zyada 10 level chalu ho sakte hain; pehle koi level band karein.',
};

/** Mahir 1.5 (5.5): a kitchen or bill remark longer than 140 characters or with refused characters. */
export const REMARK_TEXT_MESSAGE = 'Remarks 140 huroof tak, aik line mein.';
/** Mahir 1.5 (F-4): a ready note that would make the remark longer than 140 characters. */
export const REMARK_TOO_LONG = 'Remarks 140 huroof tak.';

/** Mahir 1.5 (F-5, F-6, F-7): the Counter's Remarks window and cart texts (Roman Urdu, approved Counter design). */
export const REMARKS_TEXT = {
  button: 'Remarks',
  title: 'Remarks',
  kitchenLabel: 'Kitchen remarks (poore order ke liye, kitchen screen aur slip par)',
  billLabel: 'Bill remarks (sirf bill par, kitchen ko nahi jata)',
  hint: "Kisi item ka apna note item kholte waqt likhein. Order bhejne ke baad remarks nahi badalte.",
  privacy: 'Sirf khane ki hidayat; customer ka naam / phone na likhein.',
  save: 'Remarks save karein',
  cancel: 'Cancel',
  close: 'Band karein',
  fixed: 'Bhejne ke baad remarks nahi badalte',
  none: 'Koi remarks nahi',
  kitchenShort: 'Kitchen',
  billShort: 'Bill',
  set: 'remarks lagay hain',
} as const;

/** Mahir 1.6 (mahir-1.6-hold-drafts-contract.md 5.6): the Roman Urdu messages of the held-order codes. */
export const DRAFT_TEXT: Record<string, string> = {
  DRAFT_LIMIT_REACHED: 'Is counter par 20 orders pehle se hold par hain; pehle koi wapas laayen ya hatayen.',
  POS_DRAFT_NOT_FOUND: 'Hold order nahi mila; list dobara kholein.',
  DRAFT_OTHER_COUNTER: 'Yeh hold order {counter_name} ka hai; wahin se wapas laayen.',
  DRAFT_NOT_OPEN: 'Yeh order ab hold par nahi (wapas liya ja chuka, hataya gaya ya din band ho gaya).',
  DRAFT_TOO_LARGE: 'Yeh order hold ke liye bohat bara hai; isay bhej dein ya kuch lines kam karein.',
};

/** Mahir 1.6 (contract 7): the Counter's hold texts. */
export const HOLD_TEXT = {
  holdButton: 'Hold order',
  holdEmpty: 'Hold ke liye cart mein item hon',
  headerButton: (count: number) => `Hold orders (${count})`,
  title: 'Hold orders',
  empty: 'Koi order hold par nahi.',
  walkIn: 'Walk-in',
  resume: 'Wapas laayen',
  discard: 'Hatayen',
  discardAsk: 'Yeh hold order hata dein? Wapas nahi aayega.',
  discardYes: 'Haan, hata dein',
  discardNo: 'Nahi',
  todayPrice: 'aaj ki qeemat',
  heldBy: (name: string) => `Hold kiya: ${name}`,
  ownCounter: 'Yeh counter',
  allCounters: 'Sab counters',
  otherCounter: (counter: string) => `${counter} se wapas laayen`,
  cartFull: (lines: number) => `Cart mein ${lines} line${lines === 1 ? '' : 's'} hain. Pehle current order hold karein ya cart clear karein.`,
  cartHoldFirst: 'Current order hold karke wapas laayen',
  cartClearFirst: 'Cart clear karke wapas laayen',
  cancel: 'Cancel',
  close: 'Band karein',
  loadError: 'Hold orders nahi khul sake.',
  addingRefused: 'Pehle yeh order bhejein ya Clear karein',
  held: 'Order hold par chala gaya · naya order shuru karein',
  holdFailed: 'Order hold nahi hua',
  resumed: 'Hold order wapas aa gaya',
  swapped: 'Order wapas aa gaya · current order hold par chala gaya',
  resumeFailed: 'Hold order wapas nahi aaya',
  noneOnMenu: 'Hold order: koi item aaj menu par nahi',
  discarded: 'Hold order hata diya',
  discardFailed: 'Hold order nahi hata',
  customerGone: 'Saved customer ab nahi mila (ya band hai): naam aur phone wahi hain, customer dobara chunein.',
} as const;

/** Mahir 1.6 (5.6): the text of a held-order code, or null for any other error. */
export function describeDraftCode(error: ApiError): string | null {
  const text = DRAFT_TEXT[error.code];
  if (!text) return null;
  const counter = typeof error.details?.counter_name === 'string' ? error.details.counter_name : 'doosre counter';
  return text.replace('{counter_name}', counter);
}

const INACTIVE: Record<string, string> = {
  DEPARTMENT_INACTIVE: 'The chosen department is switched off. Choose an active department, or switch it on first.',
  MENU_CATEGORY_INACTIVE: 'The chosen category is switched off. Choose an active category, or switch it on first.',
  ADDON_GROUP_INACTIVE: 'An add-on group you chose is switched off. Choose active groups only, or switch it on first.',
  MENU_VARIANT_INACTIVE: 'The chosen variant is switched off. Choose an active variant, or switch it on under Variants first.',
  MENU_SIZE_INACTIVE: 'A deal option you chose is a switched-off size (or its item is switched off). Choose an active one.',
  COUNTER_INACTIVE: 'This POS counter was switched off. Choose another counter for this device.',
  TABLE_INACTIVE: 'This table was switched off. Choose another table.',
  DELIVERY_AREA_INACTIVE: 'This delivery area was switched off. Choose another area.',
  RIDER_INACTIVE: 'This rider is switched off. Choose another rider (he can still pay what he owes).',
  // Mahir 1.2 (contract 3).
  CUSTOMER_INACTIVE: 'This customer is switched off. Choose another customer, or switch this one on under Customers.',
  MARKET_DELIVERY_CREDIT_ONLY: 'Market Delivery: the bill goes only on this customer\'s credit (udhaar). Use Pay & Send with credit.',
  MARKET_DELIVERY_NOT_CHARGED: 'Market Delivery: put the bill on the customer\'s credit before the rider takes it.',
};

/** True for every `DUPLICATE_*` code of the contract. */
export function isDuplicateError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code in DUPLICATE;
}

/** `existing_id` of a `DUPLICATE_*` answer (the record to open instead), if the server sent one. */
export function existingIdOf(error: unknown): string | null {
  if (!isDuplicateError(error)) return null;
  const value = error.details?.existing_id;
  return typeof value === 'string' && value !== '' ? value : null;
}

/** One message for any failed POS-1 read or save. */
/** Mahir 2.3: the order lists take a time range of at most 31 days (the server's ORDER_LIST_MAX_RANGE_DAYS). */
/** Mahir 3.4 (D-4): a timing the server refused (days 1 … 7 once, HH:MM). */
export const TIMING_INVALID_MESSAGE = 'Timing theek nahi: kam se kam aik din chunein, aur waqt 24 ghante wala HH:MM ho (jaise 07:00).';
export const ORDER_RANGE_MESSAGE = 'Pick a From time before the To time, at most 31 days apart.';

/** Mahir 3.5 (D-4, D-6): the names of the menu fields a change wrote (list, undo dialog, MENU_CHANGED_SINCE). */
export const MENU_FIELD_TEXT: Record<string, string> = {
  code: 'code',
  name: 'naam',
  name_ur: 'Urdu naam',
  category_id: 'category',
  department_id: 'department',
  sort_order: 'tarteeb (sort order)',
  active: 'chalu / band',
  order_types: 'order types',
  timing: 'timing',
  prep_minutes: 'tayyari ka waqt',
  addon_group_ids: 'add-on groups',
  variant_id: 'variant',
  color: 'rang',
  min_select: 'kam se kam',
  max_select: 'zyada se zyada',
  letter: 'letter',
  stock_location_id: 'store location',
  price: 'qeemat',
  available: 'aaj milta hai',
  deal_parts: 'deal parts',
};
export const menuFieldText = (field: string) => MENU_FIELD_TEXT[field] ?? field;

/** Mahir 3.5 (D-6): why a change cannot be undone (409 MENU_CHANGE_NOT_UNDOABLE `reason`). */
export const MENU_UNDO_REASON_TEXT: Record<string, string> = {
  CREATE: 'Nayi banayi hui cheez ka Undo nahi hota; zaroorat na ho to usay band (switch off) karein.',
  IMPORT: 'Import ka Undo nahi hota; theek file dobara import karein ya cheez khud badlein.',
  BULK: 'Ikathi tabdeeli (sizes ko variant se jorna, categories ki tarteeb) ka Undo nahi hota.',
  DEAL_PARTS: 'Deal ke parts ka Undo nahi hota; deal khol kar parts khud theek karein.',
  AVAILABILITY: '"Aaj nahi milta" ka Undo yahan nahi hota; Counter par usay wapas chalu karein.',
  NO_CHANGE: 'Is tabdeeli mein wapas likhne ko kuch nahi.',
  OLD_VALUE_INVALID: 'Purani value aaj ke qaide par poori nahi utarti, is liye wapas nahi likhi ja sakti.',
  PRICE_GROUP: 'Price group aur group qeemat ka Undo nahi hota; Price groups page par khud badlein.',
};

/** Mahir 3.5 (D-6, D-7): the two undo refusals, with the reason / the fields changed since. */
export function describeMenuUndo(error: ApiError): string | null {
  if (error.code === 'MENU_CHANGE_NOT_UNDOABLE') {
    const reason = typeof error.details?.reason === 'string' ? error.details.reason : '';
    return MENU_UNDO_REASON_TEXT[reason] ?? 'Is tabdeeli ka Undo nahi ho sakta.';
  }
  if (error.code === 'MENU_CHANGED_SINCE') {
    const fields = Array.isArray(error.details?.fields) ? error.details.fields.filter((field): field is string => typeof field === 'string') : [];
    const named = fields.length > 0 ? ` (${fields.map(menuFieldText).join(', ')})` : '';
    return `Yeh cheez baad mein phir badli gayi${named}, is liye Undo band hai. Nayi tabdeeli list mein upar hai.`;
  }
  return null;
}

/** Mahir 9.1 (mahir-9.1-complaints-reviews-contract.md 5): complaints and reviews. */
const FEEDBACK: Record<string, string> = {
  COMPLAINT_NOT_FOUND: 'Yeh shikayat nahi mili (shayad kisi aur branch ki hai).',
  REVIEW_NOT_FOUND: 'Yeh review nahi mila (shayad kisi aur branch ka hai).',
  COMPLAINT_NOTE_REQUIRED: 'Mansookh karne ya dobara kholne ke liye note likhein.',
  COMPLAINT_NOTHING_TO_SAVE: 'Note likhein ya kuch badlein, phir save karein.',
  COMPLAINT_ORDER_INVALID: 'Yeh order ya is ka item nahi mila. Order dobara chunein.',
  REVIEW_ORDER_INVALID: 'Yeh order nahi mila. Order dobara chunein.',
  COMPLAINT_ASSIGNEE_INVALID: 'Yeh shakhs ab shikayat ka zimmedar nahi ban sakta. Kisi aur ko chunein.',
  COMPLAINT_CHANGED: 'Kisi aur ne abhi is shikayat par kaam kiya. "Dobara dekhein" dabayein, phir save karein.',
  COMPLAINT_STATUS_INVALID: 'Is halat mein shikayat par yeh kaam nahi ho sakta. "Dobara dekhein" dabayein.',
  REVIEW_ALREADY_COMPLAINT: 'Is review se shikayat pehle hi ban chuki hai.',
};

export function describePosError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  const suffix = codeSuffix(error);
  if (error.code === 'NETWORK_ERROR') return error.message;
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  if (error.status === 403 && (error.code === 'OWN_SHIFT_REVIEW' || error.code === 'OWN_CREDIT_REQUEST' || error.code === 'STATION_NOT_ALLOWED')) {
    return `${describePos3(error) ?? error.message} ${suffix}`;
  }
  if (error.status === 403 && (error.code === 'OWN_APPROVAL_REQUEST' || error.code === 'STATION_ACCESS_REFUSED')) {
    return `${describePos5(error) ?? error.message} ${suffix}`;
  }
  if (error.status === 403) return NO_PERMISSION_MESSAGE;
  const waiter = WAITER_TEXT[error.code];
  if (waiter) return `${waiter} ${suffix}`;
  if (error.code === 'VALIDATION_ERROR' && error.issues?.[0]?.path.includes('covers')) return `${COVERS_RANGE_MESSAGE} ${suffix}`;
  const readyNote = READY_NOTE_TEXT[error.code];
  if (readyNote) return `${readyNote} ${suffix}`;
  const customerLabel = CUSTOMER_LABEL_TEXT[error.code];
  if (customerLabel) return `${customerLabel} ${suffix}`;
  // Mahir 1.11 (contract 5): the blacklist, planned rider and correction codes (block at the end of this file).
  const customerDelivery = describeCustomerDeliveryCode(error);
  if (customerDelivery) return `${customerDelivery} ${suffix}`;
  // Mahir 9.2 (contract 7): halls, tables and bookings (block at the end of this file).
  const booking = describeBookingCode(error);
  if (booking) return `${booking} ${suffix}`;
  const remarkPath = error.issues?.[0]?.path;
  if (error.code === 'VALIDATION_ERROR' && (remarkPath?.includes('kitchen_remark') || remarkPath?.includes('bill_remark'))) return `${REMARK_TEXT_MESSAGE} ${suffix}`;
  // Mahir 2.3 (mahir-2-order-lists-contract.md 4): the Done-orders CSV and the order-list time range.
  if (error.code === 'ORDER_EXPORT_TOO_LARGE' || error.code === 'BILLS_EXPORT_TOO_LARGE') {
    const max = typeof error.details?.max_rows === 'number' ? error.details.max_rows : null;
    // Mahir 8.2: the report pages speak Roman Urdu.
    if (error.code === 'BILLS_EXPORT_TOO_LARGE') {
      return `Ek file ke liye bills bohat zyada hain${max !== null ? ` (zyada se zyada ${max.toLocaleString('en-US')})` : ''}. Din ya filter kam kar ke dobara download karein.`;
    }
    return `Too many orders for one file${max !== null ? ` (at most ${max.toLocaleString('en-US')})` : ''}. Narrow the dates or filters, then download again. ${suffix}`;
  }
  // Mahir 3.4 (D-4): the timing of a category, item or deal (checked here first: its path also has "from" / "to").
  if (error.code === 'VALIDATION_ERROR' && error.issues?.[0]?.path.includes('timing')) return `${TIMING_INVALID_MESSAGE} ${suffix}`;
  if (error.code === 'VALIDATION_ERROR' && (error.issues?.[0]?.path.includes('from') || error.issues?.[0]?.path.includes('to'))) {
    return `${ORDER_RANGE_MESSAGE} ${suffix}`;
  }
  const draft = describeDraftCode(error);
  if (draft) return `${draft} ${suffix}`;
  const undo = describeMenuUndo(error);
  if (undo) return `${undo} ${suffix}`;
  if (error.code === 'COMPLAINT_EXPORT_TOO_LARGE' || error.code === 'REVIEW_EXPORT_TOO_LARGE') {
    const max = typeof error.details?.max_rows === 'number' ? ` (zyada se zyada ${error.details.max_rows.toLocaleString('en-US')})` : '';
    return `Aik file ke liye bohat zyada lines hain${max}. Din ya filter kam karein. ${suffix}`;
  }
  const feedback = FEEDBACK[error.code];
  if (feedback) return `${feedback} ${suffix}`;
  const notFound = NOT_FOUND[error.code];
  if (notFound) return `${notFound} Reload the page. ${suffix}`;
  const duplicate = DUPLICATE[error.code];
  if (duplicate) {
    return `${duplicate} (it may be switched off — switch that one on instead of adding it again). ${suffix}`;
  }
  const inactive = INACTIVE[error.code];
  if (inactive) return `${inactive} ${suffix}`;
  switch (error.code) {
    case 'VALIDATION_ERROR':
      return error.issues?.[0] ? `${error.issues[0].message}. ${suffix}` : `Some values are not valid. Check the form. ${suffix}`;
    case 'DEPARTMENT_REQUIRED':
      return `Choose a department for this item — it decides which kitchen gets the slip. ${suffix}`;
    case 'DEAL_PART_OPTIONS_INVALID':
      return `A fixed part needs exactly one option and a choice part at least two, each used once. Check the marked parts. ${suffix}`;
    case 'DEAL_OPTION_NOT_ITEM':
      return `A deal option must be a size of a menu item — a deal cannot be put inside another deal. ${suffix}`;
    case 'LAST_ACTIVE_SIZE':
      return `An item needs at least one active size. Switch off the item instead. ${suffix}`;
    case 'DEAL_SIZE_FIXED':
      return `A deal has exactly one price: its size cannot be added to or switched off. ${suffix}`;
    case 'MENU_BULK_CHANGED':
      return `Someone else changed some of these names or prices meanwhile. Nothing was saved — check the menu again, then save. ${suffix}`;
    case 'PRICE_GROUP_TYPE_TAKEN':
      return `An order type can be in only one price group that is on. Take it out of the other group (or switch that group off) first. ${suffix}`;
    case 'PRICE_CHANGED':
      return `Someone else changed this price while you were editing. The new price is shown — check it and save again. ${suffix}`;
    // POS-2 (pos-2-contract 6.13).
    case 'NO_OPEN_DAY':
      return `The business day has not been started. Start the day first (or ask whoever starts it), then send again. ${suffix}`;
    case 'DAY_ALREADY_OPEN':
      return `A business day is already open. ${suffix}`;
    case 'DAY_NOT_OPEN':
      return `This business day is already closed. ${suffix}`;
    case 'DAY_HAS_OPEN_ORDERS':
      return `The day still has orders that are not Done. Hand them over (Done) first, then close the day. ${suffix}`;
    case 'MENU_CHANGED':
      return `Prices on the menu changed while the order was being taken. The new prices are shown in the cart — check them and send again. ${suffix}`;
    case 'ITEM_NOT_AVAILABLE':
      return `Some items in the cart can no longer be sold today. Remove the lines marked in red, then send again. ${suffix}`;
    case 'DEAL_CHOICE_INVALID':
      return `A deal in the cart no longer matches the menu (its parts changed). Remove it and add it again. ${suffix}`;
    // Mahir 3.3 (mahir-3.3-addons-studio-contract.md D-1 … D-3).
    case 'ADDON_RULE_BROKEN':
      return `Kuch lines ke add-on group ka qaida (kam se kam / zyada se zyada) poora nahi. Laal line par tap karke add-on theek karein, phir bhejein. ${suffix}`;
    // Mahir 3.4 (mahir-3.4-food-timing-contract.md D-6).
    case 'ITEM_OUTSIDE_TIME':
      return `Kuch lines ka waqt abhi nahi (time se bahar). Laal line hatayein (ya ijazat ho to "Time se bahar bechein" dabayein), phir bhejein. ${suffix}`;
    case 'ADDON_GROUP_MIN_TOO_HIGH': {
      const count = typeof error.details?.active_addon_count === 'number' ? error.details.active_addon_count : null;
      return `Kam se kam utne hi ho sakte hain jitne is group mein chalu add-on hain${count !== null ? ` (abhi ${count})` : ''}. Pehle add-on barhayein ya "Kam se kam" kam karein. ${suffix}`;
    }
    case 'MENU_ITEM_INACTIVE':
      return `Band (switched-off) item par add-on group nahi lag sakta. Pehle item chalu karein. ${suffix}`;
    case 'ORDER_DONE':
      return `This order is already Done and cannot change. ${suffix}`;
    case 'ORDER_NOT_READY':
      return `Some items of this order are not marked Ready yet. ${suffix}`;
    case 'BATCH_LIMIT':
      return `This order already has the most added batches (99). Take a new order instead. ${suffix}`;
    case 'IDEMPOTENCY_CONFLICT':
      return `This send was already used for a different cart. Press Send again. ${suffix}`;
    // Mahir 1.2 (mahir-1.2-customer-address-contract.md 3).
    case 'DUPLICATE_ADDRESS':
      return `The customer already has this address. Choose it from the list. ${suffix}`;
    case 'ADDRESS_LIMIT':
      return `The customer already has the most saved addresses (20). Switch one off under Customers first. ${suffix}`;
    case 'CUSTOMER_REQUIRED':
      return `A delivery order needs a saved customer. Choose the customer or add a new one, then send again. ${suffix}`;
    case 'IDEMPOTENCY_KEY_REQUIRED':
    case 'INVALID_IDEMPOTENCY_KEY':
      return `The order could not be sent safely. Reload the page and try again. ${suffix}`;
    default: {
      // POS-5 first: it reads POS-5 details of reused codes (ALREADY_DECIDED with a request, ORDER_ALREADY_PAID with a bill).
      const known = describePos5(error) ?? describePos3(error) ?? describePos4(error);
      return known ? `${known} ${suffix}` : error.message;
    }
  }
}

/** POS-3 codes (pos-3-contract 6.12): plain English, what happened and what to do. */
function describePos3(error: ApiError): string | null {
  const details = error.details ?? {};
  switch (error.code) {
    case 'NO_OPEN_SHIFT':
      return 'You have no open shift. Open your shift (float in the drawer) to take payments; Quick Order still works.';
    case 'SHIFT_ALREADY_OPEN':
      return 'You already have an open shift.';
    case 'COUNTER_HAS_OPEN_SHIFT':
      return `This counter already has an open shift${typeof details.cashier_name === 'string' ? ` (${details.cashier_name})` : ''}. Choose another counter, or ask that cashier to close it.`;
    case 'SHIFT_NOT_OPEN':
      return 'This shift is already closed.';
    case 'SHIFT_CHANGED':
      return 'Money came in or went out since the figures were shown. The new figures are shown — count again and close.';
    case 'SHIFT_HAS_PENDING_CREDIT':
      return 'A credit approval of this shift is still waiting. Withdraw it, or wait for the Owner / Manager to decide, then close the shift.';
    case 'SHIFT_NOT_CLOSED':
      return 'Only a closed shift can be reviewed.';
    case 'SHIFT_ALREADY_REVIEWED':
      return `This shift was already reviewed${typeof details.reviewed_by_name === 'string' ? ` by ${details.reviewed_by_name}` : ''}.`;
    case 'SHIFT_COUNTER_MISMATCH':
      return "Your shift is open at another counter. Orders with payment are taken at your shift's counter.";
    case 'CASH_OUT_EXCEEDS_DRAWER':
      return `There is not that much cash in the drawer${typeof details.expected_cash === 'string' ? ` (Rs ${formatMoney(details.expected_cash)})` : ''}.`;
    case 'CLOSE_NOTE_REQUIRED':
      return 'The counted cash differs from the expected cash. Write the reason for the difference.';
    case 'OWN_SHIFT_REVIEW':
      return 'You cannot review your own shift or a shift you closed yourself. Another Owner or Manager reviews it.';
    case 'OWN_CREDIT_REQUEST':
      return 'You asked for this approval yourself. Another Owner or Manager must decide it.';
    case 'ORDER_ALREADY_PAID':
      return 'This order is already paid.';
    case 'ORDER_PAID':
      return 'This order is paid; take a new order for the extra item.';
    case 'ORDER_DAY_CLOSED':
      return `This order belongs to a closed business day${typeof details.business_date === 'string' ? ` (${details.business_date})` : ''} and cannot be paid here.`;
    case 'BILL_TOTAL_CHANGED':
      return 'The bill total changed (the tax setting was changed). The new total is shown — check it with the customer and pay again.';
    case 'PAYMENT_TOTAL_MISMATCH':
      return 'The payment parts do not add up to the bill total. Close the dialog and try again; tell the Manager if it happens again.';
    case 'PAYMENT_METHOD_INACTIVE':
      return 'A payment method you chose was switched off. Choose another method.';
    case 'REFERENCE_REQUIRED':
      return 'This payment method needs a reference (slip or transaction number). Type it and pay again.';
    case 'CREDIT_NOT_ALLOWED':
      return 'This customer may not take credit (credit is off or the customer is switched off). Choose another way to pay.';
    case 'CREDIT_LIMIT_EXCEEDED':
      return 'This credit is over the customer\'s limit.';
    case 'CREDIT_APPROVAL_PENDING':
      return 'A credit approval for this order is still waiting. Wait for the decision, withdraw it, or pay by cash / card instead.';
    case 'CREDIT_REQUEST_STALE':
      return "The customer's balance or limit (or the bill) changed since the cashier asked. Ask the cashier to send it again.";
    case 'ALREADY_DECIDED':
      return 'This credit request was already decided.';
    case 'ADVANCE_NOT_ALLOWED':
      return `This customer cannot keep an advance (credit is off or the customer is switched off). Take at most the outstanding${typeof details.outstanding === 'string' ? ` (Rs ${formatMoney(details.outstanding)})` : ''}.`;
    case 'OPENING_BALANCE_EXISTS':
      return 'This customer already has an opening balance.';
    case 'CUSTOMER_LEDGER_STARTED':
      return 'This customer already has bills or payments, so an opening balance can no longer be entered.';
    case 'DUPLICATE_CUSTOMER_PHONE':
      return `A customer with this phone already exists${isRecord(details.customer) && typeof details.customer.name === 'string' ? ` (${details.customer.name})` : ''}. Open that customer instead.`;
    case 'CASH_METHOD_REQUIRED':
      return 'Cash cannot be switched off: every counter takes cash.';
    case 'DAY_HAS_UNPAID_ORDERS':
      return 'The day still has unpaid orders. Take their payment first, then close the day.';
    case 'DAY_HAS_OPEN_SHIFTS':
      return 'A shift of the day is still open. Close every shift first, then close the day.';
    case 'STATION_NOT_ALLOWED':
      return 'A department screen cannot do this.';
    default:
      return null;
  }
}

/** POS-4 codes (pos-4-contract 6.12): plain English, what happened and what to do. */
export function describePos4(error: ApiError): string | null {
  const details = error.details ?? {};
  const money = (value: unknown) => (typeof value === 'string' ? ` (Rs ${formatMoney(value)})` : '');
  switch (error.code) {
    case 'DELIVERY_CHARGE_CHANGED':
      return 'The delivery charge changed meanwhile. The new charge is shown — check it with the customer and try again.';
    case 'DELIVERY_CHARGE_ABOVE_AREA':
      return `The delivery charge can only be lowered or removed, never raised above the area's charge${money(details.area_delivery_charge)}.`;
    case 'ORDER_HAS_NO_DELIVERY_AREA':
      return 'This delivery order was taken before delivery areas existed, so it has no area. It cannot be handed to a rider here.';
    case 'NOT_A_DELIVERY_ORDER':
      return 'Only delivery orders go to a rider or have a delivery charge.';
    case 'ALREADY_HANDED_OVER':
      return 'This order went with a rider: its amount stays as on his slip, and it goes with no second rider.';
    case 'CHANGE_EXCEEDS_DRAWER':
      return `There is not that much cash in your drawer${money(details.expected_cash)}. Give less change.`;
    case 'ORDER_WITH_RIDER':
      return `This order is out with ${typeof details.rider_name === 'string' ? details.rider_name : 'a rider'}. Receive the money from the rider (Riders → Payment received).`;
    // UI Counter 8: "Rider wapas".
    case 'RIDER_OUT_CHANGED':
      return 'Rider is beech naya order le kar nikla hai. List dobara parhi gayi: phir se dekh kar dabayein.';
    case 'HANDOVER_NOT_OUT':
      return 'This order was already received from the rider or put in Due orders, at this or another POS.';
    case 'HANDOVER_OTHER_RIDER':
      return 'This order is out with another rider.';
    // Mahir 2.8 (owner answer 4): the Delivered step.
    case 'HANDOVER_ALREADY_DELIVERED':
      return 'This order was already marked delivered (at this or another POS).';
    case 'CHANGE_NOT_OUT':
      return "This rider's change was already counted back.";
    case 'RIDER_TOTAL_CHANGED':
      return "What the rider owes changed meanwhile (another POS received some of it). The list is shown again — check it and receive again.";
    case 'DAY_HAS_RIDERS_OUT':
      return 'Riders are still out. A Manager or the Owner can close the day; what they owe carries to the next day.';
    // UI Counter 7: the "Due" button.
    case 'ORDER_IS_DUE':
      return 'This order is in Due orders. Take it out of Due first (Due orders → Due se nikalein).';
    case 'NOTHING_DUE':
      return 'Nothing is to be paid for this order, so it cannot be Due. Receive its bill of Rs 0.';
    case 'MARKET_DELIVERY_NOT_DUE':
      return "A Market Delivery order goes on its customer's account, not to Due orders.";
    case 'TAX_LOCKED_DUE_ORDERS':
      return 'The tax setting cannot change while orders wait in Due orders. Receive or cancel them first.';
    case 'TAX_LOCKED_RIDERS_OUT':
      return 'The tax setting cannot change while unpaid bills are out with riders. Receive the riders\' money first.';
    default:
      return null;
  }
}

/** "2026-11-08" → "8 Nov" (a business date in a message). */
function dateText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${Number(match[3])} ${MONTHS[Number(match[2]) - 1] ?? match[2]}` : value;
}

/** "21:05" in Karachi time, as on the receipt. */
function clockText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
}

/** "Unpaid bill printed 21:05 for Rs 2,550" (M-3, N-1), or null without a print. */
export function unpaidPrintText(print: { printed_at: string; total: string } | null | undefined): string | null {
  if (!print) return null;
  const at = clockText(print.printed_at);
  return `Unpaid bill printed${at ? ` ${at}` : ''} for Rs ${formatMoney(print.total)}`;
}

/** POS-5 codes (pos-5-contract 6.12): plain English, what happened and what to do. */
export function describePos5(error: ApiError): string | null {
  const details = error.details ?? {};
  const money = (value: unknown) => (typeof value === 'string' ? ` (Rs ${formatMoney(value)})` : '');
  const request = isRecord(details.approval_request) ? details.approval_request : null;
  switch (error.code) {
    case 'OWN_APPROVAL_REQUEST':
      return 'You asked for this yourself. Another Owner or Manager must decide it.';
    case 'STATION_ACCESS_REFUSED':
      return 'A department screen cannot do this.';
    case 'APPROVAL_PENDING':
      return `A request for this order is already waiting for an Owner / Manager${request && typeof request.request_number === 'number' ? ` (AR-${request.request_number})` : ''}. Wait for the decision, or withdraw it.`;
    case 'ALREADY_DECIDED': {
      if (!request) return null; // POS-3's credit request text
      const verb = request.status === 'APPROVED' ? 'approved' : request.status === 'REJECTED' ? 'rejected' : request.status === 'WITHDRAWN' ? 'withdrawn' : request.status === 'STALE' ? 'closed (the order changed)' : 'decided';
      const by = typeof request.decided_by_name === 'string' ? ` by ${request.decided_by_name}` : '';
      const at = clockText(request.decided_at);
      return `This request was already ${verb}${by}${at ? ` · ${at}` : ''}.`;
    }
    case 'APPROVAL_STALE':
      return 'The order changed since it was asked; it cannot be approved. Ask the cashier to send it again.';
    case 'APPROVAL_NOT_STALE':
      return 'The order is as it was asked again. Approve or reject the request.';
    case 'ORDER_ALREADY_PAID':
      return details.bill !== undefined ? 'This order is already paid. After payment, money goes back only by a refund of the bill.' : null;
    case 'ORDER_CANCELLED':
      return 'This order is cancelled.';
    case 'ORDER_WRITTEN_OFF':
      return 'This order was written off with its rider; it can no longer be paid or changed.';
    case 'DISCOUNT_EXISTS':
      return 'This already has a discount. Remove the current discount first to give another.';
    case 'DISCOUNT_NOT_ACTIVE':
      return 'This discount was already removed.';
    case 'DISCOUNT_TOO_LARGE':
      return `The discount is more than what is left to discount${money(details.base_amount)}.`;
    case 'DISCOUNT_CHANGED':
      return 'The order changed meanwhile (items added or cancelled). The new figures are shown — check them and try again.';
    case 'NOTHING_TO_DISCOUNT':
      return 'Nothing is left to discount on this order.';
    case 'LINE_NOT_DISCOUNTABLE':
      return details.why === 'DEAL_PART' ? 'A part of a deal cannot get its own discount — discount the whole deal.' : 'This item is cancelled; it cannot get a discount.';
    case 'QUANTITY_EXCEEDS_LEFT':
      return 'More than is left of an item was chosen (some was cancelled meanwhile). The items are shown again — choose again.';
    case 'LINE_HAS_DISCOUNT':
      return 'This item has a discount, so it is cancelled only whole (its discount is removed with it).';
    case 'CANCEL_CHANGED':
      return 'The order changed meanwhile. The new figures are shown — check them and cancel again.';
    case 'REFUND_EXCEEDS_BILL':
      return `That is more than is left to refund on this bill${money(details.refundable)}.`;
    case 'REFUND_PART_EXCEEDS_PAYMENT':
      return `A part is more than is left of that payment${money(details.left)}.`;
    case 'REFUNDABLE_CHANGED':
      return `Another refund of this bill was made meanwhile${typeof details.refundable === 'string' ? ` (Rs ${formatMoney(details.refundable)} left)` : ''}. The new figures are shown — check them and refund again.`;
    case 'REFUND_EXCEEDS_DRAWER':
      return `There is not that much cash in the drawer${money(details.expected_cash)}. Refund less in cash, or by the method it was paid with.`;
    case 'BILL_FULLY_REFUNDED':
      return 'This bill is already refunded in full.';
    case 'REFUND_TOO_OLD': {
      const last = dateText(details.last_refund_date);
      const bill = dateText(details.bill_date);
      return `Bills older than 7 days are not refunded${bill ? ` (bill of ${bill}` : ''}${bill && last ? `; the last refund day was ${last})` : bill ? ')' : ''}.`;
    }
    case 'UNPAID_BILL_PRINTED':
      return `${unpaidPrintText(typeof details.printed_at === 'string' && typeof details.total === 'string' ? { printed_at: details.printed_at, total: details.total } : null) ?? 'An unpaid bill was printed'} — the customer may have this bill. Confirm to go on.`;
    case 'DAY_DATE_BEFORE_LATEST':
      return `The computer's clock is behind the last business day${dateText(details.latest_date) ? ` (${dateText(details.latest_date)})` : ''}; fix the date and time.`;
    case 'READY_TAKEBACK_SPARE_EXISTS':
      return 'This Ready cannot be taken back: its food became a spare, or came from one.';
    case 'HANDOVER_PAID_BEFORE':
      return 'An order paid before hand-over is not written off: nothing is owed on it.';
    case 'HANDOVER_NOT_DUE':
      return "Not due yet — tick 'Write off before due time' to go on.";
    case 'SPARE_NOT_OPEN':
      return 'This spare was already used or wasted (on another screen).';
    case 'SPARE_NOT_SUITABLE':
      return details.why === 'DAY' ? 'This spare belongs to another business day.' : details.why === 'LINE_NOT_NEW' ? 'This item is already Ready.' : 'This spare is not the same item, size or department.';
    case 'SPARE_TOO_SMALL':
      return `The spare is smaller than this item${typeof details.left === 'number' ? ` (only ${details.left} left)` : ''}.`;
    case 'DEBT_EXCEEDED':
      return `That is more than the rider owes${money(details.debt)}.`;
    case 'DEBT_CHANGED':
      return `What the rider owes changed meanwhile${money(details.debt)}. Check it and receive again.`;
    case 'DAY_HAS_PENDING_APPROVALS':
      return 'Requests are still waiting for an Owner / Manager. They decide them first (or the cashier withdraws his own), then close the day.';
    case 'SHIFT_HAS_PENDING_REFUND':
      return 'A refund request paying cash from this shift is still waiting. Wait for the decision or withdraw it, then close the shift.';
    default:
      return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The `DEAL_PART_OPTIONS_INVALID` part indexes (positions in the request), if any. */
export function invalidPartIndexes(error: unknown): number[] {
  if (!(error instanceof ApiError) || error.code !== 'DEAL_PART_OPTIONS_INVALID') return [];
  const parts = error.details?.parts;
  return Array.isArray(parts) ? parts.filter((value): value is number => typeof value === 'number') : [];
}

/** Text for the sellability reason of a row ("Not on POS" tooltip). */
export const NOT_SELLABLE_TEXT: Record<string, string> = {
  INACTIVE: 'Switched off',
  NOT_AVAILABLE: 'Marked not available today',
  CATEGORY_INACTIVE: 'Its category is switched off',
  DEPARTMENT_INACTIVE: 'Its department is switched off',
  DEAL_PART_UNAVAILABLE: 'A part of this deal has no option that can be sold now',
};

/** Mahir 1.7 (mahir-1.7-place-order-contract.md 7.5): Send & Print and Cash & Send. */
export const PLACE_TEXT = {
  sendAndPrint: 'Send & Print',
  sendAndPrintKeys: 'Ctrl+Shift+Enter',
  cashAndSend: 'Cash & Send',
  cashAndSendKeys: 'F9',
  cashOff: 'Cash method band hai',
  printFailed: (order: string, reason: string) => `${order} bhej diya gaya, lekin bill print nahi hua: ${reason}. Order detail se 'Print bill (unpaid)' karein.`,
  /** PKQ-113 (contract 13, Q-1): the unpaid send on every order type (was "Send without payment" / "Send to kitchen"). */
  quickOrder: 'Quick Order',
  quickOrderKeys: 'Ctrl+Enter',
} as const;

/**
 * Mahir 2.8: the message of a failed "Delivered". HANDOVER_NOT_OUT here means the order is no longer out with the
 * rider (back, received, written off or cancelled), not only received.
 */
export function describeDeliveredError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'HANDOVER_NOT_OUT') {
    return `This order is no longer out with the rider (back, received, written off or cancelled). ${codeSuffix(error)}`;
  }
  return describePosError(error);
}

/* ---- Mahir 1.8: discount popup with manager password (mahir-1.8-discount-popup-contract.md 4, 6, 9 F-1) ---- */

export const APPROVER_TEXT = {
  heading: 'Manager / Owner ki manzoori',
  username: 'Manager user name',
  password: 'Manager password',
  note: 'Password sirf is discount ke liye check hota hai, save nahi hota. Ghalat password baar baar dene par kuch der ke liye band.',
  approve: 'Manager se pakka',
  request: 'Request bhejein',
  missing: 'Manager ka user name aur password likhein.',
  notAccepted: 'User name ya password ghalat hai, ya is user ko discount manzoor karne ki ijazat nahi.',
  tooMany: 'Bohat ghalat koshishen — thori der baad dobara karein.',
  passwordAgain: 'Password dobara likhein.',
  printedSince: 'Is dauran unpaid bill print hua — banner dekh kar Manager dobara password de.',
  counterLabel: 'counter',
  // Cart (new order, D-3, F-1, F-3): the discount waits in the cart; the popup comes at Send / Pay & Send.
  dialogTitle: 'Discount ki manzoori',
  back: 'Wapas',
  cartBadge: 'Manager approval needed',
  cartNote: 'Yeh discount cart mein rahega. Send ya Pay & Send par Manager / Owner apna user name aur password dega.',
  summaryDiscount: 'Discount',
  summaryNewTotal: 'Naya total',
  summaryReason: 'Wajah',
} as const;

/** The approver refusals that keep the popup open (403 / 423 / 429 / 409 APPROVER_PASSWORD_REQUIRED), or null for any other error. */
export function describeApproverError(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const suffix = codeSuffix(error);
  if (error.code === 'APPROVER_NOT_ACCEPTED') return `${APPROVER_TEXT.notAccepted} ${suffix}`;
  if (error.code === 'APPROVER_LOCKED') {
    const at = clockText(error.details?.locked_until);
    return `Account band hai${at ? ` ${at} tak` : ''}. ${suffix}`;
  }
  if (error.code === 'APPROVER_TOO_MANY_TRIES') return `${APPROVER_TEXT.tooMany} ${suffix}`;
  if (error.code === 'APPROVER_PASSWORD_REQUIRED') return `${APPROVER_TEXT.passwordAgain} ${suffix}`;
  return null;
}

/* ---- Mahir 1.9: Pay in Bank and banks list (mahir-1.9-pay-in-bank-contract.md 2, 9 F-2 – F-9) ---- */

export const BANK_TEXT = {
  payInBank: 'Pay in Bank',
  payInBankKeys: 'F8',
  chooseBank: 'Bank chunein',
  reference: 'Transaction / reference no.',
  referencePlaceholder: 'Maslan TRX-123456',
  referenceMissing: 'Is bank ke liye transaction / reference no. likhein.',
  confirm: 'Bank mein paid · Send',
  cancel: 'Cancel',
  total: 'Total',
  /** F-3: no active BANK method (the button's hint and the dialog's note). */
  bankOff: 'Koi bank set nahi — Owner / Manager setup mein bank add karein',
  kindLabel: 'Bank',
  accountNo: 'Account number',
  accountHint: '4 se 34 haroof: number, letters, space ya hyphen (IBAN bhi chalega)',
  accountError: 'Account number 4 se 34 haroof ka ho: letters, digits, space ya hyphen; kam az kam 4 letters / digits.',
  referenceRequired: 'Transaction number zaroori',
  /** F-9: the subtotal row under the per-bank lines. */
  bankTotal: 'Bank (total)',
} as const;

/** D-7: the masked account, e.g. "A/c …1234"; null without the last 4. */
export function maskedAccount(last4: string | null | undefined): string | null {
  return last4 ? `A/c …${last4}` : null;
}

/** D-7: the client's copy of the server's account number rule (the server checks again). */
export function accountNoError(value: string): string | null {
  const text = value.trim();
  const ok = text.length >= 4 && text.length <= 34 && /^[A-Za-z0-9]([A-Za-z0-9 -]*[A-Za-z0-9])?$/.test(text) && text.replace(/[^A-Za-z0-9]/g, '').length >= 4;
  return ok ? null : BANK_TEXT.accountError;
}

/* ---- Mahir 1.10: top bar — expense, expense list, cash handover, register detail (mahir-1.10-top-bar-contract.md 6, 9) ---- */

export const TOP_BAR_TEXT = {
  register: 'Register',
  shiftSince: (time: string) => `Shift ${time} se`,
  addExpense: '+ Add Expense',
  expenseList: 'Expense List',
  cashHandover: 'Cash Handover',
  registerDetail: 'Register Detail',
  drawer: 'Drawer mein cash',
  noShift: 'Pehle shift kholein',
  // Add Expense (F-2 EXPENSE).
  expenseTitle: 'Add Expense',
  head: 'Expense head',
  chooseHead: 'Head chunein',
  noHeads: 'Koi head nahi — Owner / Manager setup mein head banayein',
  amount: 'Raqam (Rs)',
  amountPlaceholder: 'Maslan 850',
  detail: 'Tafseel / wajah',
  detailPlaceholder: 'Maslan 2 dabbe doodh, Ali Store',
  expenseNote: 'Paise aap ke drawer se nikal kar shift mein "Expense" likhe jayenge. Heads ki list Owner/Manager setup mein banayenge.',
  saveExpense: 'Expense save karein',
  expenseSaved: (amount: string) => `Expense save ho gaya · ${amount} drawer se`,
  // Cash Handover (F-2 HANDOVER).
  handoverTitle: 'Cash Handover',
  handoverAmount: 'Kitne paise de rahe hain (Rs)',
  handoverAmountPlaceholder: 'Maslan 20,000',
  handoverReason: 'Wajah (optional)',
  handoverReasonPlaceholder: 'Maslan drawer bhar gaya',
  receiverHeading: 'Lene wala (Manager / Owner) pakka kare',
  receiverNote: 'Password sirf is handover ki tasdeeq ke liye check hota hai, save nahi hota. Ghalat password baar baar dene par kuch der ke liye band.',
  receiverNotAccepted: 'User name ya password ghalat hai, ya yeh user cash nahi le sakta.',
  saveHandover: 'Paise de diye · Pakka',
  handoverSaved: (amount: string) => `${amount} de diye · pakka`,
  // Correction (F-2 CORRECTION, D-9).
  correctionTitle: 'Expense wapas',
  correctionNote: 'Yeh expense ki poori raqam ka ulta "Cash in" hai. Phir sahi expense dobara likhein.',
  correctionReason: 'Wajah (kya ghalat tha)',
  saveCorrection: 'Wapas karein',
  correctionSaved: 'Expense wapas ho gaya',
  // Expense List (F-3).
  listTitle: 'Expense List',
  day: 'Din',
  myOpenShift: 'Meri khuli shift',
  allHeads: 'Sab heads',
  myShift: 'Meri shift',
  allCashiers: 'Sab cashiers',
  colTime: 'Waqt',
  colHead: 'Head',
  colDetail: 'Tafseel',
  colBy: 'Kis ne',
  colAmount: 'Raqam',
  corrected: 'corrected',
  total: 'Kul expense',
  gross: 'Kul likha',
  correctedTotal: 'Wapas',
  byHead: 'Head ke hisaab se',
  listNote: 'Ghalat expense mitaya nahi jata: ulta "Cash in" wajah ke saath likha jata hai.',
  undo: 'Ghalat hai — wapas karein',
  noExpenses: 'Koi expense nahi.',
  noOpenShiftList: 'Aap ki koi khuli shift nahi. Pichla din dekhne ke liye din chunein.',
  loadMore: 'Aur dikhayein',
  close: 'Band karein',
  print: 'Print',
  // Register Detail (F-6).
  detailTitle: 'Register Detail',
  openTag: '(khuli)',
  printSlip: 'Print (80 mm)',
  pickShift: 'Khuli shift',
  noOpenShifts: 'Abhi koi khuli shift nahi.',
  // Figures (section 8, F-4).
  expenseLine: 'Expense',
  handoverLine: 'Cash handover',
  otherOutLine: 'Other cash out',
  cashOutTotal: 'Cash out (total)',
  correctedSuffix: (amount: string) => `(${amount} corrected)`,
  expensesByHead: 'Expenses by head',
  handedOver: 'Cash handed over',
  entryExpense: (head: string) => `Expense · ${head}`,
  entryHandover: (name: string) => `Cash handover → ${name} (pakka)`,
  entryCorrection: 'Expense wapas',
  // Billing setup (F-5).
  headsSection: 'Expense heads',
  addHead: 'Head add karein',
  editHead: (name: string) => `Edit ${name}`,
  headName: 'Head ka naam',
  headNameHint: '1 se 40 haroof, maslan Kitchen saamaan',
  headNameError: 'Naam 1 se 40 haroof ka likhein.',
  headOrder: 'Order',
  headActive: 'Active (Add Expense mein dikhe)',
  headsNote: 'Head kabhi delete nahi hota: band karein to naye expense mein nahi dikhega; purane expense apna naam rakhte hain.',
  noHeadsYet: 'Abhi koi expense head nahi.',
} as const;

const TOP_BAR_CODES: Record<string, string> = {
  EXPENSE_HEAD_NOT_FOUND: 'Yeh expense head is branch mein nahi mila. Page dobara kholein.',
  DUPLICATE_EXPENSE_HEAD_NAME: 'Is naam ka expense head pehle se hai (shayad band hai — usay on karein).',
  EXPENSE_HEAD_INACTIVE: 'Yeh expense head band ho chuka. Doosra head chunein.',
  NOT_A_CORRECTABLE_EXPENSE: 'Yeh is khuli shift ka expense nahi, is liye wapas nahi ho sakta.',
  EXPENSE_ALREADY_CORRECTED: 'Yeh expense pehle hi wapas ho chuka.',
};

/** Mahir 1.10 (6.1 – 6.3): the top bar's own codes in Roman Urdu; every other error as describePosError. */
export function describeTopBarError(error: unknown): string {
  if (error instanceof ApiError) {
    const text = TOP_BAR_CODES[error.code];
    if (text) return `${text} ${codeSuffix(error)}`;
  }
  return describePosError(error);
}

/** Mahir 1.10 (F-2, H-2): the handover's receiver refusals, with the handover's own 403 text; null for any other error. */
export function describeReceiverError(error: unknown): string | null {
  if (error instanceof ApiError && error.code === 'APPROVER_NOT_ACCEPTED') return `${TOP_BAR_TEXT.receiverNotAccepted} ${codeSuffix(error)}`;
  return describeApproverError(error);
}

// ---------------------------------------------------------------------------
// Mahir 1.11 (docs/engineering/mahir-1.11-customer-delivery-contract.md 2 D-15, 5, 6): Blacklist, Customer addresses,
// Rider aur area, the area / address correction and the Counter's blacklist rules. Our own labels (no Mahir text).
// ---------------------------------------------------------------------------
export const CUSTOMER_DELIVERY_TEXT = {
  // Register bar (F-1).
  blacklistButton: 'Blacklist',
  addressesButton: 'Customer addresses',
  riderAreaButton: 'Rider aur area',
  close: 'Band karein',
  tryAgain: 'Dobara koshish',
  loadMore: 'Aur dikhayein',
  // Blacklist (F-2).
  blacklistTitle: 'Blacklist customers',
  blacklistSearch: 'Naam ya phone se dhoondein',
  colCustomer: 'Customer',
  colPhone: 'Phone',
  colReason: 'Wajah',
  colWho: 'Kis ne / kab',
  remove: 'Hatayen (Manager)',
  removeConfirm: (name: string) => `${name} ka blacklist hatayen? Yeh record mein likha jayega.`,
  yesRemove: 'Haan, hatayen',
  back: 'Wapas',
  noBlacklisted: 'Koi blacklist customer nahi.',
  noMatch: 'Is naam ya phone ka koi blacklist customer nahi.',
  newBlacklist: 'Naya blacklist',
  customerField: 'Customer (naam / phone)',
  reason: 'Wajah (zaroori)',
  setBlacklist: 'Blacklist karein',
  pickCustomer: 'Pehle customer chunein.',
  alreadyListed: 'Yeh customer pehle se blacklist mein hai.',
  blacklistNote: 'Blacklist customer: laal nishan; udhaar aur Market Delivery band; delivery sirf pehle payment par.',
  blacklistSaved: 'Customer blacklist ho gaya',
  blacklistRemoved: 'Blacklist hat gaya',
  alreadyBlacklisted: (reason: string | null, who: string | null) =>
    `Yeh customer pehle se blacklist mein hai${reason ? `: ${reason}` : ''}${who ? ` (${who})` : ''}.`,
  // Customer addresses (F-3).
  addressesTitle: 'Customer addresses',
  addressesCustomer: 'Customer: naam ya phone',
  noAddress: 'Is customer ka koi saved address nahi.',
  landmark: (text: string) => `Nishani: ${text}`,
  noArea: 'Area nahi',
  saveAddress: 'Address save karein',
  addressSaved: 'Address save ho gaya',
  addressLimit: 'Is customer ke 20 address ho chuke; purana band karein (Manager) phir naya likhein.',
  // Rider aur area (F-4).
  riderAreaTitle: 'Rider aur area',
  colOrder: 'Order',
  colCustomerArea: 'Customer · area',
  colFood: 'Khana',
  colPlan: 'Rider tay',
  noPlan: 'Rider tay nahi',
  fixDelivery: 'Area / address theek karein',
  handOver: 'Hand over',
  save: 'Save karein',
  riderAreaNote:
    '"Rider tay" se paisa ya order Done nahi hota; hand-over par wohi rider pehle se chuna aata hai. Area / address sirf payment aur hand-over se pehle, wajah ke saath.',
  noWaiting: 'Koi delivery order rider ka intezar nahi kar raha.',
  nothingChanged: 'Koi rider tay nahi badla.',
  planSaved: (count: number) => (count === 1 ? '1 order ka rider tay ho gaya' : `${count} orders ka rider tay ho gaya`),
  planLabel: (name: string) => `Rider tay: ${name}`,
  planNow: (name: string | null) => `Ab rider tay: ${name ?? 'koi nahi'}`,
  // Correction (F-5).
  correctionTitle: 'Area / address theek karein',
  chargeNow: 'Charge abhi',
  area: 'Area',
  savedAddress: 'Saved address',
  typedAddress: 'Address (likhein)',
  typeOwn: 'Khud likhein',
  newCharge: (rs: string) => `Naya charge: ${rs}`,
  lowerGone: 'pehle ki kami khatam',
  sameCharge: 'Charge wohi rahega',
  correctionReason: 'Wajah (zaroori)',
  correctionSave: 'Save',
  correctionSaved: (rs: string) => `Area / address theek ho gaya · charge ${rs}`,
  correctionChanged: 'Is order ka area / address ya charge abhi badla hai; naye values dikhaye gaye hain. Dekh kar dobara save karein.',
  areaChargeChanged: (rs: string) => `Is area ka charge setup mein badal gaya: ab ${rs}. Dekh kar dobara save karein.`,
  addressError: 'Address 1 se 300 haroof ka likhein (ek line).',
  nothingToCorrect: 'Area aur address pehle jaise hain; kuch badlein ya band karein.',
  correctionAreaLine: (from: string, to: string, oldRs: string, newRs: string) => `Area ${from} → ${to} · ${oldRs} → ${newRs}`,
  correctionAddressLine: 'Address theek kiya',
  // Counter (F-7) and quick add / Customers screen (F-8).
  flag: (reason: string | null) => `Blacklist${reason ? `: ${reason}` : ''}`,
  marketBlocked: 'Blacklist: Market Delivery band',
  payFirst: 'Blacklist: pehle payment (Pay & Send)',
  noCredit: 'Blacklist: udhaar band',
  tickLabel: 'Blacklist (laal nishan; udhaar / Market Delivery band; delivery sirf pehle payment)',
  reasonRequired: 'Wajah 3 se 200 haroof ki likhein (ek line).',
  badgeBy: (who: string, when: string) => `${who} · ${when}`,
} as const;

/** Mahir 1.11 (5): the 1.11 codes in Roman Urdu (the suffix is added by describePosError). */
export function describeCustomerDeliveryCode(error: ApiError): string | null {
  const details = error.details ?? {};
  switch (error.code) {
    case 'CUSTOMER_BLACKLISTED':
      if (details.rule === 'NO_MARKET_DELIVERY') return `${CUSTOMER_DELIVERY_TEXT.marketBlocked}.`;
      if (details.rule === 'PAY_FIRST') return `${CUSTOMER_DELIVERY_TEXT.payFirst}.`;
      return 'Yeh customer blacklist mein hai: udhaar band. Cash, card ya online se payment lein.';
    case 'ALREADY_BLACKLISTED': {
      const customer = (details.customer ?? {}) as { blacklist_reason?: unknown; note?: unknown; blacklisted_by_name?: unknown };
      const reason = typeof customer.blacklist_reason === 'string' ? customer.blacklist_reason : typeof customer.note === 'string' ? customer.note : null;
      return CUSTOMER_DELIVERY_TEXT.alreadyBlacklisted(reason, typeof customer.blacklisted_by_name === 'string' ? customer.blacklisted_by_name : null);
    }
    case 'PLANNED_RIDER_CHANGED':
      return 'Kisi aur ne is order ka rider tay badal diya; naya rider dikhaya gaya hai.';
    case 'DELIVERY_CHANGED':
      return CUSTOMER_DELIVERY_TEXT.correctionChanged;
    case 'NOTHING_TO_CORRECT':
      return CUSTOMER_DELIVERY_TEXT.nothingToCorrect;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Mahir 1.11 amendment 1 (docs/engineering/mahir-1.11-customer-delivery-contract.md 13, PKQ-150): a Cashier's blacklist
// waits for a Manager / Owner (the approvals queue, or his user name and password at the counter). Our own labels.
// ---------------------------------------------------------------------------
export const BLACKLIST_APPROVAL_TEXT = {
  // BlacklistDialog / Customers screen (13.5).
  sendRequest: 'Manzoori ke liye bhejein',
  passwordNow: 'Manager password abhi',
  asked: (requestNumber: number) => `Manzoori ka intezar · #${requestNumber}`,
  pendingTitle: 'Manzoori ka intezar',
  pendingTag: 'Manzoori ka intezar',
  noPending: 'Koi blacklist request manzoori ke intezar mein nahi.',
  pendingLoadFailed: 'Manzoori ki list nahi parh sake.',
  approve: 'Approve',
  reject: 'Reject',
  withdraw: 'Wapas lein',
  approved: 'Blacklist manzoor ho gaya',
  rejected: 'Request rad kar di',
  withdrawn: 'Request wapas le li',
  cashierNote: 'Cashier ka blacklist Manager / Owner ki manzoori ke baad lagta hai; tab tak customer par koi pabandi nahi.',
  askedBy: 'Kis ne manga',
  // Quick add (13.5, E-5).
  tickLabel: 'Blacklist (Manager / Owner ki manzoori ke baad)',
  quickAddSent: (requestNumber: number) => `Blacklist manzoori ke liye bheja (#${requestNumber})`,
  // The counter password (1.8 ApproverDialog fields, E-3 b).
  approverTitle: 'Blacklist ki manzoori',
  approverNote: 'Password sirf is blacklist ke liye check hota hai, save nahi hota. Ghalat password baar baar dene par kuch der ke liye band.',
  approverNotAccepted: 'User name ya password ghalat hai, ya is user ko blacklist manzoor karne ki ijazat nahi.',
  // The approver's decision (approvals list, notification, approval phone).
  customer: 'Customer',
  phone: 'Phone',
  reason: 'Wajah',
  effect: 'Approve karne par customer blacklist ho jayega: laal nishan; udhaar aur Market Delivery band; delivery sirf pehle payment.',
  stale: 'Customer ki halat badal gayi (pehle se blacklist ya band) — approve nahi ho sakta. "Mark stale" se band karein.',
  staleClosed: 'Customer badal gaya; yeh request band ho gayi. Zaroorat ho to cashier dobara bheje.',
  notStale: 'Customer waisa hi hai jaisa request ke waqt tha. Approve ya Reject karein.',
  passwordAgain: 'Manager / Owner apna password dobara likhe.',
  pendingExists: (requestNumber: number | null) =>
    `Is customer ki blacklist request pehle se manzoori ke intezar mein hai${requestNumber !== null ? ` (#${requestNumber})` : ''}. Manager / Owner faisla kare, ya mangne wala wapas le.`,
} as const;

/** Amendment 1 (13.4): the blacklist's own texts of the reused approval codes; every other error as describePosError. */
export function describeBlacklistError(error: unknown): string {
  if (error instanceof ApiError) {
    const request = isRecord(error.details?.approval_request) ? error.details.approval_request : null;
    if (error.code === 'APPROVAL_PENDING') {
      return `${BLACKLIST_APPROVAL_TEXT.pendingExists(typeof request?.request_number === 'number' ? request.request_number : null)} ${codeSuffix(error)}`;
    }
    if (error.code === 'APPROVAL_STALE') return `${BLACKLIST_APPROVAL_TEXT.staleClosed} ${codeSuffix(error)}`;
    if (error.code === 'APPROVAL_NOT_STALE') return `${BLACKLIST_APPROVAL_TEXT.notStale} ${codeSuffix(error)}`;
    if (error.code === 'APPROVER_PASSWORD_REQUIRED') return `${BLACKLIST_APPROVAL_TEXT.passwordAgain} ${codeSuffix(error)}`;
  }
  return describePosError(error);
}

/** Amendment 1 (E-3 b): the counter password's refusals with the blacklist's own 403 text; null for any other error. */
export function describeBlacklistApproverError(error: unknown): string | null {
  if (error instanceof ApiError && error.code === 'APPROVER_NOT_ACCEPTED') return `${BLACKLIST_APPROVAL_TEXT.approverNotAccepted} ${codeSuffix(error)}`;
  if (error instanceof ApiError && error.code === 'APPROVER_PASSWORD_REQUIRED') return `${BLACKLIST_APPROVAL_TEXT.passwordAgain} ${codeSuffix(error)}`;
  return describeApproverError(error);
}

// ---------------------------------------------------------------------------
// Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 7): halls, many tables at once and bookings.
// ---------------------------------------------------------------------------
const BOOKING_CODE_TEXT: Record<string, string> = {
  POS_HALL_NOT_FOUND: 'Yeh hall nahi mila; list dobara kholein.',
  BOOKING_NOT_FOUND: 'Yeh booking nahi mili; list dobara kholein.',
  HALL_INVALID: 'Yeh hall band hai ya nahi mila; doosra hall chunein.',
  DUPLICATE_HALL_NAME: 'Is naam ka hall pehle se hai.',
  HALL_HAS_TABLES: 'Is hall mein chalu tables hain; pehle unhein doosre hall mein karein ya band karein.',
  TABLE_HAS_BOOKINGS: 'Is table par booking hai; pehle booking ki table badlein, phir table band karein.',
  BOOKING_TIME_INVALID: 'Aane ka waqt abhi se aage ka hona chahiye, aur zyada se zyada 365 din baad.',
  BOOKING_NOTE_REQUIRED: 'Wajah likhein.',
  BOOKING_TABLES_REQUIRED: 'Pehle table chunein.',
  BOOKING_TABLE_INVALID: 'Chuni hui table band hai ya nahi mili; doosri table chunein.',
  BOOKING_CHANGED: 'Yeh booking abhi kisi aur ne badli hai. Nayi halat dekh kar dobara karein.',
  BOOKING_STATUS_INVALID: 'Booking ki is halat mein yeh nahi ho sakta.',
  BOOKING_TABLE_BUSY: 'Is table par abhi order chal raha hai.',
  BOOKING_TOO_EARLY: 'Abhi bohat jaldi hai: mehman booking se 2 ghantay pehle tak bithaye ja sakte hain, aur "Nahi aaye" booking ke waqt se lagta hai.',
  BOOKING_OVER: 'Is booking ka waqt khatam ho chuka hai; nayi booking likhein.',
};

const namesIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(entry => (isRecord(entry) ? entry.name : entry)).filter((name): name is string => typeof name === 'string') : [];

export function describeBookingCode(error: ApiError): string | null {
  if (error.code === 'BOOKING_TABLE_TAKEN') {
    const names = [...new Set(namesIn(error.details?.tables))];
    return `${names.length > 0 ? names.join(', ') : 'Yeh table'} us waqt kisi aur booking ke paas hai; doosri table chunein.`;
  }
  // Many tables at once (H-3): nothing was saved; the names that exist are listed.
  if (error.code === 'DUPLICATE_TABLE_NAME') {
    const names = namesIn(error.details?.names);
    return names.length > 0 ? `Koi table nahi bani. Yeh naam pehle se hain: ${names.join(', ')}.` : null;
  }
  return BOOKING_CODE_TEXT[error.code] ?? null;
}
