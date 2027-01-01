import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useHeaderSlot } from '../../../app/shell/Header';
import { isNewer } from '../../../lib/live';
import { setNavBadge } from '../../../lib/nav-badges';
import { formatTime, karachiToday } from '../../../lib/format';
import { Badge, Button, ErrorState, LoadingState, Modal, NoAccessState, useToast, useToastPlacement } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { useExtraLiveTopics } from '../../notifications/NotificationsProvider';
import { newIdempotencyKey } from '../../stock/receiving/idempotency';
import { addOrderLines, createOrder, discardDraft, getCustomer, getOrder, getPosStart, holdDraft, lookupCustomers, printUnpaidBill, resumeDraft, setOrderCustomer } from '../api';
import { readSellingMenu, useSellingMenu } from '../menu-cache';
import { BANK_TEXT, COVERS_RANGE_MESSAGE, describeApproverError, describePosError, HOLD_TEXT, PLACE_TEXT, WAITER_TEXT } from '../messages';
import type {
  AddLinesBody,
  CounterCustomer,
  CreateOrderBody,
  CustomerAddress,
  CreditRequest,
  DeliveryArea,
  HandoverResult,
  HistoryOrder,
  Money,
  OrderType,
  PosDraft,
  PosOrder,
  PosOrderRow,
  PosStart,
  ReceiveResult,
  SellingItem,
  SellingMenu,
  ShiftDetail,
  ShiftSummary,
} from '../types';
import { computeBill, formatRs, paisaOf } from '../money';
import { isOutsideTiming, karachiClock, timingText } from '../timing';
import { isDeliveryLike, ORDER_TYPE_LABELS, paysFirst } from '../order-types';
import { ApproverDialog } from '../approvals/ApproverDialog';
import { DiscountDialog, type CartDiscount } from '../approvals/DiscountDialog';
import { cartDiscountSummary, type ApproverCredentials, type ApproverSummary } from '../approvals/use-approver-entry';
import { discountAmount } from '../approvals/discount-math';
import { SparesDialog } from '../approvals/SparesDialog';
import { DeliveryChargeDialog } from '../riders/DeliveryChargeDialog';
import { HandoverDialog } from '../riders/HandoverDialog';
import { ReceiveDialog } from '../riders/ReceiveDialog';
import { RidersPanel } from '../riders/RidersPanel';
import { useRiderCollect } from '../riders/use-rider-collect';
import { useMinuteTick, useRiders } from '../riders/use-riders';
import { PayDialog, type CreditOnly, type PayResume, type PayTarget } from '../pay/PayDialog';
import { PrintPortal } from '../pay/receipt/print';
import { BillReceipt } from '../pay/receipt/Receipts';
import { OpenShiftDialog } from '../pay/shift-parts';
import { RegisterBar } from '../pay/RegisterBar';
import { AvailabilityPanel } from './AvailabilityPanel';
import {
  CART_LINES_MAX,
  cartTotal,
  describeEntry,
  indexMenu,
  newEntryKey,
  priceGroupFor,
  priceMenu,
  repricedLines,
  sameItem,
  snapshotPrices,
  toCartLine,
  validateCustomer,
  coversValue,
  withQuantity,
  type CartEntry,
  type CustomerErrors,
  type CustomerFields,
  type MenuIndex,
  ENTRY_PROBLEM_TEXT,
  type EntryProblem,
} from './cart';
import { addressCartFields } from './AddressPopup';
import { CartPanel, creditUsable, dineInCartLabel, type CartMode, type MarketCredit } from './CartPanel';
import { keepDraftApplied, takeDraftApplied, withoutApplied, type AppliedRemarks } from './applied-remarks';
import type { OrderCustomer } from './CustomerCare';
import { repeatNotice as repeatNoticeText, repeatOrder, type RepeatResult } from './repeat-order';
import { draftCartFields, draftLines, toHoldBody } from './drafts';
import { DineInHandoffReader, type DineInHandoff } from './dine-in-handoff';
import { HoldOrdersDialog, type CartFirst } from './HoldOrdersDialog';
import { useDrafts } from './use-drafts';
import { CloseDayDialog, useStartDay } from './DayDialogs';
import { DealSheet, type DealChoice } from './DealSheet';
import { useHandOver } from './HandOver';
import { ItemSheet, type ItemChoice } from './ItemSheet';
import { NO_REMARKS, RemarksDialog, type CartRemarks } from './RemarksDialog';
import { OrderBoard, type BoardTab } from './OrderBoard';
import { OrderDetail } from './OrderDetail';
import { DoneOrders } from '../lists/DoneOrders';
import { DineInList } from '../lists/DineInList';
import { DeliveryOrders } from '../lists/DeliveryOrders';
import { Dispatcher } from '../lists/Dispatcher';
import { DueOrders } from '../lists/DueOrders';
import { SellPanel } from './SellPanel';
import { clearPendingSend, loadCounterId, loadPendingSend, saveCounterId, savePendingSend, withoutApproverPassword, type PendingPay, type PendingSend } from './send-store';
import { orderHandle, orderLabel, shortDate, TouchButton } from './shared';
import { usePosBoard } from './use-board';
import { blacklistRule, retryable, SEND_TIMEOUT_MS, withTimeout } from './send-utils';

export { SEND_TIMEOUT_MS } from './send-utils';

/** Refusals that name the cart lines they concern (`details.lines[].line_index`): how each line is marked. */
const LINE_REFUSALS: Record<string, { problem: EntryProblem; title: string } | undefined> = {
  ITEM_NOT_AVAILABLE: { problem: 'NOT_AVAILABLE', title: 'Some items are not available today' },
  DEAL_CHOICE_INVALID: { problem: 'DEAL_CHANGED', title: 'A deal changed' },
  // Mahir 3.3 (D-3).
  ADDON_RULE_BROKEN: { problem: 'ADDON_RULE', title: 'Add-on ka qaida poora nahi' },
  // Mahir 3.4 (D-6).
  ITEM_OUTSIDE_TIME: { problem: 'OUTSIDE_TIME', title: 'Time se bahar' },
};

const EMPTY_CUSTOMER: CustomerFields = { tableId: '', name: '', phone: '', address: '', reference: '' };

/** Mahir 3.6b (S-3): the cart's notice after a new order type re-priced its lines. */
export function typeNoticeText(lines: number, groupName: string | null): string {
  return `Qeemat badli: ${lines} ${lines === 1 ? 'line' : 'lines'} ab ${groupName ? `${groupName} price` : 'normal qeemat'} par`;
}

/**
 * The Counter — the POS selling screen and the order board
 * (docs/engineering/pos-2-contract.md 11.2, 11.3; `pos.order.view`, selling
 * needs `pos.order.create`). Opens with `GET /api/pos/start` and the cached
 * selling menu (usually a 304); the cart is built in the browser without a
 * request; Send makes one `POST` with an `Idempotency-Key` (11.7). The board
 * follows POS_ORDER live rows, which this page adds to the app stream only
 * while it is open (9.5).
 *
 * POS-3 (docs/engineering/pos-3-contract.md 13.2 – 13.5): the shift chip and
 * Open shift; Pay & Send next to Send (takeaway: Pay & Send first); the pay
 * dialog for the cart and for unpaid orders; the Unpaid tab and payment
 * badges; receipts and token slips printed from the answers; credit requests
 * waiting for approval followed on the live rows.
 */
export function PosPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.order.view')) {
    return <NoAccessState title="You don't have access to the Counter" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PosScreen />;
}

type SendPending = Extract<PendingSend, { kind: 'CREATE' | 'ADD_LINES' }>;
type CreatePending = Extract<PendingSend, { kind: 'CREATE' }>;

type StartState = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'live'; start: PosStart; offsetMs: number };

