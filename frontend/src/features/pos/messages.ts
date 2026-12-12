import { ApiError } from '../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatMoney } from './money';

/**
 * Plain-English messages for the POS-1 error codes (docs/engineering/pos-1-contract.md
 * 5.8), in the pattern of features/stock/counts/messages.ts: the reason, what
 * to do, and "(status · CODE)" for support.
 */
export function codeSuffix(error: ApiError): string {
  return `(${error.status} · ${error.code})`;
}

const NOT_FOUND: Record<string, string> = {
  POS_DEPARTMENT_NOT_FOUND: 'This department no longer exists for your branch.',
  POS_COUNTER_NOT_FOUND: 'This POS counter no longer exists for your branch.',
  POS_TABLE_NOT_FOUND: 'This table no longer exists for your branch.',
  MENU_CATEGORY_NOT_FOUND: 'This menu category no longer exists for your branch.',
  MENU_ITEM_NOT_FOUND: 'This menu item or deal no longer exists for your branch.',
  MENU_SIZE_NOT_FOUND: 'This size no longer exists on the item.',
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
  CREDIT_REQUEST_NOT_FOUND: 'This credit request does not exist, or it is not yours to see.',
  // POS-4 (pos-4-contract 6.12).
  DELIVERY_AREA_NOT_FOUND: 'This delivery area no longer exists for your branch.',
  POS_RIDER_NOT_FOUND: 'This rider no longer exists for your branch.',
  RIDER_HANDOVER_NOT_FOUND: 'This hand-over no longer exists for your branch.',
  RIDER_SLIP_NOT_FOUND: 'This rider slip no longer exists for your branch.',
  RIDER_RECEIPT_NOT_FOUND: 'This rider receipt no longer exists for your branch.',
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
  DUPLICATE_RIDER_NAME: 'A rider with this name already exists',
};

const INACTIVE: Record<string, string> = {
  DEPARTMENT_INACTIVE: 'The chosen department is switched off. Choose an active department, or switch it on first.',
  MENU_CATEGORY_INACTIVE: 'The chosen category is switched off. Choose an active category, or switch it on first.',
  ADDON_GROUP_INACTIVE: 'An add-on group you chose is switched off. Choose active groups only, or switch it on first.',
  MENU_SIZE_INACTIVE: 'A deal option you chose is a switched-off size (or its item is switched off). Choose an active one.',
  COUNTER_INACTIVE: 'This POS counter was switched off. Choose another counter for this device.',
  TABLE_INACTIVE: 'This table was switched off. Choose another table.',
  DELIVERY_AREA_INACTIVE: 'This delivery area was switched off. Choose another area.',
  RIDER_INACTIVE: 'This rider is switched off. Choose another rider (he can still pay what he owes).',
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
export function describePosError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  const suffix = codeSuffix(error);
  if (error.code === 'NETWORK_ERROR') return error.message;
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  if (error.status === 403 && (error.code === 'OWN_SHIFT_REVIEW' || error.code === 'OWN_CREDIT_REQUEST' || error.code === 'STATION_NOT_ALLOWED')) {
    return `${describePos3(error) ?? error.message} ${suffix}`;
  }
  if (error.status === 403) return NO_PERMISSION_MESSAGE;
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
    case 'ORDER_DONE':
      return `This order is already Done and cannot change. ${suffix}`;
    case 'ORDER_NOT_READY':
      return `Some items of this order are not marked Ready yet. ${suffix}`;
    case 'BATCH_LIMIT':
      return `This order already has the most added batches (99). Take a new order instead. ${suffix}`;
    case 'IDEMPOTENCY_CONFLICT':
      return `This send was already used for a different cart. Press Send again. ${suffix}`;
    case 'IDEMPOTENCY_KEY_REQUIRED':
    case 'INVALID_IDEMPOTENCY_KEY':
      return `The order could not be sent safely. Reload the page and try again. ${suffix}`;
    default: {
      const pos3 = describePos3(error) ?? describePos4(error);
      return pos3 ? `${pos3} ${suffix}` : error.message;
    }
  }
}

/** POS-3 codes (pos-3-contract 6.12): plain English, what happened and what to do. */
function describePos3(error: ApiError): string | null {
  const details = error.details ?? {};
  switch (error.code) {
    case 'NO_OPEN_SHIFT':
      return 'You have no open shift. Open your shift (float in the drawer) to take payments; Send without payment still works.';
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
      return 'This order was already handed to a rider.';
    case 'CHANGE_EXCEEDS_DRAWER':
      return `There is not that much cash in your drawer${money(details.expected_cash)}. Give less change.`;
    case 'ORDER_WITH_RIDER':
      return `This order is out with ${typeof details.rider_name === 'string' ? details.rider_name : 'a rider'}. Receive the money from the rider (Riders → Payment received).`;
    case 'HANDOVER_NOT_OUT':
      return 'This order was already received from the rider, at this or another POS.';
    case 'HANDOVER_OTHER_RIDER':
      return 'This order is out with another rider.';
    case 'CHANGE_NOT_OUT':
      return "This rider's change was already counted back.";
    case 'RIDER_TOTAL_CHANGED':
      return "What the rider owes changed meanwhile (another POS received some of it). The list is shown again — check it and receive again.";
    case 'DAY_HAS_RIDERS_OUT':
      return 'Riders are still out. A Manager or the Owner can close the day; what they owe carries to the next day.';
    case 'TAX_LOCKED_RIDERS_OUT':
      return 'The tax setting cannot change while unpaid bills are out with riders. Receive the riders\' money first.';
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