function PosScreen() {
  const user = useCurrentUser();
  const toast = useToast();
  // "Sent" toasts at the top, one at a time: never over Send to kitchen (review fix MINOR-2).
  useToastPlacement('top');
  const canSell = can(user, 'pos.order.create');
  const canHandOver = can(user, 'pos.order.done');
  const canManageDay = can(user, 'pos.day.manage');
  const canAvailability = can(user, 'menu.availability');
  const canTakePayment = can(user, 'pos.payment.take');
  const canCredit = can(user, 'pos.payment.credit');
  const canShift = can(user, 'pos.shift.own');
  const canReprint = can(user, 'pos.bill.reprint');
  // POS-4 (pos-4-contract 4.1, 14).
  const canViewRiders = can(user, 'pos.rider.view');
  const canHandoverRider = can(user, 'pos.delivery.handover');
  const canReceiveRider = can(user, 'pos.rider.receive');
  const canEditCharge = can(user, 'pos.delivery.charge.edit');
  // Mahir 1.11 (F-7, D-10): the cart's "Rider tay" (the riders come from the start data, pos.rider.view).
  const canPlanRider = canHandoverRider && canViewRiders;
  // Mahir 1.2 (contract 5; Q-1 assumed): search with `customer.view`; add a customer or an address with `pos.order.create` + `customer.view`.
  const canViewCustomers = can(user, 'customer.view');
  const canAddCustomer = canSell && canViewCustomers;

  // --- Start data (6.3) -------------------------------------------------------
  const [startState, setStartState] = useState<StartState>({ status: 'loading' });
  const [startToken, setStartToken] = useState(0);
  const reloadStart = useCallback(() => setStartToken(value => value + 1), []);
  const [pay, setPay] = useState<{
    target: PayTarget;
    resume?: PayResume;
    retry?: PendingPay;
    sentKeys: string[];
    creditOnly?: CreditOnly | null;
    /** Mahir 1.7 (F-4): Cash & Send; Mahir 1.9 (F-3): 'BANK' = Pay in Bank. */
    quick?: 'CONFIRM' | 'BANK';
    /** Mahir 1.8 (F-5): a Cashier's cart discount: Pay opens the approver popup first. */
    counterApproval?: ApproverSummary;
  } | null>(null);
  /** Credit requests waiting for an approval, asked from this screen: followed on the live rows (9.2 step 6). */
  const [watching, setWatching] = useState<
    ReadonlyMap<string, { request: CreditRequest; version: string | null; label: string; creditOnly: CreditOnly | null }>
  >(new Map());
  const [printJob, setPrintJob] = useState<{ id: number; node: ReactNode } | null>(null);
  const print = useCallback((node: ReactNode) => setPrintJob(current => ({ id: (current?.id ?? 0) + 1, node })), []);
  const donePrinting = useCallback(() => setPrintJob(null), []);
  const payRef = useRef(pay);
  const watchingRef = useRef(watching);
  useLayoutEffect(() => {
    payRef.current = pay;
    watchingRef.current = watching;
  });
  const board = usePosBoard({ onDataReset: reloadStart, onRow: row => void openDecided(row.id, id => (id === row.id ? row : undefined)) });
  const { applyStart } = board;
  // --- Riders (POS-4 11.2, 14.4): the start data's rows, then POS_RIDER live rows. -----------------
  const riders = useRiders(startState.status === 'live' ? startState.offsetMs : 0, { badge: canViewRiders });
  const resetRiders = riders.reset;
  const collectOf = useRiderCollect(canViewRiders, riders.rows);
  useEffect(() => {
    let ignore = false;
    getPosStart().then(
      start => {
        if (ignore) return;
        applyStart(start);
        if (canViewRiders) resetRiders(start.riders ?? []);
        setStartState({ status: 'live', start, offsetMs: Date.parse(start.server_time) - Date.now() || 0 });
      },
      (error: unknown) => {
        if (ignore) return;
        // A re-read that fails keeps the rows on screen (11.6: live reloads keep rows).
        setStartState(current => (current.status === 'live' ? current : { status: 'error', error }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [startToken, applyStart, resetRiders, canViewRiders]);
  const start = startState.status === 'live' ? startState.start : null;
  const day = start?.day ?? null;
  // POS-5 (6.3, 14.1): the Approvals badge — requests the caller may decide.
  const pendingApprovals = start?.pending_approvals ?? null;
  useEffect(() => {
    if (pendingApprovals !== null) setNavBadge('/pos/approvals', pendingApprovals);
  }, [pendingApprovals]);
  const tables = useMemo<PosStart['tables']>(() => start?.tables ?? [], [start?.tables]);
  const areas = useMemo<DeliveryArea[]>(() => start?.delivery_areas ?? [], [start?.delivery_areas]);

  const minuteNow = useMinuteTick();
  useExtraLiveTopics(canViewRiders ? ['POS_RIDER'] : [], hello => {
    if (hello.fresh) reloadStart();
  });

  // Mahir 1.6 (F-8, 5.5): the counter's held-order count, for a seller; a fresh connection reads start (and the list) again.
  useExtraLiveTopics(canSell ? ['POS_DRAFT'] : [], hello => {
    if (hello.fresh) reloadStart();
  });

  // POS_ORDER on the app stream only while the Counter is open (9.5). A fresh connection caught nothing up: read again.
  useExtraLiveTopics(['POS_ORDER'], hello => {
    if (hello.fresh) reloadStart();
  });

  // --- Menu (POS-1 cache) -------------------------------------------------------
  const { state: menuState, retry: retryMenu } = useSellingMenu();
  const menu = menuState.status === 'live' ? menuState.menu : null;
  // Mahir 3.4 (D-5): the server's Asia/Karachi clock (start offset), moved on by the shared one-minute tick (ADR-0021).
  const clockOffsetMs = startState.status === 'live' ? startState.offsetMs : null;
  const clock = useMemo(() => (clockOffsetMs === null ? null : karachiClock(minuteNow + clockOffsetMs)), [clockOffsetMs, minuteNow]);

  // --- Counter of this device (O-15) ------------------------------------------
  const [counterId, setCounterIdState] = useState<string | null>(loadCounterId);
  const myShift: ShiftSummary | null = start?.my_shift ?? null;
  // 8.2: with an open shift every order is sent at the shift's counter; the device's counter is only the default.
  const counter = myShift ? { id: myShift.counter_id, name: myShift.counter_name } : (start?.counters.find(entry => entry.id === counterId) ?? null);
  const chooseCounter = (id: string) => {
    saveCounterId(id);
    setCounterIdState(id);
  };
  const [counterDialog, setCounterDialog] = useState(false);
  const mustChooseCounter = canSell && start !== null && counter === null;
  const payBlocked = !myShift ? 'Open your shift to take payments.' : null;
  // Mahir 1.7 (F-5): Cash & Send needs an active Cash method.
  const cashOff = (start?.payment_methods ?? []).some(method => method.active && method.kind === 'CASH') ? null : PLACE_TEXT.cashOff;
  // Mahir 1.9 (F-3, D-4): Pay in Bank needs at least one active bank.
  const bankOff = (start?.payment_methods ?? []).some(method => method.active && method.kind === 'BANK') ? null : BANK_TEXT.bankOff;
  // Mahir 1.6 (F-5, D-3): this counter's held orders, read again on every start reload and on its live row.
  const drafts = useDrafts(counter?.id ?? null, canSell, startToken);
  const canSeeAllDrafts = can(user, 'pos.shift.manage');
  const [holdOpen, setHoldOpen] = useState(false);
  const [holding, setHolding] = useState(false);
  const [draftBusy, setDraftBusy] = useState<string | null>(null);
  /** The key of the current hold (7.1): kept until an answer, so a retry after a lost answer gives one held order. */
  const holdKeyRef = useRef<{ key: string; body: string } | null>(null);
  /** Bumped whenever the cart's customer changes: a saved customer read for a resumed order applies only to its own cart. */
  const restoreSeq = useRef(0);

  // --- Cart ---------------------------------------------------------------------
  const [entries, setEntries] = useState<CartEntry[]>([]);
  const [mode, setMode] = useState<CartMode>({ kind: 'NEW' });
  const [orderType, setOrderType] = useState<OrderType>('TAKEAWAY');
  /**
   * Mahir 3.6b (S-2, S-3): the order type that prices the cart — the new order's type, or the order's own type when
   * adding items — and the menu at those prices (one rule: cart.ts `priceMenu` / `sizePrice`).
   */
  const sellType: OrderType = mode.kind === 'ADD' ? mode.order.order_type : orderType;
  const pricedMenu = useMemo<SellingMenu | null>(() => (menu ? priceMenu(menu, sellType) : null), [menu, sellType]);
  const index = useMemo<MenuIndex | null>(() => (pricedMenu ? indexMenu(pricedMenu) : null), [pricedMenu]);
  /** S-3: "the lines were re-priced for the new order type", until dismissed. */
  const [typeNotice, setTypeNotice] = useState<string | null>(null);
  const [customer, setCustomer] = useState<CustomerFields>(EMPTY_CUSTOMER);
  const [customerErrors, setCustomerErrors] = useState<CustomerErrors>({});
  /** Mahir 1.2: the saved customer picked for the new order (its id is sent; name and phone come from the record). */
  const [counterCustomer, setCounterCustomer] = useState<CounterCustomer | null>(null);
  /** Mahir 1.11 (F-7, D-10): the planned rider ("Rider tay") of a new delivery-like cart ('' = none). */
  const [plannedRiderId, setPlannedRiderId] = useState('');
  /** Mahir 1.3 (7.2): the picked Market Delivery customer's credit, read with `GET /api/pos/customers/:id`. */
  const [marketCredit, setMarketCredit] = useState<{ customerId: string; credit: MarketCredit } | null>(null);
  /** Mahir 1.2: what "Dobara order" changed or left out, shown on the cart until dismissed. */
  const [repeatNotice, setRepeatNotice] = useState<string | null>(null);
  /** Mahir 9.2 (B-8): the seated booking's name and request, until dismissed or the cart starts again; never in the order. */
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);
  /** Mahir 9.2 (H-5): the cart's waiter is the cashier's own choice (or a held order's): a table does not change him. */
  const waiterByCashier = useRef(false);
  const [serverBlocked, setServerBlocked] = useState<ReadonlyMap<string, string>>(new Map());
  const [sheet, setSheet] = useState<{ item: SellingItem; editKey: string | null; outside?: true } | null>(null);
  /** Mahir 3.4 (D-6): the item or deal tapped outside its time, waiting for "Time se bahar bechein?". */
  const [outsideAsk, setOutsideAsk] = useState<SellingItem | null>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; pending: SendPending } | null>(null);
  const owner = { userId: user.id, branchId: user.branch_id };
  const [restored, setRestored] = useState<PendingSend | null>(() => loadPendingSend(owner));
  /** POS-4 (14.2a, PKQ-41): the cashier lowered or removed the delivery charge of the new order (sent with it). */
  const [chargeChange, setChargeChange] = useState<{ charge: Money; reason: string } | null>(null);
  const [chargeDialog, setChargeDialog] = useState(false);
  /** POS-5 (5.2): the order discount given in the cart by a holder of `pos.discount.approve`, sent with the order. */
  const [cartDiscount, setCartDiscount] = useState<CartDiscount | null>(null);
  const [cartDiscountDialog, setCartDiscountDialog] = useState(false);
  /**
   * Mahir 1.8 (D-3, F-4): the new order waiting for the approver's password (Send / Send & Print with a Cashier's
   * cart discount, or a retry answered 409 APPROVER_PASSWORD_REQUIRED). The kept send never holds the password.
   */
  const [approval, setApproval] = useState<{ pending: CreatePending; sentKeys: string[]; summary: ApproverSummary } | null>(null);
  /** Mahir 1.4 (D-6, F-7): adding to a dine-in order: its waiter and covers, prefilled from the order; only changes are sent. */
  const [addFields, setAddFields] = useState<{ waiterId: string; covers: string }>({ waiterId: '', covers: '' });
  const [addErrors, setAddErrors] = useState<Pick<CustomerErrors, 'waiterId' | 'covers'>>({});
  /**
   * CRM-6 (R-2): adding to a dine-in order: its customer as changed here (null = untouched: the order's own stands).
   * `asked`: Save or Send met a typed number without a picked customer.
   */
  const [addCustomer, setAddCustomer] = useState<{ picked: CounterCustomer | null; text: string; asked: boolean } | null>(null);
  /** Mahir 1.5 (F-7): the new order's kitchen and bill remarks (sent with it, never changed after); the Remarks window. */
  const [remarks, setRemarks] = useState<CartRemarks>(NO_REMARKS);
  /** CRM-6 (R-12): the texts "Lagayein" put into the kitchen remark, and whose they are. */
  const [applied, setApplied] = useState<AppliedRemarks | null>(null);
  const [remarksOpen, setRemarksOpen] = useState(false);
  /** The key of the current cart (11.7): made at the first Send, kept while the cart and its body are unchanged. */
  const keyRef = useRef<{ key: string; body: string } | null>(null);

  /** Any change of what would be sent: a new key at the next Send, and a failed send is not retried. */
  const touched = useCallback(() => {
    keyRef.current = null;
    setFailure(current => {
      if (current) clearPendingSend();
      return null;
    });
  }, []);

  const changeEntries = useCallback(
    (update: (current: CartEntry[]) => CartEntry[]) => {
      setEntries(update);
      touched();
    },
    [touched],
  );

  const views = useMemo(() => (index ? entries.map(entry => describeEntry(entry, index, clock)) : []), [entries, index, clock]);
  const total = useMemo(() => (index ? cartTotal(entries, index) : '0.00'), [entries, index]);

  /** Mahir 3.4 (D-6): `outside` = sold outside its time (asked first); a changed line keeps its own mark. */
  function addItem(item: SellingItem, choice: ItemChoice, editKey: string | null, outside = false) {
    if (!index) return;
    const base = { kind: 'ITEM' as const, itemId: item.id, sizeId: choice.sizeId, addonIds: choice.addonIds, instruction: choice.instruction };
    const mark = (keep: boolean) => (keep ? { outsideTime: true as const } : {});
    changeEntries(current => {
      if (editKey) {
        return current.map(entry =>
          entry.key === editKey
            ? { ...base, ...mark(outside || entry.outsideTime === true), key: editKey, quantity: choice.quantity, seen: { ...snapshotPrices({ ...base, key: editKey, quantity: choice.quantity }, index), ...entry.seen } }
            : entry,
        );
      }
      const same = current.find(entry => sameItem(entry, base));
      if (same) return current.map(entry => (entry === same ? { ...entry, ...mark(outside || entry.outsideTime === true), quantity: Math.min(99, entry.quantity + choice.quantity) } : entry));
      const key = newEntryKey();
      return [...current, { ...base, ...mark(outside), key, quantity: choice.quantity, seen: snapshotPrices({ ...base, key, quantity: choice.quantity }, index) }];
    });
    setServerBlocked(current => (editKey && current.has(editKey) ? withoutKey(current, editKey) : current));
  }

  function addDeal(deal: SellingItem, choice: DealChoice, editKey: string | null, outside = false) {
    if (!index) return;
    const key = editKey ?? newEntryKey();
    const base = { kind: 'DEAL' as const, key, itemId: deal.id, quantity: choice.quantity, parts: choice.parts };
    const entry = { ...base, seen: snapshotPrices(base, index), ...(outside ? { outsideTime: true as const } : {}) };
    changeEntries(current =>
      editKey
        ? current.map(existing =>
            existing.key === editKey ? { ...entry, ...(existing.outsideTime ? { outsideTime: true as const } : {}), seen: { ...entry.seen, ...existing.seen } } : existing,
          )
        : [...current, entry],
    );
    setServerBlocked(current => (editKey && current.has(editKey) ? withoutKey(current, editKey) : current));
  }

  /**
   * A tile tap: one size and no add-ons → added at once (another tap adds 1); otherwise the sheet. Mahir 3.4 (D-6):
   * outside its time only a holder of `menu.availability` goes on, after "Time se bahar bechein?" (`outside`).
   */
  function pick(item: SellingItem, outside = false) {
    if (!canSell || sending) return;
    if (!outside && isOutsideTiming(item.timing, clock)) {
      // A greyed tile cannot be tapped, but Enter in the search can still pick it: say why nothing is added.
      if (canAvailability) setOutsideAsk(item);
      else if (item.timing) toast.error({ title: `${item.name}: abhi nahi · ${timingText(item.timing)}` });
      return;
    }
    if (item.kind === 'ITEM' && item.sizes.length === 1 && item.addon_group_ids.length === 0) {
      addItem(item, { sizeId: item.sizes[0]!.id, addonIds: [], instruction: '', quantity: 1 }, null, outside);
      return;
    }
    setSheet({ item, editKey: null, ...(outside ? { outside: true as const } : {}) });
  }

  /** Mahir 3.4 (D-6): a cart line marked outside its time, sold anyway by a holder of `menu.availability`. */
  function sellOutside(key: string) {
    if (!canAvailability) return;
    changeEntries(current => current.map(entry => (entry.key === key ? { ...entry, outsideTime: true as const } : entry)));
    setServerBlocked(current => (current.get(key) === ENTRY_PROBLEM_TEXT.OUTSIDE_TIME ? withoutKey(current, key) : current));
  }

  function editEntry(key: string) {
    const entry = entries.find(candidate => candidate.key === key);
    const item = entry && index?.items.get(entry.itemId);
    if (!entry || !item) return;
    setSheet({ item, editKey: key });
  }

  function removeEntry(key: string) {
    changeEntries(current => current.filter(entry => entry.key !== key));
    setServerBlocked(current => (current.has(key) ? withoutKey(current, key) : current));
  }

  function setQuantity(key: string, quantity: number) {
    if (!index) return;
    changeEntries(current => current.map(entry => (entry.key === key ? withQuantity(entry, quantity, index) : entry)));
  }

  function changeCustomer(fields: Partial<CustomerFields>) {
    const change = withDefaultWaiter(fields);
    // A new area takes its own charge: a charge changed for the old area does not carry over (14.2).
    if (change.areaId !== undefined && change.areaId !== customer.areaId) setChargeChange(null);
    // CRM-6 (R-12): a name or number typed while nobody is picked (a held order whose customer is gone) is another customer.
    if (fields.customerId === undefined && !counterCustomer && (fields.name !== undefined || fields.phone !== undefined)) dropApplied();
    restoreSeq.current += 1;
    setCustomer(current => ({ ...current, ...change }));
    setCustomerErrors(current => {
      const next = { ...current };
      for (const field of Object.keys(change) as (keyof CustomerFields)[]) delete next[field];
      return next;
    });
    touched();
  }

  /** Mahir 9.2 (H-5): a table fills in the one waiter of its hall; a waiter the cashier chose (or cleared) himself stays. */
  function withDefaultWaiter(change: Partial<CustomerFields>): Partial<CustomerFields> {
    if (change.waiterId !== undefined) waiterByCashier.current = true;
    if (change.tableId === undefined || waiterByCashier.current) return change;
    return { ...change, waiterId: tables.find(table => table.id === change.tableId)?.default_waiter_id ?? '' };
  }

  /** CRM-6 (R-12): another (or no) customer: the earlier one's "Lagayein" texts leave the kitchen remark. */
  function dropApplied() {
    if (!applied) return;
    setRemarks(current => ({ ...current, kitchen: withoutApplied(current.kitchen, applied.texts) }));
    setApplied(null);
  }

  /** Mahir 1.2 (contract 6.1): picking fills name, phone, the first address (+ landmark) and its area; × removes the customer. */
  function pickCustomer(picked: CounterCustomer | null) {
    setCounterCustomer(picked);
    if (applied?.customerId !== picked?.id) dropApplied();
    if (!picked) {
      changeCustomer({ customerId: '', name: '', phone: '', addressId: '', address: '', areaId: '' });
      return;
    }
    changeCustomer({ customerId: picked.id, name: picked.name, phone: picked.phone, ...addressCartFields(picked.addresses[0], areas) });
  }

  /** Contract 6.3: an address added at the Counter joins the customer's list and is selected. */
  function addressAdded(address: CustomerAddress) {
    setCounterCustomer(current => (current ? { ...current, addresses: [...current.addresses.filter(entry => entry.id !== address.id), address] } : current));
    changeCustomer(addressCartFields(address, areas));
  }

  /** "Dobara order" (contract 3, 6.5): a new cart from the old order's lines at today's prices; changed prices marked on the lines. */
  function repeat(order: HistoryOrder) {
    if (!index || mode.kind !== 'NEW' || sending) return;
    const result = repeatOrder(order, index, clock);
    changeEntries(() => result.entries);
    setServerBlocked(new Map());
    setCartDiscount(null);
    // Car Service only while it is switched on (D-8).
    const carOff = order.order_type === 'CAR_SERVICE' && start?.car_service_enabled !== true;
    if (order.order_type !== 'DINE_IN' && !carOff && order.order_type !== orderType) changeOrderType(order.order_type, { quiet: true });
    setRepeatNotice(repeatNoticeText(result, 'order'));
    if (result.entries.length === 0) toast.error({ title: `Order #${order.order_number}: koi item aaj menu par nahi` });
    else toast.success({ title: `Order #${order.order_number} cart mein, aaj ki qeemat par` });
  }

  // --- Hold / Draft orders (Mahir 1.6, contract 7.1, 7.4, 7.5) ------------------------------------------
  /** 7.1: the new order's cart goes on hold (D-6, D-7) and the cart is cleared; true when it was held. */
  async function hold({ swap = false }: { swap?: boolean } = {}): Promise<boolean> {
    if (!index || !counter || mode.kind !== 'NEW' || entries.length === 0 || sending || holding || failure) return false;
    const body = toHoldBody({ counterId: counter.id, orderType, customer, remarks }, entries, index);
    const bodyText = JSON.stringify(body);
    if (!holdKeyRef.current || holdKeyRef.current.body !== bodyText) holdKeyRef.current = { key: newIdempotencyKey(), body: bodyText };
    setHolding(true);
    try {
      const held = await holdDraft(body, holdKeyRef.current.key);
      keepDraftApplied(held.id, applied);
      holdKeyRef.current = null;
      resetCart();
      touched();
      drafts.reload();
      if (!swap) toast.success({ title: HOLD_TEXT.held });
      return true;
    } catch (error) {
      // An answer was given: the next hold is a new request. Without an answer the key is kept for a safe retry.
      if (!retryable(error)) holdKeyRef.current = null;
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'NO_OPEN_DAY' || code === 'COUNTER_INACTIVE' || code === 'POS_COUNTER_NOT_FOUND') reloadStart();
      toast.error({ title: HOLD_TEXT.holdFailed, detail: describePosError(error) });
      return false;
    } finally {
      setHolding(false);
    }
  }

  /** 7.4: the cart becomes the held order (lines at today's prices through "Dobara order"; no discount or charge change, D-7). */
  function restoreDraft(draft: PosDraft): RepeatResult | null {
    if (!index) return null;
    const result = repeatOrder({ lines: draftLines(draft) }, index, clock);
    const fields = draftCartFields(draft.snapshot, start?.car_service_enabled === true);
    resetCart();
    changeEntries(() => result.entries);
    setOrderType(fields.orderType);
    setCustomer(fields.customer);
    setRemarks(fields.remarks);
    setApplied(takeDraftApplied(draft.id));
    waiterByCashier.current = true;
    const notice = repeatNoticeText(result, 'hold');
    setRepeatNotice(notice);
    const wanted = fields.customerId;
    if (wanted) {
      // A saved customer is read again (gone or switched off: the id and saved address are dropped; name and phone stay).
      const seq = (restoreSeq.current += 1);
      const q = (fields.customer.phone || fields.customer.name).trim();
      const read = canViewCustomers && q ? lookupCustomers(q).then(found => found.find(entry => entry.id === wanted && entry.active) ?? null) : Promise.resolve(null);
      const apply = (found: CounterCustomer | null) => {
        if (seq !== restoreSeq.current) return;
        if (found) {
          setCounterCustomer(found);
          setCustomer(current => ({ ...current, customerId: found.id, addressId: found.addresses.some(entry => entry.id === current.addressId) ? (current.addressId ?? '') : '' }));
          return;
        }
        setCustomer(current => ({ ...current, addressId: '' }));
        setRepeatNotice(current => (current ? `${current} ${HOLD_TEXT.customerGone}` : HOLD_TEXT.customerGone));
      };
      read.then(apply, () => apply(null));
    }
    return result;
  }

  /** 7.4 "Wapas laayen": with lines in the cart, the cart is held (or cleared) first, as chosen in the window (D-9). */
  async function resumeHeld(draft: PosDraft, cartFirst: CartFirst) {
    if (mode.kind === 'ADD') {
      toast.error({ title: HOLD_TEXT.addingRefused });
      return;
    }
    if (!index || !counter || sending || holding || draftBusy) return;
    setDraftBusy(draft.id);
    try {
      const swap = entries.length > 0 && cartFirst !== 'CLEAR';
      if (swap && !(await hold({ swap: true }))) return;
      let resumed: PosDraft;
      try {
        resumed = await resumeDraft(draft.id, counter.id);
      } catch (error) {
        refusedDraft(error);
        toast.error({ title: HOLD_TEXT.resumeFailed, detail: describePosError(error) });
        return;
      }
      drafts.drop(draft.id);
      drafts.reload();
      const result = restoreDraft(resumed);
      setHoldOpen(false);
      setView('SELL');
      if (result && result.entries.length === 0) toast.error({ title: HOLD_TEXT.noneOnMenu });
      else toast.success({ title: swap ? HOLD_TEXT.swapped : HOLD_TEXT.resumed });
    } finally {
      setDraftBusy(null);
    }
  }

  /** 7.5 "Hatayen" (asked first in the window): the held order is removed; its record is kept on the server. */
  async function discardHeld(draft: PosDraft): Promise<boolean> {
    if (!counter || draftBusy) return false;
    setDraftBusy(draft.id);
    try {
      await discardDraft(draft.id, counter.id);
      takeDraftApplied(draft.id);
      drafts.drop(draft.id);
      drafts.reload();
      toast.success({ title: HOLD_TEXT.discarded });
      return true;
    } catch (error) {
      refusedDraft(error);
      toast.error({ title: HOLD_TEXT.discardFailed, detail: describePosError(error) });
      return false;
    } finally {
      setDraftBusy(null);
    }
  }

  /** 7.4: a held order that ended meanwhile (or is not found) — the list is read again. */
  function refusedDraft(error: unknown) {
    const code = error instanceof ApiError ? error.code : '';
    if (code === 'DRAFT_NOT_OPEN' || code === 'POS_DRAFT_NOT_FOUND' || code === 'DRAFT_OTHER_COUNTER') drafts.reload();
  }

  /** S-3: a new order type re-prices every line at once; when a line total changes the cart says so (not for "Dobara order": `quiet`). */
  function changeOrderType(type: OrderType, { quiet = false }: { quiet?: boolean } = {}) {
    if (!quiet && menu && index && mode.kind === 'NEW' && type !== orderType) {
      const changed = repricedLines(entries, index, indexMenu(priceMenu(menu, type)));
      setTypeNotice(changed === 0 ? null : typeNoticeText(changed, priceGroupFor(menu, type)?.name ?? null));
    }
    setOrderType(type);
    setCustomerErrors({});
    touched();
  }

  // Mahir 1.3 (7.2): a Market Delivery cart reads its customer's credit once per picked customer.
  const marketCustomerId = orderType === 'MARKET_DELIVERY' && mode.kind === 'NEW' && counterCustomer ? counterCustomer.id : null;
  useEffect(() => {
    if (!marketCustomerId) return undefined;
    let ignore = false;
    getCustomer(marketCustomerId).then(
      customer => {
        if (!ignore) setMarketCredit({ customerId: marketCustomerId, credit: { status: 'live', customer } });
      },
      (error: unknown) => {
        if (!ignore) setMarketCredit({ customerId: marketCustomerId, credit: { status: 'error', message: describePosError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [marketCustomerId]);
  const cartCredit: MarketCredit | null = !marketCustomerId
    ? null
    : marketCredit?.customerId === marketCustomerId
      ? marketCredit.credit
      : { status: 'loading' };

  function resetCart() {
    setEntries([]);
    setCustomer(EMPTY_CUSTOMER);
    setCustomerErrors({});
    setOrderType('TAKEAWAY');
    setServerBlocked(new Map());
    setMode({ kind: 'NEW' });
    setChargeChange(null);
    setCartDiscount(null);
    setCounterCustomer(null);
    setAddCustomer(null);
    setPlannedRiderId('');
    setRepeatNotice(null);
    setTypeNotice(null);
    setHandoffNotice(null);
    waiterByCashier.current = false;
    setRemarks(NO_REMARKS);
    setApplied(null);
    keyRef.current = null;
    restoreSeq.current += 1;
  }

  /** Clear (Mahir slice 1.1 Must 7): a new order's cart starts again; while adding to a sent order only the lines go. */
  function clearCart() {
    if (sending) return;
    if (mode.kind === 'ADD') {
      changeEntries(() => []);
      setServerBlocked(new Map());
      return;
    }
    resetCart();
    touched();
  }

  // Mahir 1.11 (F-7; PENDING PKQ-62): what a blacklisted customer's new order may not do.
  const cartBlacklist = blacklistRule(mode.kind === 'NEW' && orderType !== 'DINE_IN' ? counterCustomer : null, orderType);
  const lineProblem = views.some(view => view.problem !== null || view.total === null) || entries.some(entry => serverBlocked.has(entry.key));
  let sendBlocked: string | null = null;
  if (!index) sendBlocked = 'The menu is loading.';
  else if (!day) sendBlocked = 'Start the business day first.';
  else if (mode.kind === 'NEW' && !counter) sendBlocked = "Choose this device's counter first.";
  else if (lineProblem) sendBlocked = 'Remove the lines marked in red to send.';
  else if (entries.length > CART_LINES_MAX) sendBlocked = `An order has at most ${CART_LINES_MAX} lines. Send these and add the rest to the order.`;
  else sendBlocked = marketCustomerBlocked();

  /**
   * Mahir 1.3 (7.2), PKQ-113 (contract 13, Q-2): a Market Delivery cart is sent (Quick Order or "Send (udhaar)") only
   * for a credit-allowed customer (null = it can be sent; no customer picked = the customer error shows at Send).
   */
  function marketCustomerBlocked(): string | null {
    if (orderType !== 'MARKET_DELIVERY' || mode.kind !== 'NEW' || !counterCustomer) return null;
    // Mahir 1.11 (F-7, D-3; PENDING PKQ-62): no Market Delivery for a blacklisted customer.
    if (cartBlacklist.marketDelivery) return cartBlacklist.marketDelivery;
    if (!cartCredit || cartCredit.status === 'loading') return 'Udhaar check ho raha hai…';
    if (cartCredit.status === 'error') return cartCredit.message;
    return creditUsable(cartCredit.customer) ? null : 'Yeh customer udhaar wala nahi: Market Delivery sirf udhaar wale customer ke liye hai.';
  }

  // --- Send (6.5 / 6.6, 11.7) ------------------------------------------------------
  async function deliver(pending: SendPending, sentKeys: string[], { fromApprover = false }: { fromApprover?: boolean } = {}) {
    setSending(true);
    setFailure(null);
    try {
      const request =
        pending.kind === 'CREATE' ? createOrder(pending.body, pending.key) : addOrderLines(pending.orderId, pending.body, pending.key);
      const order = await withTimeout(request, SEND_TIMEOUT_MS);
      clearPendingSend();
      setRestored(null);
      board.applySaved(order);
      toast.success({ title: pending.kind === 'CREATE' ? `${orderLabel(order)} sent` : `Added to ${orderLabel(order)}` });
      // Mahir 1.7 (F-3, D-3): "Send & Print" prints the unpaid bill only (it carries the token or table: no token slip).
      // PKQ-113 (contract 13, Q-1): "Quick Order" (the plain send) prints nothing at the counter; the token slip stays in Order detail.
      if (pending.kind === 'CREATE' && pending.printAfter === true) void printPlaced(order);
      if (sentKeys.length > 0) resetCart();
    } catch (error) {
      if (retryable(error)) {
        const message =
          error instanceof ApiError && error.code === 'TIMEOUT'
            ? error.message
            : 'The order did not reach the server (or its answer was lost). Retry sends the same order again safely — it is never taken twice.';
        // Mahir 1.8 (S-4): the send kept for Retry has no password; the retry asks for it again (409 below).
        setFailure({ message, pending: withoutApproverPassword(pending) });
        return;
      }
      // Mahir 1.8 (F-1): an approver refusal stays in the popup (same key, the kept send has no password).
      if (fromApprover && describeApproverError(error) !== null) throw error;
      // Mahir 1.8 (F-4): a retry (or a reload's "Send again") without the password: the popup opens with the same key.
      if (pending.kind === 'CREATE' && error instanceof ApiError && error.code === 'APPROVER_PASSWORD_REQUIRED' && pending.body.discount) {
        setRestored(null);
        setApproval({ pending: withoutApproverPassword(pending), sentKeys, summary: cartDiscountSummary(pending.body.discount, null) });
        return;
      }
      clearPendingSend();
      setRestored(null);
      keyRef.current = null;
      handleRefusal(error, sentKeys);
    } finally {
      setSending(false);
    }
  }

  /**
   * Mahir 1.7 (F-3, D-2): the sent order's unpaid bill, through the recorded print route (pos-5 6.15, PKQ-71), printed
   * even when the device does not print automatically. A failure leaves the order sent: a toast, never a second send.
   */
  async function printPlaced(order: PosOrder) {
    try {
      const answer = await printUnpaidBill(order.id);
      print(<BillReceipt receipt={answer.receipt} />);
    } catch (error) {
      toast.error({ title: PLACE_TEXT.printFailed(orderLabel(order), describePosError(error)) });
    }
  }

  function handleRefusal(error: unknown, sentKeys: string[]) {
    const code = error instanceof ApiError ? error.code : '';
    if (code === 'MENU_CHANGED') {
      // Re-read the menu once; the cart recomputes and marks the changed lines (11.2).
      void readSellingMenu().catch(() => undefined);
      toast.error({ title: 'Prices changed', detail: 'The cart shows the new prices. Check them with the customer, then send again.' });
      return;
    }
    // Mahir 3.3 (D-3): ADDON_RULE_BROKEN marks its lines the same way (the menu is read again: the rules may have changed).
    const lineRefusal = LINE_REFUSALS[code];
    if (lineRefusal && error instanceof ApiError) {
      const lines = Array.isArray(error.details?.lines) ? (error.details.lines as { line_index?: unknown }[]) : [];
      const marked = new Map(serverBlocked);
      for (const line of lines) {
        const key = typeof line.line_index === 'number' ? sentKeys[line.line_index] : undefined;
        if (key) marked.set(key, ENTRY_PROBLEM_TEXT[lineRefusal.problem]);
      }
      setServerBlocked(marked);
      void readSellingMenu().catch(() => undefined);
      toast.error({ title: lineRefusal.title, detail: describePosError(error) });
      return;
    }
    // POS-4 (14.2): the area's charge changed or the area was switched off meanwhile: read start again, the cart stays.
    if (code === 'DELIVERY_CHARGE_CHANGED' || code === 'DELIVERY_CHARGE_ABOVE_AREA' || code === 'DELIVERY_AREA_INACTIVE' || code === 'DELIVERY_AREA_NOT_FOUND') {
      reloadStart();
      const area = error instanceof ApiError ? (error.details?.delivery_area as DeliveryArea | undefined) : undefined;
      if (code === 'DELIVERY_CHARGE_CHANGED' || code === 'DELIVERY_CHARGE_ABOVE_AREA') {
        setChargeChange(null);
        toast.error({
          title: 'Delivery charge changed',
          detail: area ? `${area.name} is now ${formatRs(area.delivery_charge)}. Check the new total with the customer, then send again.` : describePosError(error),
        });
      } else {
        setCustomer(current => ({ ...current, areaId: '' }));
        setChargeChange(null);
        setCustomerErrors({ areaId: 'This area was switched off. Choose another area.' });
        toast.error({ title: 'Delivery area switched off', detail: describePosError(error) });
      }
      return;
    }
    // Mahir 1.11 (F-7): the customer was blacklisted meanwhile (another POS): the cart marks him and shows the rule.
    if (code === 'CUSTOMER_BLACKLISTED' && error instanceof ApiError) {
      const reason = typeof error.details?.blacklist_reason === 'string' ? error.details.blacklist_reason : null;
      setCounterCustomer(current => (current ? { ...current, blacklisted: true, blacklist_reason: reason ?? current.blacklist_reason ?? null } : current));
      toast.error({ title: "The order was not sent", detail: describePosError(error) });
      return;
    }
    // Mahir 1.3 (8.4): Car Service was switched off meanwhile: the cart goes to Takeaway and keeps its lines.
    if (code === 'ORDER_TYPE_OFF') {
      reloadStart();
      changeOrderType('TAKEAWAY');
      toast.error({ title: 'Car Service band hai', detail: 'Cart Takeaway par aa gaya; lines wahi hain. Check karein, phir bhejein.' });
      return;
    }
    if (code === 'NO_OPEN_DAY' || code === 'DAY_NOT_OPEN') {
      reloadStart();
      toast.error({ title: 'Day not started', detail: describePosError(error) });
      return;
    }
    if (code === 'COUNTER_INACTIVE' || code === 'POS_COUNTER_NOT_FOUND') {
      setCounterIdState(null);
      reloadStart();
    }
    if (code === 'TABLE_INACTIVE' || code === 'POS_TABLE_NOT_FOUND') {
      setCustomerErrors({ tableId: 'This table is switched off. Choose another table.' });
      reloadStart();
    }
    // Mahir 1.4 (5.2, 5.3): the waiter was switched off (or is gone) meanwhile: the list is read again, the cart stays.
    if (code === 'WAITER_INACTIVE' || code === 'POS_WAITER_NOT_FOUND') {
      const message = WAITER_TEXT[code] ?? describePosError(error);
      if (mode.kind === 'ADD') setAddErrors({ waiterId: message });
      else setCustomerErrors({ waiterId: message });
      reloadStart();
    }
    if (code === 'ORDER_DONE' || code === 'POS_ORDER_NOT_FOUND') setMode({ kind: 'NEW' });
    toast.error({ title: "The order was not sent", detail: describePosError(error) });
  }

  /** The create body of the cart (6.5), or null when the order-type fields are not complete (errors shown). */
  function createBody(): CreateOrderBody | null {
    if (!index) return null;
    const errors = validateCustomer(orderType, customer);
    if (isDeliveryLike(orderType) && customer.areaId && !cartArea) errors.areaId = 'This area was switched off. Choose another area.';
    setCustomerErrors(errors);
    if (Object.keys(errors).length > 0 || !counter) return null;
    const name = customer.name.trim();
    const phone = customer.phone.trim();
    // Mahir 1.2 (A9): a saved customer is sent by id; the server copies the name and phone from the record. CRM-6 (R-1): on Dine-in too, optional.
    const saved = customer.customerId ? customer.customerId : null;
    const reference = (customer.reference ?? '').trim();
    const covers = coversValue(customer.covers ?? '');
    const kitchenRemark = remarks.kitchen.trim();
    const billRemark = remarks.bill.trim();
    return {
      pos_counter_id: counter.id,
      order_type: orderType,
      // Mahir 1.4 (D-1, D-3, D-5): table, waiter and covers are optional and only on Dine-in (no table = the day's token).
      ...(orderType === 'DINE_IN' && customer.tableId ? { pos_table_id: customer.tableId } : {}),
      ...(orderType === 'DINE_IN' && customer.waiterId ? { waiter_id: customer.waiterId } : {}),
      ...(orderType === 'DINE_IN' && covers !== null && covers !== undefined ? { covers } : {}),
      ...(saved ? { customer_id: saved } : {}),
      ...(orderType !== 'DINE_IN' && !saved && name ? { customer_name: name } : {}),
      ...(orderType !== 'DINE_IN' && !saved && phone ? { customer_phone: phone } : {}),
      ...(isDeliveryLike(orderType) ? { delivery_address: customer.address.trim() } : {}),
      // Mahir 1.3 (6.1, D-9): the Reference / Token / Car no.
      ...(reference ? { order_reference: reference } : {}),
      // Mahir 1.5 (5.2, F-7): the order remarks, each only when set.
      ...(kitchenRemark ? { kitchen_remark: kitchenRemark } : {}),
      ...(billRemark ? { bill_remark: billRemark } : {}),
      // POS-4 (6.4): the area, its charge as shown, and the cashier's change of it (PKQ-41).
      ...(isDeliveryLike(orderType) && cartArea
        ? {
            delivery_area_id: cartArea.id,
            expected_delivery_charge: cartArea.delivery_charge,
            ...(chargeChange ? { delivery_charge_change: { delivery_charge: chargeChange.charge, reason: chargeChange.reason } } : {}),
          }
        : {}),
      // Mahir 1.11 (A9, D-10): the planned rider, with pos.delivery.handover, on a delivery-like order only.
      ...(isDeliveryLike(orderType) && canPlanRider && plannedRiderId ? { planned_rider_id: plannedRiderId } : {}),
      // POS-5 (5.2): the order discount, its money as shown (recomputed on the cart total now).
      ...(cartDiscountNow
        ? { discount: { kind: cartDiscountNow.kind, value: cartDiscountNow.value, reason: cartDiscountNow.reason, expected_amount: cartDiscountNow.expected_amount } }
        : {}),
      menu_version: index.menu.menu_version,
      expected_total: total,
      lines: entries.map(entry => toCartLine(entry, index)),
    };
  }

  /**
   * Send = "Quick Order" (PKQ-113, contract 13, Q-1: every order type, Market Delivery included, unpaid, nothing printed);
   * with `print` (Mahir 1.7 F-2) "Send & Print": a new order only, never Market Delivery (D-5, D-6).
   */
  function send({ print: printAfter = false }: { print?: boolean } = {}) {
    if (!index || sending || sendBlocked || failure) return;
    if (printAfter && (mode.kind !== 'NEW' || orderType === 'MARKET_DELIVERY')) return;
    // Mahir 1.11 (F-7, D-4): a blacklisted customer's delivery goes only with Pay & Send (every entry point, keys too).
    if (mode.kind === 'NEW' && cartBlacklist.unpaidSend) {
      toast.error({ title: cartBlacklist.unpaidSend });
      return;
    }
    const lines = entries.map(entry => toCartLine(entry, index));
    const sentKeys = entries.map(entry => entry.key);
    let pending: SendPending;
    if (mode.kind === 'NEW') {
      const body = createBody();
      if (!body) return;
      // The key follows the body only (`printAfter` is not part of it).
      pending = { ...owner, key: '', kind: 'CREATE', orderId: null, label: 'New order', body, ...(printAfter ? { printAfter: true as const } : {}) };
    } else {
      const extras = addedExtras(mode.order);
      const customerId = addedCustomer(mode.order);
      if (!extras || customerId === false) return;
      const body: AddLinesBody = { menu_version: index.menu.menu_version, expected_batch_total: total, lines, ...extras, ...(customerId !== undefined ? { customer_id: customerId } : {}) };
      pending = { ...owner, key: '', kind: 'ADD_LINES', orderId: mode.order.id, label: orderLabel(mode.order), body };
    }
    const bodyText = JSON.stringify(pending.body);
    if (!keyRef.current || keyRef.current.body !== bodyText) keyRef.current = { key: newIdempotencyKey(), body: bodyText };
    pending = { ...pending, key: keyRef.current.key };
    // Mahir 1.8 (D-3, F-4): a Cashier's cart discount: the call is made from the approver popup (the key is kept across tries).
    if (pending.kind === 'CREATE' && pending.body.discount && cartDiscountNow?.approval === 'COUNTER') {
      setApproval({ pending, sentKeys, summary: cartDiscountSummary(pending.body.discount, bill.total) });
      return;
    }
    savePendingSend(pending);
    void deliver(pending, sentKeys);
  }

  /** Mahir 1.8 (F-1, F-4): the approver typed his user name and password: the one call with `discount.approver`. */
  async function sendApproved(credentials: ApproverCredentials) {
    if (!approval?.pending.body.discount) return;
    const pending: CreatePending = { ...approval.pending, body: { ...approval.pending.body, discount: { ...approval.pending.body.discount, approver: credentials } } };
    savePendingSend(pending);
    await deliver(pending, approval.sentKeys, { fromApprover: true });
    setApproval(null);
  }

  /**
   * Mahir 1.4 (5.3, D-6, F-7): the waiter / covers keys of an "Add items" body — only what the cashier changed
   * (absent = unchanged, null = cleared); null when the covers box is not valid (the error shows).
   */
  function addedExtras(order: PosOrder): Pick<AddLinesBody, 'waiter_id' | 'covers'> | null {
    if (order.order_type !== 'DINE_IN') return {};
    const covers = coversValue(addFields.covers);
    if (covers === undefined) {
      setAddErrors({ covers: COVERS_RANGE_MESSAGE });
      return null;
    }
    const waiterId = addFields.waiterId || null;
    return {
      ...(waiterId !== (order.waiter_id ?? null) ? { waiter_id: waiterId } : {}),
      ...(covers !== (order.covers ?? null) ? { covers } : {}),
    };
  }

  /**
   * CRM-6 (R-2): the `customer_id` of an "Add items" body or of the Save — undefined = unchanged, null = removed;
   * false when a number was typed without a picked customer (the cart asks, nothing is sent).
   */
  function addedCustomer(order: PosOrder): string | null | undefined | false {
    const change = orderCustomerChange(order, addCustomer);
    if (change === false) setAddCustomer(current => (current ? { ...current, asked: true } : current));
    return change;
  }

  /** CRM-6 (R-2, board "Later" B): "Save" with no new line — `PUT /api/pos/orders/:id/customer`; the cart stays on the order. */
  async function saveOrderCustomer() {
    if (mode.kind !== 'ADD' || sending || failure || entries.length > 0) return;
    const customerId = addedCustomer(mode.order);
    if (customerId === undefined || customerId === false) return;
    setSending(true);
    try {
      const saved = await setOrderCustomer(mode.order.id, customerId);
      board.applySaved(saved);
      setMode({ kind: 'ADD', order: saved });
      setAddCustomer(null);
      toast.success({ title: `${orderLabel(saved)}: ${customerId ? 'customer lag gaya' : 'customer hat gaya'}` });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'ORDER_DONE' || code === 'POS_ORDER_NOT_FOUND') setMode({ kind: 'NEW' });
      toast.error({ title: 'Customer save nahi hua', detail: describePosError(error) });
    } finally {
      setSending(false);
    }
  }

  // --- Pay & Send, pay later (POS-3 13.3, 13.4) -------------------------------------------------------
  // POS-4 (5.1, 14.2): a delivery's charge is a line of its own, in the tax base.
  const cartArea = isDeliveryLike(orderType) && customer.areaId ? (areas.find(area => area.id === customer.areaId && area.active) ?? null) : null;
  const deliveryCharge: Money = mode.kind === 'NEW' && cartArea ? (chargeChange?.charge ?? cartArea.delivery_charge) : '0.00';
  // Mahir 1.8 (D-3, F-3): the cart's Discount is offered to a giver (DIRECT) and to a Cashier (REQUEST: approved at Send / Pay).
  const discountRight = start?.can?.discount ?? null;
  const canCartDiscount = discountRight === 'DIRECT' || discountRight === 'REQUEST';
  const cartApproval: CartDiscount['approval'] = discountRight === 'DIRECT' ? 'SELF' : 'COUNTER';
  // The cart's order discount follows the cart: its money is recomputed on the items now (5.2, never the delivery charge).
  const cartDiscountNow: CartDiscount | null =
    canCartDiscount && mode.kind === 'NEW' && cartDiscount
      ? { ...cartDiscount, approval: cartApproval, expected_amount: discountAmount(total, cartDiscount.kind, cartDiscount.value) }
      : null;
  const discountMoney = cartDiscountNow?.expected_amount ?? '0.00';
  const bill = useMemo(
    () => computeBill(total, start?.bill_settings ?? null, deliveryCharge, '0.00', discountMoney),
    [total, start?.bill_settings, deliveryCharge, discountMoney],
  );

  /** Mahir 1.3 (7.2): why "Send (udhaar)" cannot be pressed for this Market Delivery cart (null = it can; the customer is in `sendBlocked`). */
  function marketBlocked(): string | null {
    if (orderType !== 'MARKET_DELIVERY' || mode.kind !== 'NEW') return null;
    return canCredit ? null : 'You cannot take credit payments: send it with Quick Order (unpaid).';
  }

  /**
   * Pay & Send; with `quick` (Mahir 1.7 F-4, D-7) "Cash & Send": Takeaway / Car Service only, with an active Cash method;
   * with 'BANK' (Mahir 1.9 F-3, D-4) "Pay in Bank": every type but Market Delivery, with an active bank.
   */
  function payAndSend(quick?: 'CONFIRM' | 'BANK') {
    if (!index || sending || sendBlocked || payBlocked || failure || mode.kind !== 'NEW') return;
    if (quick === 'CONFIRM' && (!paysFirst(orderType) || cashOff)) return;
    if (quick === 'BANK' && (orderType === 'MARKET_DELIVERY' || bankOff)) return;
    if (marketBlocked()) return;
    const body = createBody();
    if (!body) return;
    const creditOnly: CreditOnly | null =
      orderType === 'MARKET_DELIVERY' && cartCredit?.status === 'live' ? { customerId: cartCredit.customer.id, customer: cartCredit.customer } : null;
    if (orderType === 'MARKET_DELIVERY' && !creditOnly) return;
    setPay({
      creditOnly,
      target: {
        kind: 'CART',
        label: cartLabel(),
        subtotal: total,
        orderBody: body,
        ...(cartDiscountNow ? { discount: cartDiscountNow.expected_amount } : {}),
        ...(cartArea ? { deliveryCharge, deliveryLabel: `Delivery charge${chargeChange ? ' (changed)' : ''} (${cartArea.name})` } : {}),
      },
      sentKeys: entries.map(entry => entry.key),
      ...(quick ? { quick } : {}),
      // Mahir 1.8 (F-5): the PayDialog shows the new total itself.
      ...(cartDiscountNow?.approval === 'COUNTER' && body.discount ? { counterApproval: cartDiscountSummary(body.discount, null) } : {}),
    });
  }

  function cartLabel(): string {
    if (orderType === 'DINE_IN') return dineInCartLabel(start?.tables.find(table => table.id === customer.tableId)?.name);
    const name = customer.name.trim();
    return `${ORDER_TYPE_LABELS[orderType]}${name ? ` · ${name}` : ''}`;
  }

  function payOrderLater(order: Pick<PosOrderRow, 'id' | 'order_type' | 'token_no' | 'table_name' | 'order_number' | 'customer_id'>) {
    setDetailId(null);
    setPay({ target: { kind: 'ORDER', orderId: order.id, label: orderLabel(order) }, sentKeys: [], creditOnly: creditOnlyOf(order) });
  }

  const watch = useCallback((orderId: string, request: CreditRequest | null, version: string | null) => {
    setWatching(current => {
      const next = new Map(current);
      if (request) next.set(orderId, { request, version, label: `CR-${request.request_number}`, creditOnly: payRef.current?.creditOnly ?? null });
      else next.delete(orderId);
      return next;
    });
  }, []);

  /**
   * A watched request decided while its dialog is closed (a POS_ORDER row turned PAID or UNPAID): the dialog
   * opens and shows the result (a receipt prints on PAID). Called from the live row handler and when a dialog closes.
   */
  function openDecided(onlyId: string | null, rows: (id: string) => PosOrderRow | undefined = board.rowById): boolean {
    if (payRef.current) return false;
    for (const [orderId, entry] of watchingRef.current) {
      if (onlyId !== null && orderId !== onlyId) continue;
      const row = rows(orderId);
      if (!row || row.payment_state === 'APPROVAL_PENDING') continue;
      if (entry.version && !isNewer(row.live_version, entry.version)) continue;
      const next = {
        target: { kind: 'ORDER' as const, orderId, label: orderLabel(row) },
        resume: { phase: 'waiting' as const, orderId, request: entry.request, sinceVersion: entry.version },
        sentKeys: [],
        creditOnly: entry.creditOnly ?? creditOnlyOf(row),
      };
      payRef.current = next;
      setPay(next);
      return true;
    }
    return false;
  }

  // Keyboard (PKQ-49; Mahir 1.7 F-4, D-10): Ctrl+Enter = Quick Order (every type), Ctrl+Shift+Enter sends and prints, F9 = Cash & Send;
  // Mahir 1.9 (F-3, D-10): F8 = Pay in Bank.
  // Never while a dialog is open or while the cart's buttons are disabled: an empty cart here; a failed send waiting
  // for Retry inside send() and payAndSend() themselves, so every entry point (buttons, keys) is guarded.
  const shortcutRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    shortcutRef.current = (event: KeyboardEvent) => {
      const enter = event.key === 'Enter' && (event.ctrlKey || event.metaKey);
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      const f9 = event.key === 'F9' && plain;
      const f8 = event.key === 'F8' && plain;
      if ((!enter && !f9 && !f8) || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (entries.length === 0) return;
      if (f9) {
        if (canTakePayment) payAndSend('CONFIRM');
      } else if (f8) {
        if (canTakePayment) payAndSend('BANK');
      } else send({ print: event.shiftKey });
    };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => shortcutRef.current(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // --- Board, detail, hand-over --------------------------------------------------------
  // Mahir 2 Part A: Done orders replaces Order history; + Dine-in and Delivery lists.
  // Mahir 2 Part B: + Due orders (customer.view + pos.order.view) and Dispatcher (pos.rider.view).
  const [view, setView] = useState<'SELL' | 'ORDERS' | 'DONE' | 'DUE' | 'DINE_IN' | 'DELIVERY' | 'DISPATCHER' | 'RIDERS'>(canSell ? 'SELL' : 'ORDERS');
  // POS-4: the hand-over dialog (14.3) and the receive dialog (14.5).
  const [handoverFor, setHandoverFor] = useState<PosOrderRow | PosOrder | null>(null);
  const [receiveFor, setReceiveFor] = useState<{ id: string; name: string; onlyOrderId?: string } | null>(null);
  const [boardTab, setBoardTab] = useState<BoardTab>('IN_KITCHEN');
  const [detailId, setDetailId] = useState<string | null>(null);
  const handOver = useHandOver(order => board.applySaved(order));
  const [availabilityOpen, setAvailabilityOpen] = useState(false);
  /** POS-5 (14.5): Counter → Spares (a Manager marks one Wasted). */
  const [sparesOpen, setSparesOpen] = useState(false);
  const canWasteSpare = can(user, 'pos.cancel.approve');
  const [closeDayOpen, setCloseDayOpen] = useState(false);
  const [openShiftOpen, setOpenShiftOpen] = useState(false);
  const startDay = useStartDay(() => reloadStart());
  // Counter v2 Part 1 (contract 1): the view tabs sit in the app header's row (inline when there is no shell).
  const headerSlot = useHeaderSlot();

  // --- Render ---------------------------------------------------------------------------
  /** Mahir 9.2 (B-8, F-3): the Counter opened from "Hall abhi" or a booking; a cart or unsent order already here stays. */
  function openDineIn({ tableId, guests, note }: DineInHandoff) {
    if (!canSell) return;
    setView('SELL');
    if (entries.length > 0 || mode.kind !== 'NEW' || sending || failure || restored) {
      setHandoffNotice(`Yahan pehle se ek order hai, us ko nahi chhera. Pehle usay bhejein ya hatayein, phir table dobara kholein.${note ? ` (${note})` : ''}`);
      return;
    }
    resetCart();
    setOrderType('DINE_IN');
    changeCustomer({ tableId: tables.find(table => table.id === tableId)?.id ?? '', ...(guests ? { covers: String(guests) } : {}) });
    setHandoffNotice(note ?? null);
  }

  if (startState.status === 'loading') return <LoadingState label="Opening the Counter…" />;
  if (startState.status === 'error') {
    if (startState.error instanceof ApiError && startState.error.status === 403) {
      return <NoAccessState title="You don't have access to the Counter" who="" message={NO_PERMISSION_MESSAGE} />;
    }
    return <ErrorState title="Couldn't open the Counter" message={describePosError(startState.error)} onRetry={reloadStart} />;
  }
  const liveStart = startState.start;
  /** UI Counter 1: the New order view (menu + cart). */
  const sellLayout = view === 'SELL' && canSell;
  const today = karachiToday();

  let sellArea;
  let cartPanel: ReactNode = null;
  if (menuState.status === 'error') sellArea = <ErrorState title="Couldn't load the menu" message={describePosError(menuState.error)} onRetry={retryMenu} />;
  else if (!menu || !index) sellArea = <LoadingState label="Loading the menu…" />;
  else {
    // UI Counter 1: the menu sits in the left column (under the Register bar, above the status bar); the cart is the right column.
    sellArea = (
        <div className="min-w-0 flex-1 rounded-card border border-line bg-canvas p-3.5 shadow-card">
          {menu.categories.length === 0 ? (
            <p className="p-6 text-center text-[13.5px] text-ink-muted">Nothing is offered on the POS yet. An Owner sets up the menu under POS setup.</p>
          ) : (
            <SellPanel menu={pricedMenu ?? menu} onPick={item => pick(item)} clock={clock} canSellOutside={canAvailability} />
          )}
        </div>
    );
    cartPanel = (
        <CartPanel
          views={views}
          serverBlocked={serverBlocked}
          total={total}
          mode={mode}
          orderType={orderType}
          onOrderType={changeOrderType}
          tables={liveStart.tables}
          waiters={liveStart.waiters ?? []}
          addExtras={
            mode.kind === 'ADD'
              ? {
                  ...addFields,
                  errors: addErrors,
                  onChange: change => {
                    setAddFields(current => ({ ...current, ...change }));
                    setAddErrors(current => {
                      const next = { ...current };
                      for (const field of Object.keys(change) as (keyof typeof next)[]) delete next[field];
                      return next;
                    });
                  },
                  customer: mode.order.order_type === 'DINE_IN' ? orderCustomerBox(mode.order) : null,
                }
              : null
          }
          customer={customer}
          onCustomer={changeCustomer}
          customerErrors={customerErrors}
          onQuantity={setQuantity}
          onRemove={removeEntry}
          onEdit={editEntry}
          onSellOutside={canAvailability ? sellOutside : null}
          onSend={() => send()}
          onCancelAdd={() => {
            setMode({ kind: 'NEW' });
            touched();
          }}
          sending={sending}
          sendBlocked={sendBlocked}
          failure={failure?.message ?? null}
          onRetry={() => failure && void deliver(failure.pending, entries.map(entry => entry.key))}
          onClear={clearCart}
          bill={bill}
          payAndSend={canTakePayment ? { blocked: payBlocked ?? marketBlocked(), onClick: () => payAndSend() } : null}
          delivery={{
            areas,
            area: cartArea,
            charge: deliveryCharge,
            changed: chargeChange !== null,
            onChangeCharge: canEditCharge && cartArea && paisaOf(cartArea.delivery_charge) > 0n ? () => setChargeDialog(true) : null,
            plan: canPlanRider && mode.kind === 'NEW' ? { riders: riders.rows, riderId: plannedRiderId, onChange: setPlannedRiderId } : null,
          }}
          blacklist={cartBlacklist}
          discount={
            canCartDiscount && mode.kind === 'NEW'
              ? {
                  amount: cartDiscountNow ? cartDiscountNow.expected_amount : null,
                  label: cartDiscountNow ? (cartDiscountNow.kind === 'PERCENT' ? `${cartDiscountNow.value.replace(/\.00$/, '')} %` : null) : null,
                  onEdit: () => setCartDiscountDialog(true),
                  approvalNeeded: cartDiscountNow?.approval === 'COUNTER',
                }
              : null
          }
          customerBook={{
            picked: counterCustomer,
            canLookup: canViewCustomers,
            canAdd: canAddCustomer,
            onPick: pickCustomer,
            onAddressAdded: addressAdded,
            onCareSaved: saved =>
              setCounterCustomer(current => (current?.id === saved.id ? { ...current, allergy: saved.allergy ?? null, preference: saved.preference ?? null } : current)),
            onRepeat: mode.kind === 'NEW' ? repeat : null,
            repeatNote: entries.length > 0 ? `Cart ki ${entries.length} line${entries.length === 1 ? '' : 's'} hat kar naya cart banega.` : null,
          }}
          notice={
            handoffNotice
              ? { text: handoffNotice, onDismiss: () => setHandoffNotice(null) }
              : repeatNotice
                ? { text: repeatNotice, onDismiss: () => setRepeatNotice(null) }
                : typeNotice
                  ? { text: typeNotice, onDismiss: () => setTypeNotice(null) }
                  : null
          }
          carServiceEnabled={liveStart.car_service_enabled === true}
          marketCredit={cartCredit}
          remarks={
            mode.kind === 'ADD'
              ? { kitchen: mode.order.kitchen_remark ?? '', bill: mode.order.bill_remark ?? '', onOpen: () => setRemarksOpen(true) }
              : {
                  ...remarks,
                  onOpen: () => setRemarksOpen(true),
                  // CRM-6 (R-5): "Lagayein" adds the customer's text to the kitchen remark (the same state as the Remarks window).
                  onKitchen: (kitchen, text) => {
                    setRemarks(current => ({ ...current, kitchen }));
                    if (counterCustomer) {
                      const { id } = counterCustomer;
                      setApplied(current => ({ customerId: id, texts: [...(current?.customerId === id ? current.texts : []), text] }));
                    }
                    touched();
                  },
                }
          }
          hold={canSell && mode.kind === 'NEW' ? { onClick: () => void hold(), busy: holding } : null}
          sendAndPrint={mode.kind === 'NEW' && orderType !== 'MARKET_DELIVERY' ? { onClick: () => send({ print: true }) } : null}
          quickCash={canTakePayment && mode.kind === 'NEW' && paysFirst(orderType) ? { blocked: payBlocked ?? cashOff, onClick: () => payAndSend('CONFIRM') } : null}
          payInBank={canTakePayment && mode.kind === 'NEW' && orderType !== 'MARKET_DELIVERY' ? { blocked: payBlocked ?? bankOff, onClick: () => payAndSend('BANK') } : null}
        />
    );
  }

  const counterTabs = (
    <div className="pos-counter-tabs flex shrink-0 gap-1.5">
      <div role="tablist" aria-label="Counter" className="flex shrink-0 gap-1.5">
        {canSell ? (
          <button
            type="button"
            role="tab"
            aria-selected={view === 'SELL'}
            onClick={() => setView('SELL')}
            className={`pos-3d min-h-[30px] whitespace-nowrap rounded-control border px-2.5 text-[13px] font-bold ${view === 'SELL' ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
          >
            {mode.kind === 'ADD' ? `Adding to ${orderHandle(mode.order)}` : 'New order'}
          </button>
        ) : null}
        <button
          type="button"
          role="tab"
          aria-selected={view === 'ORDERS'}
          onClick={() => setView('ORDERS')}
          data-highlighted={board.highlighted.size > 0 || undefined}
          className={`pos-3d min-h-[30px] whitespace-nowrap rounded-control border px-2.5 text-[13px] font-bold ${
            view === 'ORDERS' ? 'border-action bg-action text-on-action' : board.highlighted.size > 0 ? 'border-success-600 bg-success-50 text-success-700' : 'border-line-strong bg-canvas text-ink'
          }`}
        >
          Orders · {board.inKitchen.length} in kitchen · {board.ready.length} ready
        </button>
        {(
          [
            ['DONE', 'Done orders', true],
            ['DUE', 'Due orders', canViewCustomers],
            ['DINE_IN', 'Dine-in', true],
            ['DELIVERY', 'Delivery', true],
            ['DISPATCHER', 'Dispatcher', canViewRiders],
          ] as const
        )
          .filter(([, , shown]) => shown)
          .map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            onClick={() => setView(id)}
            className={`pos-3d min-h-[30px] whitespace-nowrap rounded-control border px-2.5 text-[13px] font-bold ${view === id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
          >
            {label}
          </button>
        ))}
        {canViewRiders ? (
          <button
            type="button"
            role="tab"
            aria-selected={view === 'RIDERS'}
            onClick={() => setView('RIDERS')}
            data-testid="riders-tab"
            className={`pos-3d min-h-[30px] whitespace-nowrap rounded-control border px-2.5 text-[13px] font-bold ${
              view === 'RIDERS' ? 'border-action bg-action text-on-action' : riders.lateCount > 0 ? 'border-danger-600 bg-danger-50 text-danger-700' : 'border-line-strong bg-canvas text-ink'
            }`}
          >
            Riders ({riders.outCount} out){riders.lateCount > 0 ? ` · ${riders.lateCount} late` : ''}
          </button>
        ) : null}
      </div>
      {canSell ? (
        // Mahir 1.6 (7.2): this counter's held orders, live; warning colours while any is held (design).
        <button
          type="button"
          onClick={() => setHoldOpen(true)}
          data-testid="hold-orders-button"
          data-held={drafts.count > 0 || undefined}
          className={`pos-3d min-h-[30px] whitespace-nowrap rounded-control border border-warning-700 px-2.5 text-[13px] font-bold ${drafts.count > 0 ? 'bg-warning-50 text-warning-700' : 'bg-canvas text-ink'}`}
        >
          {HOLD_TEXT.headerButton(drafts.count)}
        </button>
      ) : null}
    </div>
  );

  const detailRow = detailId ? board.rowById(detailId) : undefined;

  return (
    <div className="pos-counter flex min-h-[calc(100vh-124px)] flex-col gap-3 md:-my-4 md:min-h-[calc(100vh-70px)]">
      <DineInHandoffReader onOpen={openDineIn} />
      {/*
        UI Counter 1: on wide screens the New order view has two columns: left the Register bar, notices, menu and
        status bar; right the cart, from under the header to the bottom of the window. Narrower screens keep one
        column (the left column's box is not drawn there, so the status bar still comes last).
      */}
      <div className={sellLayout ? 'flex flex-1 flex-col gap-3 xl:grid xl:grid-cols-[minmax(0,1fr)_500px] xl:gap-4' : 'flex flex-1 flex-col gap-3'} data-testid="counter-columns">
      <div className={sellLayout ? 'contents xl:flex xl:min-w-0 xl:flex-col xl:gap-3' : 'flex min-w-0 flex-1 flex-col gap-3'}>
      {/* Mahir 1.10 (F-1): the Register toolbar under the header; the drawer figure follows the Counter's live refresh. */}
      <RegisterBar
        refreshKey={`${startToken}|${myShift?.id ?? ''}|${board.unpaidCount}|${board.done.length}`}
        shiftOpen={myShift !== null}
        delivery={{ riders: riders.rows, areas, inKitchen: board.inKitchen, onHandOver: canHandoverRider && canViewRiders ? row => setHandoverFor(row) : undefined }}
      />

      {restored && !failure ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-control border border-warning-50 bg-warning-50 px-3 py-2 text-[13px] text-warning-700">
          <span className="min-w-0 flex-1">
            An order was being sent when this page was closed ({restored.label}). Send it again — if it already arrived, it is not taken twice.
          </span>
          <Button
            size="sm"
            onClick={() => {
              if (restored.kind === 'CREATE' || restored.kind === 'ADD_LINES') void deliver(restored, []);
              else {
                setRestored(null);
                setPay({
                  target:
                    restored.kind === 'PAY'
                      ? { kind: 'ORDER', orderId: restored.orderId, label: restored.label }
                      : { kind: 'CART', label: restored.label, subtotal: restored.body.expected_total, orderBody: restored.body },
                  retry: restored,
                  sentKeys: [],
                  creditOnly: restoredCreditOnly(restored, board.rowById),
                });
              }
            }}
            loading={sending}
          >
            Send again
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              clearPendingSend();
              setRestored(null);
            }}
          >
            Discard
          </Button>
        </div>
      ) : null}

      {watching.size > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-control border border-warning-50 bg-warning-50 px-3 py-2 text-[13px] text-warning-700" data-testid="watching-bar">
          <span className="font-semibold">Waiting for approval:</span>
          {[...watching].map(([orderId, entry]) => {
            const row = board.rowById(orderId);
            return (
              <Button
                key={orderId}
                size="xs"
                variant="secondary"
                onClick={() =>
                  setPay({
                    target: { kind: 'ORDER', orderId, label: row ? orderLabel(row) : entry.label },
                    resume: { phase: 'waiting', orderId, request: entry.request, sinceVersion: entry.version },
                    sentKeys: [],
                    creditOnly: entry.creditOnly ?? (row ? creditOnlyOf(row) : null),
                  })
                }
              >
                {row ? orderHandle(row) : entry.label} ({entry.label})
              </Button>
            );
          })}
        </div>
      ) : null}

      {headerSlot ? createPortal(counterTabs, headerSlot) : counterTabs}

      {sellLayout ? (
        sellArea
      ) : view === 'DONE' ? (
        <DoneOrders
          options={{
            methods: liveStart.payment_methods ?? [],
            tables: liveStart.tables,
            waiters: liveStart.waiters ?? [],
            riders: canViewRiders ? riders.rows : null,
            areas: areas,
            items: menu ? menu.categories.flatMap(category => category.items) : [],
          }}
          carServiceEnabled={liveStart.car_service_enabled === true}
          myShift={myShift}
          canListShifts={can(user, 'pos.shift.manage')}
          canExport={can(user, 'pos.report.view')}
          canReprint={canReprint}
          print={print}
          canPay={canTakePayment && payBlocked === null}
          onPay={row => payOrderLater(row)}
          onRider={canHandoverRider && canViewRiders ? row => setHandoverFor(row) : undefined}
          onView={row => setDetailId(row.id)}
          onEdit={canSell ? row => void editOrder(row) : undefined}
          canCancel={liveStart.can?.cancel != null}
          refund={
            liveStart.can?.refund
              ? { mode: liveStart.can.refund, hasShift: myShift !== null, openDate: day?.business_date ?? null, onSaved: order => board.applySaved(order) }
              : undefined
          }
        />
      ) : view === 'DUE' && canViewCustomers ? (
        <DueOrders print={print} />
      ) : view === 'DISPATCHER' && canViewRiders ? (
        <Dispatcher
          dayId={day?.id ?? null}
          now={minuteNow}
          offsetMs={startState.offsetMs}
          canMarkDelivered={canHandoverRider}
          canReprint={canReprint}
          print={print}
          receiptText={{ header: liveStart.bill_settings?.receipt_header ?? null, footer: liveStart.bill_settings?.receipt_footer ?? null }}
          onRiderOut={canHandoverRider ? row => setHandoverFor(row) : undefined}
          riders={riders.rows}
          onRiderBack={entry => setReceiveFor(entry)}
        />
      ) : view === 'DINE_IN' ? (
        <DineInList
          board={board}
          now={minuteNow}
          offsetMs={startState.offsetMs}
          lateAfterMinutes={liveStart.late_after_minutes}
          canAddItems={canSell}
          onAddItems={order => addItemsTo(order)}
          canReprint={canReprint}
          print={print}
          canPay={canTakePayment && payBlocked === null}
          onPay={row => payOrderLater(row)}
          canDone={canHandOver}
          doneBusyId={handOver.busyId}
          onDone={row => handOver.start({ id: row.id, label: orderLabel(row) })}
          onView={row => setDetailId(row.id)}
        />
      ) : view === 'DELIVERY' ? (
        <DeliveryOrders
          day={day}
          offsetMs={startState.offsetMs}
          riders={canViewRiders ? riders.rows : null}
          areas={areas}
          canExport={can(user, 'pos.report.view')}
          canReprint={canReprint}
          print={print}
          receiptText={{ header: liveStart.bill_settings?.receipt_header ?? null, footer: liveStart.bill_settings?.receipt_footer ?? null }}
          canPlanRider={canPlanRider}
          onHandOver={canPlanRider ? row => setHandoverFor(row) : undefined}
          canMarkDelivered={canPlanRider}
          canPay={canTakePayment && payBlocked === null}
          methods={liveStart.payment_methods ?? []}
          hasShift={myShift !== null}
          onPaid={(orders, rider) => {
            for (const row of orders) board.applySaved(row);
            if (rider) riders.apply(rider);
          }}
          onPay={row => payOrderLater(row)}
          onReceive={canViewRiders && canReceiveRider ? (rider, orderId) => setReceiveFor({ ...rider, onlyOrderId: orderId }) : undefined}
          onView={row => setDetailId(row.id)}
          onEdit={canSell ? row => void editOrder(row) : undefined}
          canCancel={liveStart.can?.cancel != null}
        />
      ) : view === 'RIDERS' && canViewRiders ? (
        <RidersPanel riders={riders.rows} offsetMs={startState.offsetMs} now={minuteNow} onOpen={row => setReceiveFor({ id: row.id, name: row.name })} />
      ) : (
        <OrderBoard
          board={board}
          tab={boardTab}
          onTab={setBoardTab}
          clockOffsetMs={startState.offsetMs}
          canHandOver={canHandOver}
          handOverBusyId={handOver.busyId}
          onOpen={row => setDetailId(row.id)}
          onHandOver={row => handOver.start({ id: row.id, label: orderLabel(row) })}
          canPay={canTakePayment && payBlocked === null}
          onPay={row => payOrderLater(row)}
          riderName={canViewRiders ? id => riders.byId(id)?.name : undefined}
          collectOf={collectOf}
          onHandOverRider={canHandoverRider && canViewRiders ? row => setHandoverFor(row) : undefined}
          onOpenOrder={id => setDetailId(id)}
        />
      )}

      <footer
        aria-label="Status bar"
        className="sticky bottom-0 z-10 mt-auto flex flex-wrap items-center gap-2 rounded-card border border-line bg-canvas px-3 py-2 shadow-card max-xl:order-last"
      >
        {day ? (
          <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink-secondary" data-testid="day-status">
            <Badge tone="success" dot>
              Day {shortDate(day.business_date)}
            </Badge>
            {day.business_date !== today ? (
              <span className="font-semibold text-warning-700">Day started on {shortDate(day.business_date)} — close it when service ends</span>
            ) : null}
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-2 text-[13px]" data-testid="day-status">
            <Badge tone="warning" dot>
              Day not started
            </Badge>
            {canManageDay ? (
              <Button size="sm" onClick={startDay.start} loading={startDay.starting}>
                Start day
              </Button>
            ) : (
              <span className="text-ink-secondary">Ask a Cashier or Manager to start the day.</span>
            )}
            <Button size="sm" variant="secondary" onClick={reloadStart}>
              Check again
            </Button>
          </span>
        )}
        {canSell && counter && !myShift ? (
          <Button size="sm" variant="ghost" onClick={() => setCounterDialog(true)} aria-label={`Counter ${counter.name}: change`}>
            {counter.name}
          </Button>
        ) : null}
        {canShift ? (
          myShift ? (
            <Link
              to="/pos/shift"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-success-50 px-3 text-[13px] font-semibold text-success-700 hover:underline"
              data-testid="shift-chip"
            >
              <span className="h-2 w-2 rounded-full bg-success-600" aria-hidden="true" />
              Shift open · {myShift.counter_name} · since {formatTime(myShift.opened_at)}
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => setOpenShiftOpen(true)}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-warning-50 px-3 text-[13px] font-semibold text-warning-700 hover:underline"
              data-testid="shift-chip"
            >
              No shift — Open shift
            </button>
          )
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {canAvailability && menu ? (
            <Button size="sm" variant="secondary" className="pos-3d" onClick={() => setAvailabilityOpen(true)}>
              Not available today
            </Button>
          ) : null}
          {canWasteSpare && day ? (
            <Button size="sm" variant="secondary" className="pos-3d" onClick={() => setSparesOpen(true)}>
              Spares
            </Button>
          ) : null}
          {canManageDay && day ? (
            <Button size="sm" variant="secondary" className="pos-3d" onClick={() => setCloseDayOpen(true)}>
              Close day
            </Button>
          ) : null}
          {canManageDay ? (
            <Link to="/pos/days" className="px-2 text-[13px] font-semibold text-ink-secondary hover:text-ink">
              Business days
            </Link>
          ) : null}
        </div>
      </footer>
      </div>
      {sellLayout ? cartPanel : null}
      </div>

      {sheet && index ? (
        sheet.item.kind === 'DEAL' ? (
          <DealSheet
            deal={sheet.item}
            index={index}
            notes={liveStart.ready_notes ?? []}
            initial={sheetInitialDeal(entries, sheet.editKey)}
            onClose={() => setSheet(null)}
            onAdd={choice => {
              addDeal(sheet.item, choice, sheet.editKey, sheet.outside === true);
              setSheet(null);
            }}
          />
        ) : (
          <ItemSheet
            item={sheet.item}
            index={index}
            notes={liveStart.ready_notes ?? []}
            initial={sheetInitialItem(entries, sheet.editKey)}
            onClose={() => setSheet(null)}
            onAdd={choice => {
              addItem(sheet.item, choice, sheet.editKey, sheet.outside === true);
              setSheet(null);
            }}
          />
        )
      ) : null}

      {outsideAsk && outsideAsk.timing ? (
        <Modal
          open
          size="small"
          title="Time se bahar bechein?"
          onClose={() => setOutsideAsk(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setOutsideAsk(null)}>
                Nahi
              </Button>
              <Button
                onClick={() => {
                  const item = outsideAsk;
                  setOutsideAsk(null);
                  pick(item, true);
                }}
              >
                Haan, bechein
              </Button>
            </>
          }
        >
          <p className="text-[13.5px] text-ink-secondary" data-testid="outside-ask">
            <b className="text-ink">{outsideAsk.name}</b> ka waqt {timingText(outsideAsk.timing)} hai. Is order mein yeh line &quot;time se bahar&quot; likhi jayegi.
          </p>
        </Modal>
      ) : null}

      {holdOpen && canSell ? (
        <HoldOrdersDialog
          own={drafts.list}
          onRetry={drafts.reload}
          counterId={counter?.id ?? null}
          canSeeAll={canSeeAllDrafts}
          index={index}
          tables={liveStart.tables}
          cartLines={mode.kind === 'NEW' ? entries.length : 0}
          busyId={draftBusy}
          onResume={(draft, cartFirst) => void resumeHeld(draft, cartFirst)}
          onDiscard={discardHeld}
          onClose={() => setHoldOpen(false)}
        />
      ) : null}

      {remarksOpen ? (
        <RemarksDialog
          initial={mode.kind === 'ADD' ? { kitchen: mode.order.kitchen_remark ?? '', bill: mode.order.bill_remark ?? '' } : remarks}
          notes={liveStart.ready_notes ?? []}
          readOnly={mode.kind === 'ADD'}
          onClose={() => setRemarksOpen(false)}
          onSave={saved => {
            setRemarks(saved);
            // A text the cashier took out is no longer the customer's: written again, it is his own.
            setApplied(current => current && { ...current, texts: current.texts.filter(text => saved.kitchen.includes(text)) });
            setRemarksOpen(false);
            touched();
          }}
        />
      ) : null}

      {detailId ? (
        <OrderDetail
          orderId={detailId}
          row={detailRow}
          canAddItems={canSell}
          canHandOver={canHandOver}
          handOverBusy={handOver.busyId === detailId}
          onAddItems={order => addItemsTo(order)}
          onHandOver={order => handOver.start({ id: order.id, label: orderLabel(order) })}
          onClose={() => setDetailId(null)}
          payment={{ canPay: canTakePayment, payBlocked, canReprint, onPay: order => payOrderLater(order), print }}
          delivery={{
            canEditCharge,
            riderName: canViewRiders ? id => riders.byId(id)?.name : undefined,
            onHandOverRider:
              canHandoverRider && canViewRiders
                ? order => {
                    setDetailId(null);
                    setHandoverFor(order);
                  }
                : undefined,
            onSaved: order => board.applySaved(order),
          }}
          pos5={{
            can: liveStart.can ?? { discount: null, cancel: null, refund: null },
            hasShift: myShift !== null,
            openDate: day?.business_date ?? null,
            print,
            onSaved: order => board.applySaved(order),
          }}
        />
      ) : null}
      {handOver.dialog}

      {chargeDialog && cartArea ? (
        <DeliveryChargeDialog
          target={{ area: cartArea, areaCharge: cartArea.delivery_charge, current: deliveryCharge }}
          onCart={(charge, reason) => {
            setChargeChange(paisaOf(charge) === paisaOf(cartArea.delivery_charge) ? null : { charge, reason });
            touched();
            setChargeDialog(false);
          }}
          onClose={() => setChargeDialog(false)}
        />
      ) : null}

      {cartDiscountDialog ? (
        <DiscountDialog
          cart={{
            subtotal: total,
            deliveryCharge,
            settings: liveStart.bill_settings ?? null,
            current: cartDiscount,
            approval: cartApproval,
            onApply: next => {
              setCartDiscount(next);
              touched();
              setCartDiscountDialog(false);
            },
          }}
          onClose={() => setCartDiscountDialog(false)}
        />
      ) : null}

      {approval ? (
        <ApproverDialog
          summary={approval.summary}
          initialUsername={approval.pending.body.discount?.approver?.username ?? ''}
          onSubmit={sendApproved}
          onClose={() => {
            // Nothing was written with this key (no answer stored before the password): the kept send goes.
            clearPendingSend();
            setApproval(null);
          }}
        />
      ) : null}

      {handoverFor ? (
        <HandoverDialog
          initial={handoverFor}
          initialRiderId={handoverFor.planned_rider_id ?? null}
          candidates={[...board.ready, ...board.inKitchen]}
          riders={riders.rows}
          areas={areas}
          billSettings={liveStart.bill_settings ?? { tax: null, receipt_header: null, receipt_footer: null }}
          myShift={myShift}
          offsetMs={startState.offsetMs}
          print={print}
          onDone={(result: HandoverResult) => {
            for (const row of result.orders) board.applySaved(row);
            riders.apply(result.rider);
            setHandoverFor(null);
            toast.success({
              title: `Handed to ${result.rider.name} · slip ${result.slip.slip_number}`,
              detail: `Bring back ${formatRs(result.slip.bring_back)}.`,
            });
          }}
          onClose={() => setHandoverFor(null)}
        />
      ) : null}

      {receiveFor ? (
        <ReceiveDialog
          riderId={receiveFor.id}
          riderName={receiveFor.name}
          onlyOrderId={receiveFor.onlyOrderId}
          methods={liveStart.payment_methods ?? []}
          hasShift={myShift !== null}
          canReceive={canReceiveRider}
          openDate={day?.business_date ?? null}
          offsetMs={startState.offsetMs}
          receiptText={{ header: liveStart.bill_settings?.receipt_header ?? null, footer: liveStart.bill_settings?.receipt_footer ?? null }}
          print={print}
          onReceived={(result: ReceiveResult) => {
            for (const row of result.orders) board.applySaved(row);
            riders.apply(result.rider);
          }}
          onOpenShift={
            canShift
              ? () => {
                  setReceiveFor(null);
                  setOpenShiftOpen(true);
                }
              : undefined
          }
          onClose={() => setReceiveFor(null)}
        />
      ) : null}

      {(mustChooseCounter || counterDialog) && liveStart ? (
        <CounterDialog
          counters={liveStart.counters}
          current={counter?.id ?? null}
          forced={mustChooseCounter}
          onChoose={id => {
            chooseCounter(id);
            setCounterDialog(false);
          }}
          onClose={() => setCounterDialog(false)}
        />
      ) : null}

      {sparesOpen ? <SparesDialog dayId={day?.id ?? null} canWaste={canWasteSpare} onClose={() => setSparesOpen(false)} /> : null}
      {availabilityOpen && menu ? (
        <AvailabilityPanel menu={menu} onChanged={() => void readSellingMenu().catch(() => undefined)} onClose={() => setAvailabilityOpen(false)} />
      ) : null}
      {closeDayOpen && day ? (
        <CloseDayDialog
          day={day}
          onOrderDone={order => board.applySaved(order)}
          onClosed={() => {
            setCloseDayOpen(false);
            reloadStart();
          }}
          onClose={() => setCloseDayOpen(false)}
          {...(canViewRiders
            ? {
                onReceive: (rider: { id: string; name: string }) => {
                  setCloseDayOpen(false);
                  setReceiveFor(rider);
                },
              }
            : {})}
          {...(canTakePayment && payBlocked === null
            ? {
                onPay: (row: PosOrderRow) => {
                  setCloseDayOpen(false);
                  payOrderLater(row);
                },
              }
            : {})}
        />
      ) : null}

      {pay ? (
        <PayDialog
          key={`${pay.target.kind}-${pay.target.kind === 'ORDER' ? pay.target.orderId : 'cart'}-${pay.resume?.phase ?? ''}`}
          target={pay.target}
          creditOnly={pay.creditOnly ?? null}
          resume={pay.resume}
          quick={pay.quick}
          retry={pay.retry}
          counterApproval={pay.counterApproval}
          methods={liveStart.payment_methods ?? []}
          billSettings={liveStart.bill_settings ?? { tax: null, receipt_header: null, receipt_footer: null }}
          canCredit={canCredit}
          noCredit={pay.target.kind === 'CART' && cartBlacklist.credit !== null}
          owner={owner}
          liveRowOf={board.rowById}
          onOrder={order => board.applySaved(order)}
          onCartSent={() => {
            resetCart();
            setRestored(null);
          }}
          onCartRefusal={error => handleRefusal(error, pay.sentKeys)}
          onStartChanged={reloadStart}
          onWatch={watch}
          print={print}
          onClose={() => {
            payRef.current = null;
            setPay(null);
            // Another request decided while this dialog was open.
            void openDecided(null);
          }}
        />
      ) : null}

      {openShiftOpen ? (
        <OpenShiftDialog
          counters={liveStart.counters.map(entry => ({ id: entry.id, name: entry.name, open_shift: entry.open_shift ?? null }))}
          defaultCounterId={counterId}
          onOpened={(shift: ShiftSummary | ShiftDetail) => {
            setOpenShiftOpen(false);
            toast.success({ title: 'Shift open', detail: `${shift.counter_name} · float taken. Payments now go into your shift.` });
            reloadStart();
          }}
          onClose={() => setOpenShiftOpen(false)}
        />
      ) : null}

      {printJob ? (
        <PrintPortal key={printJob.id} onDone={donePrinting}>
          {printJob.node}
        </PrintPortal>
      ) : null}
    </div>
  );

  /** Mahir 2.4 "Edit order" (owner answer 2: only before payment): the existing Add items flow for the order. */
  async function editOrder(row: PosOrderRow) {
    try {
      addItemsTo(await getOrder(row.id));
    } catch (error) {
      toast.error({ title: `Couldn't open ${orderHandle(row)}`, detail: describePosError(error) });
    }
  }

  function addItemsTo(order: PosOrder) {
    setDetailId(null);
    setMode({ kind: 'ADD', order });
    setAddFields({ waiterId: order.waiter_id ?? '', covers: order.covers === null ? '' : String(order.covers) });
    setAddErrors({});
    setAddCustomer(null);
    setView('SELL');
    touched();
  }

  /** CRM-6 (R-2): the Customer box of the dine-in order being added to. */
  function orderCustomerBox(order: PosOrder): OrderCustomer {
    const own = order.customer_id ? { name: order.customer_name ?? '', phone: order.customer_phone ?? '', allergy: order.customer_allergy ?? null } : null;
    const change = orderCustomerChange(order, addCustomer);
    return {
      shown: addCustomer ? addCustomer.picked : own,
      text: addCustomer?.text ?? '',
      // A typed number without a picked customer counts too: Save then asks about it (board "Dine-in" C).
      changed: change !== undefined,
      unpicked: addCustomer?.asked === true,
      onType: text => setAddCustomer({ picked: null, text, asked: false }),
      onPick: picked => setAddCustomer({ picked, text: '', asked: false }),
      onSave: () => void saveOrderCustomer(),
    };
  }
}

/**
 * CRM-6 (R-2): what the cashier's change does to a sent dine-in order's customer — undefined = nothing (untouched or
 * the same customer), null = removed, an id = set; false = a number typed without a picked customer (never sent).
 */
function orderCustomerChange(order: PosOrder, change: { picked: CounterCustomer | null; text: string } | null): string | null | undefined | false {
  if (order.order_type !== 'DINE_IN' || !change) return undefined;
  if (!change.picked && change.text.trim() !== '') return false;
  const wanted = change.picked?.id ?? null;
  return wanted === (order.customer_id ?? null) ? undefined : wanted;
}

/** Mahir 1.3 (7.3): a Market Delivery order is paid in credit-only mode, for its own customer. */
function creditOnlyOf(order: Pick<PosOrderRow, 'order_type' | 'customer_id'>): CreditOnly | null {
  return order.order_type === 'MARKET_DELIVERY' && order.customer_id ? { customerId: order.customer_id } : null;
}

/** A payment kept from before a reload (13.9): a Pay & Send of a Market Delivery cart, or a pay later of a Market Delivery order. */
function restoredCreditOnly(restored: PendingPay, rowById: (id: string) => PosOrderRow | undefined): CreditOnly | null {
  if (restored.kind === 'PAY_AND_SEND') {
    return restored.body.order_type === 'MARKET_DELIVERY' && restored.body.customer_id ? { customerId: restored.body.customer_id } : null;
  }
  const row = rowById(restored.orderId);
  return row ? creditOnlyOf(row) : null;
}

function withoutKey(map: ReadonlyMap<string, string>, key: string): Map<string, string> {
  const next = new Map(map);
  next.delete(key);
  return next;
}

function sheetInitialItem(entries: CartEntry[], key: string | null): ItemChoice | undefined {
  const entry = key ? entries.find(candidate => candidate.key === key) : undefined;
  return entry?.kind === 'ITEM'
    ? { sizeId: entry.sizeId, addonIds: entry.addonIds, instruction: entry.instruction, quantity: entry.quantity }
    : undefined;
}

function sheetInitialDeal(entries: CartEntry[], key: string | null): DealChoice | undefined {
  const entry = key ? entries.find(candidate => candidate.key === key) : undefined;
  return entry?.kind === 'DEAL' ? { quantity: entry.quantity, parts: entry.parts } : undefined;
}

/** The counter this device sells at (O-15: chosen once per device; a switched-off counter asks again). */
function CounterDialog({
  counters,
  current,
  forced,
  onChoose,
  onClose,
}: {
  counters: { id: string; name: string }[];
  current: string | null;
  forced: boolean;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <Modal open size="small" title="Which counter is this?" onClose={onClose} dismissible={!forced}>
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] text-ink-secondary">This device remembers the counter. Orders sent from here are recorded at it.</p>
        {counters.length === 0 ? (
          <p role="alert" className="text-[13.5px] font-medium text-warning-700">
            No POS counter is set up. An Owner adds one under POS setup → Counters.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {counters.map(entry => (
              <TouchButton key={entry.id} pressed={entry.id === current} onClick={() => onChoose(entry.id)} className="text-center">
                {entry.name}
              </TouchButton>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
