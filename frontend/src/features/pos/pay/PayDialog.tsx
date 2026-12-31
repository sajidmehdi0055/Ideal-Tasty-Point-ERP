import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Checkbox, Modal } from '../../../design-system/components';
import { XIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { isNewer } from '../../../lib/live';
import { newIdempotencyKey } from '../../stock/receiving/idempotency';
import { getCreditRequest, getCustomer, getOrderBill, payAndSend, payOrder, withdrawCreditRequest } from '../api';
import { ApproverDialog } from '../approvals/ApproverDialog';
import { cartDiscountSummary, type ApproverCredentials, type ApproverSummary } from '../approvals/use-approver-entry';
import { BANK_TEXT, describeApproverError, describePosError, maskedAccount } from '../messages';
import { orderHandle } from '../order-types';
import { billNumberText, computeBill, formatMoney, formatPlain, formatRs, paisaOf, taxLineTexts, twoRates, type BillFigures } from '../money';
import { clearPendingSend, savePendingSend, withoutApproverPassword, type PendingPay } from '../order/send-store';
import { retryable, withTimeout } from '../order/send-utils';
import type {
  Bill,
  BillSettings,
  CreateOrderBody,
  CreditRequest,
  CustomerRow,
  Money,
  PaymentInput,
  PaymentMethod,
  PosOrder,
  PosOrderRow,
  Receipt,
} from '../types';
import { balanceText, CustomerPicker } from './CustomerPicker';
import {
  addPart,
  bankPlan,
  canAdd,
  checkPlan,
  CREDIT_NOTE_MAX,
  exactCashPlan,
  initialPlan,
  paymentInput,
  quickTenders,
  REFERENCE_MAX,
  singleMethodPlan,
  withoutCredit,
  type PartDraft,
} from './pay-plan';
import { autoPrintEnabled, setAutoPrint } from './receipt/print';
import { addPartTwoRates, figuresOfParts, twoRatesOf, sameTotals, typeAmount, wholeBill, withRest, type TwoRates } from './two-rates';
import { BillReceipt } from './receipt/Receipts';

/**
 * The pay dialog (docs/engineering/pos-3-contract.md 13.4, 9.2): one
 * component for Pay & Send (from the cart: it opens at once, the bill is
 * computed here with money.ts) and pay later (from an unpaid order: one
 * `GET /api/pos/orders/:id/bill`). Methods as big buttons, Cash first; cash
 * with "Amount given", quick buttons and the change very large; split parts
 * that must add up to the total exactly; credit with the customer picker and
 * the over-limit warning. Never optimistic (ADR-0021 D-01.5): the dialog
 * stays until the answer. Enter = Pay when valid, Esc = cancel.
 *
 * Over the limit (9.2): "Ask for approval" re-sends with `REQUEST_APPROVAL`;
 * the waiting panel follows the order's live row and closes on PAID (the
 * receipt prints) or UNPAID (the rejection is shown).
 *
 * Mahir 1.3 credit-only mode (mahir-1.3-order-types-contract.md 7.3, PKQ-104):
 * a Market Delivery bill is one Credit part of the whole bill for the order's
 * own customer — no part can be added, changed or removed, and the over-limit,
 * waiting and rejected panels offer no cash / card.
 *
 * Mahir 11.3 (mahir-11.3-tax-bill-number-contract.md 7.2): while cash and digital payments carry a different tax
 * (`two`) the total follows the parts (two-rates.ts). Tax off or one rate: `two` is null and nothing differs.
 */
export const RESULT_PANEL_MS = 15_000;

export type PayTarget =
  | { kind: 'CART'; label: string; subtotal: Money; orderBody: CreateOrderBody; deliveryCharge?: Money; deliveryLabel?: string; /** POS-5 (5.2): the cart's order discount. */ discount?: Money }
  | { kind: 'ORDER'; orderId: string; label: string };

/** A phase to open the dialog in (a watched request that changed, or a restored send's answer). */
export type PayResume =
  | { phase: 'waiting'; orderId: string; request: CreditRequest; sinceVersion: string | null }
  | { phase: 'paid'; bill: Bill; receipt: Receipt };

type Phase =
  | { phase: 'loading' }
  | { phase: 'load-error'; message: string }
  | { phase: 'form' }
  | { phase: 'over-limit'; customer: CustomerRow | null; creditAmount: Money; overBy: Money; canRequest: boolean }
  | { phase: 'waiting'; orderId: string; request: CreditRequest; sinceVersion: string | null }
  | { phase: 'rejected'; orderId: string; request: CreditRequest }
  | { phase: 'paid'; bill: Bill; receipt: Receipt; already: boolean };

/** Mahir 1.3 (7.3): the bill goes to this customer's credit only; the customer is read by id when not given. */
export interface CreditOnly {
  customerId: string;
  customer?: CustomerRow | null;
}

export interface PayDialogProps {
  target: PayTarget;
  /** Mahir 1.3 (7.3): credit-only mode (a Market Delivery order). */
  creditOnly?: CreditOnly | null | undefined;
  methods: PaymentMethod[];
  billSettings: BillSettings;
  /** `pos.payment.credit`: the Credit method is offered and approval can be asked. */
  canCredit: boolean;
  /** Mahir 1.11 (F-7, D-2; PENDING PKQ-62): the cart's customer is blacklisted — no Credit method is offered. */
  noCredit?: boolean | undefined;
  owner: { userId: string; branchId: string };
  /** The live board row of the order being paid / waited for (POS_ORDER). */
  liveRowOf: (orderId: string) => PosOrderRow | undefined;
  resume?: PayResume | undefined;
  /** A payment kept from before a reload (13.9): Retry sends exactly it (same key and body). */
  retry?: PendingPay | undefined;
  /** An answer's order (paid, sent, waiting): applied to the board without a list read. */
  onOrder: (order: PosOrder | PosOrderRow) => void;
  /** Pay & Send created the order (paid or waiting): the cart clears. */
  onCartSent: () => void;
  /** Pay & Send refused for the cart itself (menu, day, counter, table): the dialog closes, the Counter marks the lines. */
  onCartRefusal: (error: ApiError) => void;
  /** `NO_OPEN_SHIFT` / `SHIFT_COUNTER_MISMATCH` / a switched-off method / a new tax: the Counter reads the start data again. */
  onStartChanged: () => void;
  /** A credit request now waits for this order (or no longer: null). */
  onWatch: (orderId: string, request: CreditRequest | null, version: string | null) => void;
  print: (node: ReactNode) => void;
  onClose: () => void;
  /**
   * Mahir 1.7 (F-6, D-7, PKQ-113 option 1): "Cash & Send" — a cart's dialog opens with one Cash part of the whole
   * bill and the amount given = the total, the focus on Pay; Enter (or a tap) confirms. Ignored for an order or
   * in credit-only mode. (PKQ-113 option 2 would add an 'AUTO' value that pays without the confirmation.)
   *
   * Mahir 1.9 (F-2, D-3): 'BANK' = "Pay in Bank" — a cart's dialog offers only the active BANK methods as tiles,
   * one bank part of the whole bill (`bankPlan`, first bank by setup order chosen) and its reference; the button
   * "Bank mein paid · Send" is the same `pay()`. Ignored for an order or in credit-only mode.
   */
  quick?: 'CONFIRM' | 'BANK' | undefined;
  /**
   * Mahir 1.8 (mahir-1.8-discount-popup-contract.md 2 D-3, 9 F-5): the cart carries a Cashier's discount: Pay (Pay &
   * Send, Cash & Send) opens the approver popup and the payment is sent from it with `discount.approver`.
   */
  counterApproval?: ApproverSummary | undefined;
}

const CART_ERRORS = new Set([
  'MENU_CHANGED', 'ITEM_NOT_AVAILABLE', 'DEAL_CHOICE_INVALID', 'NO_OPEN_DAY', 'DAY_NOT_OPEN', 'COUNTER_INACTIVE',
  'POS_COUNTER_NOT_FOUND', 'TABLE_INACTIVE', 'POS_TABLE_NOT_FOUND', 'VALIDATION_ERROR',
  // POS-4 (pos-4-contract 6.4): the cart re-reads the areas and shows the new charge.
  'DELIVERY_CHARGE_CHANGED', 'DELIVERY_CHARGE_ABOVE_AREA', 'DELIVERY_AREA_INACTIVE', 'DELIVERY_AREA_NOT_FOUND',
  // Mahir 1.3 (6.1): Car Service was switched off meanwhile: the cart goes back to Takeaway.
  'ORDER_TYPE_OFF',
  // Mahir 3.3 (D-3): a line's add-ons break a group rule: the cart marks the line.
  'ADDON_RULE_BROKEN',
  // Mahir 3.4 (D-6): a line is outside its timing now: the cart marks the line.
  'ITEM_OUTSIDE_TIME',
]);

export function PayDialog(props: PayDialogProps) {
  const { methods, billSettings, owner, liveRowOf, onOrder, onCartSent, onCartRefusal, onStartChanged, onWatch, print, onClose } = props;
  const [target, setTarget] = useState<PayTarget>(props.target);
  const canCredit = props.canCredit && props.noCredit !== true;
  const creditOnly = props.creditOnly ?? null;
  const creditMode = creditOnly !== null;
  // Mahir 1.7 (F-6): only a cart's Pay & Send, never credit-only.
  const quick = props.quick === 'CONFIRM' && props.target.kind === 'CART' && !creditMode;
  // Mahir 1.9 (F-2): Pay in Bank, only a cart's Pay & Send, never credit-only.
  const bankMode = props.quick === 'BANK' && props.target.kind === 'CART' && !creditMode;
  const offered = useMemo(
    () =>
      methods
        .filter(
          method =>
            method.active && (canCredit || method.kind !== 'CREDIT') && (!creditMode || method.kind === 'CREDIT') && (!bankMode || method.kind === 'BANK'),
        )
        .sort((a, b) => kindOrder(a) - kindOrder(b) || a.sort_order - b.sort_order),
    [methods, canCredit, creditMode, bankMode],
  );
  // Mahir 1.3 (7.3): the credit customer of a credit-only bill (given by the Counter, or read once by id).
  const [creditCustomer, setCreditCustomer] = useState<CustomerRow | null>(creditOnly?.customer ?? null);
  const [creditLoadError, setCreditLoadError] = useState<string | null>(null);
  const creditCustomerRef = useRef(creditCustomer);
  const creditCustomerId = creditOnly && !creditOnly.customer ? creditOnly.customerId : null;
  useEffect(() => {
    if (!creditCustomerId) return undefined;
    let ignore = false;
    getCustomer(creditCustomerId).then(
      customer => {
        if (ignore) return;
        creditCustomerRef.current = customer;
        setCreditCustomer(customer);
        // The plan may already be made (a cart's bill): the customer joins its one Credit part.
        setPartsState(current => current.map(part => (part.kind === 'CREDIT' ? { ...part, customer } : part)));
      },
      (failure: unknown) => {
        if (!ignore) setCreditLoadError(describePosError(failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, [creditCustomerId]);
  /** The default plan: Cash first (13.4), or in credit-only mode one Credit part of the whole bill for the order's customer. */
  const planFor = useCallback(
    (bill: BillFigures, rates: TwoRates | null, customer: CustomerRow | null): PartDraft[] => {
      const first = creditMode ? offered[0] : (offered.find(method => method.kind === 'CASH') ?? offered[0]);
      const billTotal = rates && first ? wholeBill(rates, first) : bill.total;
      if (!creditMode) return following(rates, initialPlan(billTotal, offered));
      return first ? following(rates, singleMethodPlan(first, billTotal)).map(part => ({ ...part, customer })) : [];
    },
    [creditMode, offered],
  );

  // --- Figures (5.1): the cart computes them; an unpaid order reads its bill once. -------------
  // POS-4 (5.1): a delivery's charge is a line of its own, in the tax base.
  const cartFigures = useMemo<BillFigures | null>(
    () =>
      target.kind === 'CART'
        ? {
            ...computeBill(target.subtotal, billSettings, target.deliveryCharge ?? '0.00', '0.00', target.discount ?? '0.00'),
            ...(target.deliveryLabel ? { delivery_label: target.deliveryLabel } : {}),
          }
        : null,
    [target, billSettings],
  );
  const [orderFigures, setOrderFigures] = useState<BillFigures | null>(null);
  const [changedFigures, setChangedFigures] = useState<BillFigures | null>(null);
  const billNow = changedFigures ?? cartFigures ?? orderFigures;
  /** Mahir 11.3: the setting a refusal carried, until the start data are read again. */
  const [changedSettings, setChangedSettings] = useState<BillSettings | null>(null);
  const settings = changedSettings ?? billSettings;
  const two = useMemo(() => twoRatesOf(settings, billNow, methods), [settings, billNow, methods]);

  const [state, setState] = useState<Phase>(() => {
    if (props.resume?.phase === 'paid') return { phase: 'paid', bill: props.resume.bill, receipt: props.resume.receipt, already: false };
    if (props.resume?.phase === 'waiting') return { ...props.resume };
    return target.kind === 'CART' ? { phase: 'form' } : { phase: 'loading' };
  });
  const [parts, setPartsState] = useState<PartDraft[]>(() =>
    !cartFigures
      ? []
      : bankMode
        ? offered[0]
          ? following(two, bankPlan(two ? wholeBill(two, offered[0]) : cartFigures.total, offered[0]))
          : []
        : quick
          ? exactCashPlan(cartFigures.total, offered)
          : planFor(cartFigures, two, creditCustomer),
  );
  const figures = useMemo(() => (two && billNow ? figuresOfParts(two, billNow, parts) : billNow), [two, billNow, parts]);
  const total = figures?.total ?? '0.00';
  const [partErrors, setPartErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; pending: PendingPay } | null>(() =>
    props.retry
      ? { message: `A payment was being sent when this page was closed (${props.retry.label}). Retry sends it again — if it already arrived, it is not taken twice.`, pending: props.retry }
      : null,
  );
  const [creditNote, setCreditNote] = useState('');
  const [autoPrint, setAutoPrintState] = useState(autoPrintEnabled);
  const keyRef = useRef<{ key: string; body: string } | null>(null);
  const [adding, setAdding] = useState(false);
  /** Mahir 1.8 (F-5): the Pay & Send waiting for the approver's password (never held here: only the user name). */
  const [approverFor, setApproverFor] = useState<Extract<PendingPay, { kind: 'PAY_AND_SEND' }> | null>(null);

  const setParts = useCallback((update: (current: PartDraft[]) => PartDraft[]) => {
    setPartsState(update);
    setPartErrors({});
    setFailure(current => {
      if (current) clearPendingSend();
      return null;
    });
  }, []);

  const nowRef = useRef({ settings, methods, onStartChanged });
  useEffect(() => {
    nowRef.current = { settings, methods, onStartChanged };
  }, [settings, methods, onStartChanged]);

  // The unpaid order's bill (one request, 13.4).
  const loadOrderId = target.kind === 'ORDER' && state.phase === 'loading' ? target.orderId : null;
  useEffect(() => {
    if (!loadOrderId) return undefined;
    let ignore = false;
    getOrderBill(loadOrderId).then(
      answer => {
        if (ignore) return;
        if (answer.bill) {
          setState({ phase: 'paid', bill: answer.bill, receipt: answer.receipt, already: true });
          return;
        }
        const receipt = answer.receipt;
        const next: BillFigures = {
          subtotal: receipt.subtotal,
          tax: receipt.tax,
          total: receipt.total,
          // POS-5 (5.1): cancelled items and the discount, before tax.
          ...(receipt.cancelled_total && paisaOf(receipt.cancelled_total) > 0n ? { cancelled_total: receipt.cancelled_total } : {}),
          ...(paisaOf(receipt.discount_total) > 0n ? { discount_total: receipt.discount_total } : {}),
          // POS-4 (13.3): the order's delivery charge now (PKQ-41 "(changed)").
          ...(receipt.delivery_area_name
            ? { delivery_charge: receipt.delivery_charge, delivery_label: `Delivery charge${receipt.delivery_charge_changed ? ' (changed)' : ''} (${receipt.delivery_area_name})` }
            : {}),
        };
        setOrderFigures(next);
        const { settings: known, methods: groups, onStartChanged: readStart } = nowRef.current;
        const rates = twoRatesOf(known, next, groups);
        // Mahir 11.3: another tax than this screen knows (the server's bill has a digital total, or none): read it again.
        if (!sameTotals(rates, receipt)) readStart();
        setPartsState(planFor(next, rates, creditCustomerRef.current));
        setState({ phase: 'form' });
      },
      (failure: unknown) => {
        if (!ignore) setState({ phase: 'load-error', message: describePosError(failure) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [loadOrderId, planFor]);

  const check = useMemo(() => checkPlan(parts, total), [parts, total]);

  // --- Waiting for an approval: the live row decides (9.2 step 6). --------------------------------
  const waitingOrderId = state.phase === 'waiting' ? state.orderId : null;
  const waitingRow = waitingOrderId ? liveRowOf(waitingOrderId) : undefined;
  const resolvingRef = useRef(false);
  useEffect(() => {
    if (state.phase !== 'waiting' || !waitingRow || resolvingRef.current) return;
    if (waitingRow.payment_state === 'APPROVAL_PENDING') return;
    if (state.sinceVersion && !isNewer(waitingRow.live_version, state.sinceVersion)) return;
    resolvingRef.current = true;
    const { orderId, request } = state;
    const done = () => {
      resolvingRef.current = false;
    };
    if (waitingRow.payment_state === 'PAID') {
      getOrderBill(orderId).then(
        answer => {
          onWatch(orderId, null, null);
          if (answer.bill) showPaid(answer.bill, answer.receipt, false);
          done();
        },
        () => done(),
      );
    } else {
      getCreditRequest(request.id).then(
        fresh => {
          if (fresh.status !== 'PENDING') {
            onWatch(orderId, null, null);
            setState({ phase: 'rejected', orderId, request: fresh });
          }
          done();
        },
        () => done(),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to the live row only
  }, [state, waitingRow]);

  // --- The result panel stays until the next tap or 15 s (13.4). -------------------------------------
  const paidShown = state.phase === 'paid' && !state.already;
  useEffect(() => {
    if (!paidShown) return undefined;
    const timer = setTimeout(onClose, RESULT_PANEL_MS);
    return () => clearTimeout(timer);
  }, [paidShown, onClose]);

  // QA MINOR-2 (21): Enter on the result panel is "Next customer", like the button, so the keyboard
  // flow is Enter (pay) → Enter (next). The Enter that paid never counts: it was dispatched before the
  // answer arrived (the listener exists only from the paid phase on), and a held key's auto-repeat is
  // ignored, so only a fresh press closes. A focused button or link keeps its own Enter (Print receipt).
  const paidPhase = state.phase === 'paid';
  useEffect(() => {
    if (!paidPhase) return undefined;
    const onEnter = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Enter' || event.repeat || event.isComposing || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('button, a, textarea, select, [role="button"]')) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onEnter);
    return () => document.removeEventListener('keydown', onEnter);
  }, [paidPhase, onClose]);

  function showPaid(bill: Bill, receipt: Receipt, already: boolean) {
    setState({ phase: 'paid', bill, receipt, already });
    if (!already && autoPrintEnabled()) print(<BillReceipt receipt={receipt} />);
  }

  // --- Submit -------------------------------------------------------------------------------------------
  function buildPending(overLimit: { request: boolean; note: string } | null): PendingPay {
    const payment: PaymentInput = paymentInput(parts, total, overLimit);
    const base =
      target.kind === 'CART'
        ? ({ ...owner, key: '', kind: 'PAY_AND_SEND', orderId: null, label: target.label, body: { ...target.orderBody, payment } } as const)
        : ({ ...owner, key: '', kind: 'PAY', orderId: target.orderId, label: target.label, body: payment } as const);
    const text = JSON.stringify(base.body);
    // 13.9: one key per cart + payment (or order + payment); any change → a new key.
    if (!keyRef.current || keyRef.current.body !== text) keyRef.current = { key: newIdempotencyKey(), body: text };
    return { ...base, key: keyRef.current.key };
  }

  async function submit(pending: PendingPay, { fromApprover = false }: { fromApprover?: boolean } = {}) {
    setSending(true);
    setError(null);
    setNotice(null);
    setFailure(null);
    savePendingSend(pending);
    try {
      if (pending.kind === 'PAY_AND_SEND') {
        const answer = await withTimeout(payAndSend(pending.body, pending.key));
        clearPendingSend();
        keyRef.current = null;
        onOrder(answer.order);
        onCartSent();
        if (answer.bill) showPaid(answer.bill, answer.receipt, false);
        else startWaiting(answer.order.id, answer.credit_request, answer.order.live_version);
      } else {
        const answer = await withTimeout(payOrder(pending.orderId, pending.body, pending.key));
        clearPendingSend();
        keyRef.current = null;
        onOrder(answer.order);
        if (answer.bill) {
          onWatch(pending.orderId, null, null);
          showPaid(answer.bill, answer.receipt, false);
        } else showRequestState(pending.orderId, answer.credit_request, answer.order.live_version);
      }
    } catch (failure) {
      if (retryable(failure)) {
        const message =
          failure instanceof ApiError && failure.code === 'TIMEOUT'
            ? failure.message
            : 'The payment did not reach the server (or its answer was lost). Retry sends the same payment again safely — it is never taken twice.';
        // Mahir 1.8 (S-4): the payment kept for Retry has no password; the retry asks for it again (409 below).
        setFailure({ message, pending: withoutApproverPassword(pending) });
        return;
      }
      // Mahir 1.8 (F-1): an approver refusal stays in the popup (same key; the kept send has no password).
      if (fromApprover && describeApproverError(failure) !== null) throw failure;
      // Mahir 1.8 (F-5): a retry (or a reload's) without the password: the popup opens with the same key.
      if (pending.kind === 'PAY_AND_SEND' && failure instanceof ApiError && failure.code === 'APPROVER_PASSWORD_REQUIRED' && pending.body.discount) {
        setApproverFor(withoutApproverPassword(pending));
        return;
      }
      clearPendingSend();
      keyRef.current = null;
      refused(failure, pending);
    } finally {
      setSending(false);
    }
  }

  function startWaiting(orderId: string, request: CreditRequest, version: string | null) {
    setTarget(current => (current.kind === 'CART' ? { kind: 'ORDER', orderId, label: current.label } : current));
    onWatch(orderId, request, version);
    setState({ phase: 'waiting', orderId, request, sinceVersion: version });
  }

  /** A 202 replay answers the request in its current state (MINOR-5). */
  function showRequestState(orderId: string, request: CreditRequest, version: string | null) {
    if (request.status === 'PENDING') startWaiting(orderId, request, version);
    else if (request.status === 'APPROVED') {
      onWatch(orderId, null, null);
      getOrderBill(orderId).then(
        answer => answer.bill && showPaid(answer.bill, answer.receipt, false),
        (failure: unknown) => setError(describePosError(failure)),
      );
    } else setState({ phase: 'rejected', orderId, request });
  }

  function refused(failure: unknown, pending: PendingPay) {
    if (!(failure instanceof ApiError)) {
      setError(describePosError(failure));
      return;
    }
    const details = failure.details ?? {};
    const code = failure.code;
    // 18.2 item 10: an unknown method id answers 400 VALIDATION_ERROR on the payment's path: the methods are read again.
    const paymentShape = code === 'VALIDATION_ERROR' && (failure.issues ?? []).some(issue => issue.path[0] === 'payment' || issue.path.includes('method_id') || issue.path[0] === 'parts');
    if (paymentShape) {
      onStartChanged();
      setError(describePosError(failure));
      return;
    }
    if (pending.kind === 'PAY_AND_SEND' && CART_ERRORS.has(code)) {
      onCartRefusal(failure);
      onClose();
      return;
    }
    switch (code) {
      case 'NO_OPEN_SHIFT':
      case 'SHIFT_COUNTER_MISMATCH':
        onStartChanged();
        setError(describePosError(failure));
        return;
      case 'BILL_TOTAL_CHANGED': {
        // 13.4: show the new total, keep the parts, a new key at the next Pay.
        const subtotal = typeof details.subtotal === 'string' ? details.subtotal : billNow?.subtotal;
        const nowSettings = details.bill_settings as BillSettings | undefined;
        const nowTwo = twoRates(nowSettings?.tax);
        if (nowSettings) setChangedSettings(nowSettings);
        // One rate until now: the parts stay, and one of them takes the rest from here on.
        if (nowTwo && !two) setPartsState(current => withRest(current));
        const newTotal = typeof details.total === 'string' ? details.total : null;
        if (subtotal && newTotal) {
          const tax = (details.tax as BillFigures['tax'] | undefined) ?? null;
          // POS-4 (19.2 item 5): the refusal carries the delivery charge now (another POS may have lowered it, PKQ-41).
          const charge = typeof details.delivery_charge === 'string' ? details.delivery_charge : undefined;
          const chargeMoved = charge !== undefined && billNow?.delivery_charge !== undefined && charge !== billNow.delivery_charge;
          const label = billNow?.delivery_label && chargeMoved && !billNow.delivery_label.includes('(changed)')
            ? billNow.delivery_label.replace(/^Delivery charge/, 'Delivery charge (changed)')
            : billNow?.delivery_label;
          const { cancelled_total: cancelledBefore, discount_total: discountBefore, ...kept } = billNow ?? {};
          // Two rates: the total is worked out here from these, so they are the server's as well.
          const taken = (now: unknown, before: Money | undefined) => (nowTwo && typeof now === 'string' ? now : (before ?? '0.00'));
          const [cancelled, discount] = [taken(details.cancelled_total, cancelledBefore), taken(details.discount_total, discountBefore)];
          setChangedFigures({
            ...kept, subtotal, tax, total: newTotal,
            ...(paisaOf(cancelled) > 0n ? { cancelled_total: cancelled } : {}),
            ...(paisaOf(discount) > 0n ? { discount_total: discount } : {}),
            ...(charge !== undefined ? { delivery_charge: charge } : {}),
            ...(label ? { delivery_label: label } : {}),
          });
        }
        onStartChanged();
        setError(describePosError(failure));
        return;
      }
      case 'CREDIT_LIMIT_EXCEEDED': {
        const customer = (details.customer as CustomerRow | undefined) ?? null;
        setState({
          phase: 'over-limit',
          customer,
          creditAmount: typeof details.credit_amount === 'string' ? details.credit_amount : '0.00',
          overBy: typeof details.over_by === 'string' ? details.over_by : '0.00',
          canRequest: details.can_request_approval === true && canCredit,
        });
        return;
      }
      case 'CREDIT_NOT_ALLOWED':
        // Credit-only (7.3): the order's customer stays; the message says why.
        if (!creditMode) setParts(current => current.map(part => (part.kind === 'CREDIT' ? { ...part, customer: null } : part)));
        setError(describePosError(failure));
        return;
      case 'REFERENCE_REQUIRED': {
        const index = typeof details.part_index === 'number' ? details.part_index : -1;
        const sent = pending.kind === 'PAY_AND_SEND' ? pending.body.payment.parts : pending.body.parts;
        const methodId = sent[index]?.method_id;
        const part = parts.find(entry => entry.methodId === methodId);
        if (part) setPartErrors({ [part.key]: `${part.name} needs a reference.` });
        setError(describePosError(failure));
        return;
      }
      case 'PAYMENT_METHOD_INACTIVE':
        onStartChanged();
        setError(describePosError(failure));
        return;
      case 'ORDER_ALREADY_PAID': {
        const bill = details.bill as Bill | undefined;
        if (bill && pending.kind === 'PAY') {
          onWatch(pending.orderId, null, null);
          getOrderBill(pending.orderId).then(
            answer => setState({ phase: 'paid', bill: answer.bill ?? bill, receipt: answer.receipt, already: true }),
            () => setError(describePosError(failure)),
          );
          return;
        }
        setError(describePosError(failure));
        return;
      }
      case 'CREDIT_APPROVAL_PENDING': {
        const request = details.credit_request as CreditRequest | undefined;
        if (request && pending.kind === 'PAY') {
          startWaiting(pending.orderId, request, liveRowOf(pending.orderId)?.live_version ?? null);
          return;
        }
        setError(describePosError(failure));
        return;
      }
      default:
        setError(describePosError(failure));
    }
  }

  function pay(overLimit: { request: boolean; note: string } | null = null) {
    if (sending || !figures) return;
    if (creditMode && (!creditCustomer || offered.length === 0)) return;
    if (!overLimit && !check.valid) return;
    const pending = buildPending(overLimit);
    // Mahir 1.8 (F-5): a Cashier's cart discount: the approver's password first, then the one call from the popup.
    if (props.counterApproval && pending.kind === 'PAY_AND_SEND' && pending.body.discount) {
      setApproverFor(pending);
      return;
    }
    void submit(pending);
  }

  /** Mahir 1.8 (F-1, F-5): the approver typed his user name and password: Pay & Send with `discount.approver`. */
  async function payApproved(credentials: ApproverCredentials) {
    if (!approverFor?.body.discount) return;
    const pending = { ...approverFor, body: { ...approverFor.body, discount: { ...approverFor.body.discount, approver: credentials } } };
    await submit(pending, { fromApprover: true });
    setApproverFor(null);
  }

  /** Pay by cash / card instead (the over-limit panel, the waiting and the rejected panels). */
  function cashInstead(orderId: string | null) {
    setError(null);
    if (orderId) {
      // A normal pay-later payment of the sent order; it cancels a pending request in its transaction (9.2 step 5).
      setTarget({ kind: 'ORDER', orderId, label: target.label });
      setChangedFigures(null);
      setState({ phase: 'loading' });
      return;
    }
    setParts(current => (creditMode ? current : withoutCredit(current, offered, total)));
    setState({ phase: 'form' });
  }

  async function withdraw(orderId: string, request: CreditRequest) {
    setSending(true);
    setError(null);
    try {
      await withdrawCreditRequest(request.id);
      onWatch(orderId, null, null);
      setNotice(`Request CR-${request.request_number} withdrawn. Take the payment now, or close and take it later.`);
      cashInstead(orderId);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'ALREADY_DECIDED') {
        const fresh = (failure.details?.credit_request as CreditRequest | undefined) ?? request;
        showRequestState(orderId, fresh, null);
        return;
      }
      setError(describePosError(failure));
    } finally {
      setSending(false);
    }
  }

  // --- Render ---------------------------------------------------------------------------------------
  const isCart = target.kind === 'CART';
  const payLabel = creditMode ? `${isCart ? 'Send (udhaar)' : 'Udhaar'} ${formatRs(total)}` : `Pay ${formatRs(total)}${isCart ? ' & Send' : ''}`;
  let title = isCart ? `Pay & Send · ${target.label}` : `Pay · ${target.label}`;
  let body: ReactNode;
  let footer: ReactNode = null;

  if (state.phase === 'loading') body = <p className="py-6 text-center text-[13.5px] text-ink-muted">Reading the bill…</p>;
  else if (state.phase === 'load-error') {
    body = (
      <p role="alert" className="text-[13.5px] text-danger-700">
        {state.message}
      </p>
    );
    footer = (
      <Button variant="secondary" onClick={onClose}>
        Close
      </Button>
    );
  } else if (state.phase === 'paid') {
    title = state.already ? 'Already paid' : 'Paid';
    body = <PaidPanel bill={state.bill} already={state.already} onTap={onClose} />;
    footer = (
      <>
        {!state.already && !autoPrintEnabled() ? (
          <Button variant="secondary" onClick={() => print(<BillReceipt receipt={state.receipt} />)}>
            Print receipt
          </Button>
        ) : null}
        <Button onClick={onClose}>Next customer</Button>
      </>
    );
  } else if (state.phase === 'waiting') {
    title = 'Waiting for approval';
    body = <WaitingPanel request={state.request} />;
    const { orderId, request } = state;
    footer = (
      <>
        <Button variant="secondary" onClick={() => void withdraw(orderId, request)} loading={sending}>
          Withdraw request
        </Button>
        {!creditMode ? (
          <Button variant="secondary" onClick={() => cashInstead(orderId)} disabled={sending}>
            Pay by cash / card instead
          </Button>
        ) : null}
        <Button onClick={onClose} disabled={sending}>
          Serve the next customer
        </Button>
      </>
    );
  } else if (state.phase === 'rejected') {
    title = state.request.status === 'REJECTED' ? 'Credit not approved' : 'Credit request closed';
    body = <RejectedPanel request={state.request} creditOnly={creditMode} />;
    const { orderId } = state;
    footer = (
      <>
        <Button variant="secondary" onClick={onClose}>
          Close (pay later)
        </Button>
        {creditMode ? (
          <Button onClick={() => cashInstead(orderId)}>Udhaar again</Button>
        ) : (
          <Button onClick={() => cashInstead(orderId)}>Take payment (cash / card)</Button>
        )}
      </>
    );
  } else if (state.phase === 'over-limit') {
    title = 'Over the credit limit';
    const over = state;
    body = (
      <OverLimitPanel
        customer={over.customer}
        overBy={over.overBy}
        canRequest={over.canRequest}
        creditOnly={creditMode}
        note={creditNote}
        onNote={setCreditNote}
      />
    );
    footer = (
      <>
        <Button variant="secondary" onClick={onClose} disabled={sending}>
          Cancel
        </Button>
        {!creditMode ? (
          <Button variant="secondary" onClick={() => cashInstead(null)} disabled={sending}>
            Pay by cash / card instead
          </Button>
        ) : null}
        {over.canRequest ? (
          <Button onClick={() => pay({ request: true, note: creditNote })} loading={sending} disabled={!noteLengthOk(creditNote)}>
            Ask for approval
          </Button>
        ) : null}
      </>
    );
  } else if (creditMode) {
    // Mahir 1.3 (7.3): the one Credit part of the whole bill, fixed.
    const part = parts[0];
    body = (
      <>
        <Figures figures={figures} />
        {offered.length === 0 ? (
          <p role="alert" className="text-[13px] text-warning-700">
            The Credit payment method is not switched on. An Owner or Manager sets it up under Billing setup.
          </p>
        ) : creditLoadError ? (
          <p role="alert" className="text-[13px] text-danger-700">
            {creditLoadError}
          </p>
        ) : !creditCustomer ? (
          <p className="py-2 text-[13.5px] text-ink-muted">Reading the customer…</p>
        ) : (
          <div className="flex flex-col gap-2 rounded-control border border-line p-3" data-testid="credit-only">
            <span className="text-[15px] font-bold text-ink">Udhaar (credit) · whole bill</span>
            <div className="flex flex-wrap items-center gap-2 text-[13.5px]" data-testid="credit-customer">
              <span className="font-semibold text-ink">
                {creditCustomer.name} · {creditCustomer.phone}
              </span>
              <span className="text-ink-secondary">{balanceText(creditCustomer)}</span>
              <span className="font-semibold text-ink">Available {formatRs(creditCustomer.available_credit)}</span>
            </div>
            {part && check.parts[0]?.overBy ? (
              <p className="rounded-control bg-warning-50 px-3 py-2 text-[13.5px] font-semibold text-warning-700" data-testid="over-limit-warning">
                Over the limit by {formatRs(check.parts[0].overBy)} — approval needed
              </p>
            ) : null}
          </div>
        )}
      </>
    );
    footer = (
      <div className="flex w-full flex-wrap items-center justify-end gap-2">
        <span className="mr-auto">
          <Checkbox
            label="Print receipt after payment"
            checked={autoPrint}
            onChange={checked => {
              setAutoPrint(checked);
              setAutoPrintState(checked);
            }}
          />
        </span>
        <Button variant="secondary" onClick={onClose} disabled={sending}>
          Cancel
        </Button>
        <Button
          onClick={() => pay()}
          loading={sending && !failure}
          disabled={!check.valid || failure !== null || !creditCustomer || offered.length === 0}
          className="min-h-11 px-5 text-[15px]!"
          aria-keyshortcuts="Enter"
        >
          {payLabel}
        </Button>
      </div>
    );
  } else if (bankMode) {
    // Mahir 1.9 (F-2): the compact Pay in Bank body; everything after `pay()` is the Pay & Send flow above.
    title = BANK_TEXT.payInBank;
    body = <BankForm figures={figures} parts={parts} offered={offered} total={total} two={two} partErrors={partErrors} onParts={setParts} />;
    footer = (
      <div className="flex w-full flex-wrap items-center justify-end gap-2">
        <span className="mr-auto">
          <Checkbox
            label="Print receipt after payment"
            checked={autoPrint}
            onChange={checked => {
              setAutoPrint(checked);
              setAutoPrintState(checked);
            }}
          />
        </span>
        <Button variant="secondary" onClick={onClose} disabled={sending}>
          {BANK_TEXT.cancel}
        </Button>
        <Button
          onClick={() => pay()}
          loading={sending && !failure}
          disabled={!check.valid || failure !== null}
          className="min-h-11 px-5 text-[15px]!"
          aria-keyshortcuts="Enter"
        >
          {BANK_TEXT.confirm}
        </Button>
      </div>
    );
  } else {
    body = (
      <PlanForm
        figures={figures}
        parts={parts}
        check={check}
        partErrors={partErrors}
        offered={offered}
        total={total}
        two={two}
        adding={adding}
        onAdding={setAdding}
        onParts={setParts}
        focusPay={quick}
      />
    );
    footer = (
      <div className="flex w-full flex-wrap items-center justify-end gap-2">
        <span className="mr-auto">
          <Checkbox
            label="Print receipt after payment"
            checked={autoPrint}
            onChange={checked => {
              setAutoPrint(checked);
              setAutoPrintState(checked);
            }}
          />
        </span>
        <Button variant="secondary" onClick={onClose} disabled={sending}>
          Cancel
        </Button>
        <Button
          onClick={() => pay()}
          loading={sending && !failure}
          disabled={!check.valid || failure !== null}
          className="min-h-11 px-5 text-[15px]!"
          aria-keyshortcuts="Enter"
          // Mahir 1.7 (F-6): Cash & Send opens with the focus here, so Enter confirms.
          data-autofocus={quick ? '' : undefined}
        >
          {payLabel}
        </Button>
      </div>
    );
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || state.phase !== 'form') return;
    const element = event.target as HTMLElement;
    if (element.tagName === 'TEXTAREA' || element.tagName === 'BUTTON' || element.dataset.enter === 'pick') return;
    event.preventDefault();
    pay();
  };

  return (
    <>
      <Modal open size="medium" title={title} onClose={onClose} dismissible={!sending && !approverFor} footer={footer}>
        <div className="flex flex-col gap-3" onKeyDown={onKeyDown} data-testid="pay-dialog" data-phase={state.phase}>
          {notice ? (
            <p role="status" className="rounded-control bg-info-50 px-3 py-2 text-[13px] font-medium text-info-700">
              {notice}
            </p>
          ) : null}
          {body}
          {failure ? (
            <div role="alert" className="flex flex-col gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-[13px] text-danger-700">
              <span>{failure.message}</span>
              <Button variant="danger" onClick={() => void submit(failure.pending)} loading={sending}>
                Retry
              </Button>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700" data-testid="pay-error">
              {error}
            </p>
          ) : null}
          {state.phase === 'form' && !check.valid && check.blocked ? (
            <p className="text-[12.5px] font-medium text-warning-700" data-testid="pay-blocked">
              {check.blocked}
            </p>
          ) : null}
        </div>
      </Modal>
      {approverFor?.body.discount ? (
        <ApproverDialog
          summary={{ ...(props.counterApproval ?? cartDiscountSummary(approverFor.body.discount, null)), newTotal: total }}
          initialUsername={approverFor.body.discount.approver?.username ?? ''}
          onSubmit={payApproved}
          onClose={() => {
            // Nothing was written with this key (no answer stored before the password): the kept payment goes.
            clearPendingSend();
            setApproverFor(null);
          }}
        />
      ) : null}
    </>
  );
}

/** 6.1: a free text has 3 … 200 characters, or none. */
const NOTE_MIN = 3;
function noteLengthOk(note: string): boolean {
  const length = note.trim().length;
  return length === 0 || (length >= NOTE_MIN && length <= CREDIT_NOTE_MAX);
}

/** Mahir 11.3: with two rates the one part of a whole-bill plan follows the total, whatever its method. */
function following(two: TwoRates | null, parts: PartDraft[]): PartDraft[] {
  return two ? parts.map(part => ({ ...part, auto: true })) : parts;
}

function kindOrder(method: PaymentMethod): number {
  return method.kind === 'CASH' ? 0 : method.kind === 'CREDIT' ? 2 : 1;
}

function Figures({ figures, aside = null }: { figures: BillFigures | null; /** UI Counter 4: a box beside the total (change due, or what remains). */ aside?: ReactNode }) {
  if (!figures) return null;
  const taxes = figures.tax ? taxLineTexts(figures.tax, figures.tax_lines) : [];
  return (
    <div className="flex items-stretch gap-2">
    <div className="flex min-w-0 flex-1 flex-col justify-center rounded-control border border-line bg-canvas-muted px-4 py-2" data-testid="pay-figures">
      {figures.tax || figures.delivery_label || figures.cancelled_total || figures.discount_total ? (
        <p className="flex justify-between text-[13.5px] text-ink-secondary">
          <span>Subtotal</span>
          <span className="tabular-nums">{formatMoney(figures.subtotal)}</span>
        </p>
      ) : null}
      {figures.delivery_label ? (
        <p className="flex justify-between text-[13.5px] text-ink-secondary" data-testid="pay-delivery">
          <span>{figures.delivery_label}</span>
          <span className="tabular-nums">{formatMoney(figures.delivery_charge ?? '0.00')}</span>
        </p>
      ) : null}
      {figures.cancelled_total ? (
        <p className="flex justify-between text-[13.5px] text-ink-secondary" data-testid="pay-cancelled">
          <span>Cancelled items</span>
          <span className="tabular-nums">−{formatMoney(figures.cancelled_total)}</span>
        </p>
      ) : null}
      {figures.discount_total ? (
        <p className="flex justify-between text-[13.5px] text-ink-secondary" data-testid="pay-discount">
          <span>Discount</span>
          <span className="tabular-nums">−{formatMoney(figures.discount_total)}</span>
        </p>
      ) : null}
      {figures.tax?.mode === 'EXCLUSIVE'
        ? taxes.map(tax => (
            <p key={tax.label} className="flex justify-between text-[13.5px] text-ink-secondary" data-testid="pay-tax">
              <span>{tax.label}</span>
              <span className="tabular-nums">{tax.amount}</span>
            </p>
          ))
        : null}
      <p className="flex items-baseline justify-between gap-3 text-[26px] font-extrabold text-ink">
        <span className="text-[14px]">TOTAL</span>
        <span className="tabular-nums" data-testid="pay-total">
          {formatRs(figures.total)}
        </span>
      </p>
      {figures.tax?.mode === 'INCLUSIVE'
        ? taxes.map(tax => (
            <p key={tax.label} className="flex justify-between text-[12.5px] text-ink-secondary" data-testid="pay-tax">
              <span>{tax.label}</span>
              <span className="tabular-nums">{tax.amount}</span>
            </p>
          ))
        : null}
    </div>
    {aside}
    </div>
  );
}

function PlanForm({
  figures,
  parts,
  check,
  partErrors,
  offered,
  total,
  two,
  adding,
  onAdding,
  onParts,
  focusPay = false,
}: {
  figures: BillFigures | null;
  parts: PartDraft[];
  check: ReturnType<typeof checkPlan>;
  partErrors: Record<string, string>;
  offered: PaymentMethod[];
  total: Money;
  /** Mahir 11.3: two tax rates in force, else null. */
  two: TwoRates | null;
  adding: boolean;
  onAdding: (adding: boolean) => void;
  onParts: (update: (current: PartDraft[]) => PartDraft[]) => void;
  /** Mahir 1.7 (F-6): the Pay button takes the first focus (Cash & Send), not the amount given. */
  focusPay?: boolean;
}) {
  const single = parts.length === 1 ? parts[0] : undefined;
  const update = (key: string, change: Partial<PartDraft>) =>
    onParts(current => (two && change.amount !== undefined ? typeAmount(two, current, key, change.amount) : current.map(part => (part.key === key ? { ...part, ...change } : part))));
  const addable = offered.filter(method => canAdd(parts, method));
  const owes = paisaOf(total) > 0n;
  const remaining = (
    <span className={`tabular-nums ${check.remaining === 0n ? 'text-success-700' : 'text-warning-700'}`} data-testid="pay-remaining">
      {check.remaining >= 0n ? `Remaining ${formatRs(check.remaining)}` : `Over by ${formatRs(-check.remaining)}`}
    </span>
  );
  // UI Counter 4: beside the total stands the change to give back; with none, what still remains (or is over).
  const ASIDE = 'flex min-w-0 flex-1 items-center justify-center rounded-control px-4 py-2 text-center text-[22px] font-extrabold';
  const aside = !owes ? null : check.change > 0n ? (
    <p className={`${ASIDE} bg-success-50 text-success-700`} data-testid="change-due" role="status">
      Change due {formatRs(check.change)}
    </p>
  ) : (
    <p className={`${ASIDE} bg-canvas-muted`}>{remaining}</p>
  );
  return (
    <>
      <Figures figures={figures} aside={aside} />
      {owes ? (
        <>
          <div role="group" aria-label="Pay by" className="grid grid-cols-[repeat(auto-fit,minmax(104px,1fr))] gap-1.5">
            {offered.map(method => (
              <button
                key={method.id}
                type="button"
                aria-pressed={single?.methodId === method.id}
                onClick={() => onParts(() => following(two, singleMethodPlan(method, two ? wholeBill(two, method) : total)))}
                className={`pos-3d min-h-10 rounded-control border px-1 text-[13px] leading-tight font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                  single?.methodId === method.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
                }`}
              >
                {method.name}
              </button>
            ))}
          </div>
          {offered.length === 0 ? (
            <p role="alert" className="text-[13px] text-warning-700">
              No payment method is switched on. An Owner or Manager sets them up under Billing setup.
            </p>
          ) : null}
          <ul className="flex flex-col gap-2" aria-label="Payment parts">
            {parts.map((part, index) => (
              <PartRow
                key={part.key}
                part={part}
                check={check.parts[index]!}
                serverProblem={partErrors[part.key] ?? null}
                removable={parts.length > 1}
                first={index === 0 && !focusPay}
                onChange={change => update(part.key, change)}
                onRemove={() =>
                  onParts(current => {
                    const left = current.filter(entry => entry.key !== part.key);
                    // The cash part takes the rest again when another part goes.
                    return two ? withRest(left) : left.map(entry => (entry.kind === 'CASH' ? { ...entry, auto: true } : entry));
                  })
                }
              />
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            {adding ? (
              <div role="group" aria-label="Add method" className="flex flex-wrap gap-2">
                {addable.map(method => (
                  <Button
                    key={method.id}
                    variant="secondary"
                    onClick={() => {
                      onParts(current => (two ? addPartTwoRates(two, current, method) : addPart(current, method, total)));
                      onAdding(false);
                    }}
                    className="min-h-9"
                  >
                    {method.name}
                  </Button>
                ))}
                <Button variant="ghost" onClick={() => onAdding(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <Button variant="secondary" onClick={() => onAdding(true)} disabled={addable.length === 0} className="min-h-9">
                + Add method
              </Button>
            )}
            {/* With change due beside the total, what remains stays on this row. */}
            {check.change > 0n ? <span className="ml-auto text-[15px] font-bold">{remaining}</span> : null}
          </div>
        </>
      ) : (
        <p className="text-[13.5px] text-ink-secondary">Nothing to pay: the total is 0.</p>
      )}
    </>
  );
}

/** Mahir 1.9 (F-2): "Bank chunein" tiles (name + "A/c …1234") and the transaction / reference number. */
function BankForm({
  figures,
  parts,
  offered,
  total,
  two,
  partErrors,
  onParts,
}: {
  figures: BillFigures | null;
  parts: PartDraft[];
  offered: PaymentMethod[];
  total: Money;
  two: TwoRates | null;
  partErrors: Record<string, string>;
  onParts: (update: (current: PartDraft[]) => PartDraft[]) => void;
}) {
  const part = parts[0];
  const problem = part ? (partErrors[part.key] ?? null) : null;
  return (
    <>
      <Figures figures={figures} />
      {offered.length === 0 ? (
        <p role="alert" className="text-[13px] text-warning-700" data-testid="bank-none">
          {BANK_TEXT.bankOff}
        </p>
      ) : (
        <>
          <span className="text-[14px] font-semibold text-ink" id="bank-choose">
            {BANK_TEXT.chooseBank}
          </span>
          <div role="group" aria-labelledby="bank-choose" className="grid grid-cols-2 gap-2">
            {offered.map(method => {
              const chosen = part?.methodId === method.id;
              const account = maskedAccount(method.account_last4);
              return (
                <button
                  key={method.id}
                  type="button"
                  aria-pressed={chosen}
                  onClick={() => onParts(() => following(two, bankPlan(two ? wholeBill(two, method) : total, method)))}
                  className={`flex min-h-12 flex-col items-start justify-center rounded-control border px-3 py-1.5 text-left text-[14px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                    chosen ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
                  }`}
                >
                  <span>{method.name}</span>
                  {account ? <span className="text-[11.5px] font-medium opacity-80">{account}</span> : null}
                </button>
              );
            })}
          </div>
          {part ? (
            <label className="flex flex-col gap-1 text-[13px] font-semibold text-ink">
              <span>
                {BANK_TEXT.reference}
                {part.referenceRequired ? (
                  <span className="ml-0.5 text-danger-600" data-testid="reference-required">
                    *
                  </span>
                ) : (
                  ' (optional)'
                )}
              </span>
              <input
                value={part.reference}
                placeholder={BANK_TEXT.referencePlaceholder}
                maxLength={REFERENCE_MAX + 5}
                required={part.referenceRequired}
                aria-required={part.referenceRequired}
                aria-invalid={problem ? true : undefined}
                autoFocus
                data-autofocus=""
                autoComplete="off"
                onChange={event => {
                  const reference = event.target.value;
                  onParts(current => current.map(entry => (entry.key === part.key ? { ...entry, reference } : entry)));
                }}
                className={`h-12 w-full rounded-control border px-3 text-[15px] font-semibold text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                  problem ? 'border-danger-600' : 'border-line-strong'
                }`}
              />
              {problem ? <span className="font-medium text-danger-600">{problem}</span> : null}
            </label>
          ) : null}
        </>
      )}
    </>
  );
}

function PartRow({
  part,
  check,
  serverProblem,
  removable,
  first,
  onChange,
  onRemove,
}: {
  part: PartDraft;
  check: ReturnType<typeof checkPlan>['parts'][number];
  serverProblem: string | null;
  removable: boolean;
  first: boolean;
  onChange: (change: Partial<PartDraft>) => void;
  onRemove: () => void;
}) {
  const amountValue = part.auto ? (check.amount !== null ? formatPlain(check.amount) : '') : part.amount;
  const problem = serverProblem ?? (part.tendered.trim() !== '' || part.kind !== 'CASH' || part.auto === false ? check.problem : null);
  const quickRow = part.kind === 'CASH' && check.amount !== null && check.amount > 0n;
  const changeLine = check.change !== null && check.change > 0n ? <p className="text-[13px] font-semibold text-success-700">Change {formatRs(check.change)}</p> : null;
  const field =
    'h-10 w-full rounded-control border px-3 text-[17px] font-semibold tabular-nums text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';
  return (
    <li className="flex flex-col gap-1.5 rounded-control border border-line px-3 py-2" data-testid={`pay-part-${part.kind}`}>
      <div className="flex items-center gap-2">
        <span className="text-[15px] font-bold text-ink">{part.name}</span>
        {part.auto ? <span className="text-[12px] text-ink-muted">(takes the rest)</span> : null}
        {removable ? (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${part.name}`}
            className="ml-auto flex h-7 w-7 items-center justify-center rounded-control text-ink-muted hover:bg-canvas-hover hover:text-danger-600"
          >
            <XIcon className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
          {part.name} amount
          <input
            inputMode="decimal"
            value={amountValue}
            onChange={event => onChange({ amount: event.target.value, auto: false })}
            className={`${field} border-line-strong`}
          />
        </label>
        {part.kind === 'CASH' ? (
          <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
            Amount given
            <input
              inputMode="decimal"
              value={part.tendered}
              // The cashier types the note the customer gave (13.4: focused; numeric keypad on touch).
              autoFocus={first}
              // QA MINOR-1 (21): the Modal focuses it right after showModal(); autoFocus covers a part added later.
              data-autofocus={first ? '' : undefined}
              onChange={event => onChange({ tendered: event.target.value })}
              className={`${field} ${problem && part.tendered.trim() !== '' ? 'border-danger-600' : 'border-line-strong'}`}
            />
          </label>
        ) : null}
        {part.kind === 'CARD' || part.kind === 'ONLINE' || part.kind === 'BANK' ? (
          <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
            <span>
              Reference{part.referenceRequired ? <span className="ml-0.5 text-danger-600" data-testid="reference-required">*</span> : ' (optional)'}
            </span>
            <input
              value={part.reference}
              maxLength={REFERENCE_MAX + 5}
              required={part.referenceRequired}
              aria-required={part.referenceRequired}
              onChange={event => onChange({ reference: event.target.value })}
              className={`${field} text-[15px]! border-line-strong`}
            />
          </label>
        ) : null}
      </div>
      {part.kind === 'CASH' && check.amount !== null && check.amount > 0n ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <div role="group" aria-label="Quick amounts" className="flex flex-wrap gap-1.5">
            {quickTenders(check.amount).map((value, index) => (
              <Button key={String(value)} variant="secondary" size="sm" className="pos-3d min-h-8" onClick={() => onChange({ tendered: formatPlain(value) })}>
                {index === 0 ? 'Exact' : formatRs(value)}
              </Button>
            ))}
          </div>
          {/* UI Counter 4: this part's change sits on the quick amounts' row. */}
          {changeLine ? <span className="ml-auto">{changeLine}</span> : null}
        </div>
      ) : null}
      {part.kind === 'CREDIT' ? (
        part.customer ? (
          <div className="flex flex-wrap items-center gap-2 text-[13.5px]" data-testid="credit-customer">
            <span className="font-semibold text-ink">
              {part.customer.name} · {part.customer.phone}
            </span>
            <span className="text-ink-secondary">{balanceText(part.customer)}</span>
            <span className="font-semibold text-ink">Available {formatRs(part.customer.available_credit)}</span>
            <Button size="xs" variant="ghost" onClick={() => onChange({ customer: null })}>
              Change
            </Button>
          </div>
        ) : (
          <CustomerPicker autoFocus onPick={customer => onChange({ customer })} />
        )
      ) : null}
      {check.overBy !== null && check.overBy > 0n ? (
        <p className="rounded-control bg-warning-50 px-3 py-2 text-[13.5px] font-semibold text-warning-700" data-testid="over-limit-warning">
          Over the limit by {formatRs(check.overBy)} — approval needed
        </p>
      ) : null}
      {quickRow ? null : changeLine}
      {problem ? (
        <p className="text-[12.5px] font-medium text-danger-700" data-testid="part-problem">
          {problem}
        </p>
      ) : null}
    </li>
  );
}

function PaidPanel({ bill, already, onTap }: { bill: Bill; already: boolean; onTap: () => void }) {
  // Mahir 1.4 (F-9): the token when the order has one (a dine-in order without a table has one too); the bill carries no table.
  const handle = bill.token_no !== null ? orderHandle({ order_type: bill.order_type, token_no: bill.token_no, table_name: null }) : null;
  const change = paisaOf(bill.change_due);
  return (
    <button type="button" onClick={onTap} className="flex w-full flex-col items-center gap-2 rounded-control bg-success-50 px-4 py-6 text-center" data-testid="pay-result">
      <span className="text-[16px] font-bold text-success-700">
        {already ? 'Already paid' : 'Paid'} · Bill {billNumberText(bill)}
        {handle ? ` · ${handle}` : ''}
      </span>
      {!already && change > 0n ? (
        <span className="text-[36px] font-extrabold leading-tight text-success-700" data-testid="give-change">
          Give change {formatRs(change)}
        </span>
      ) : (
        <span className="text-[22px] font-extrabold text-success-700">{already ? formatRs(bill.total) : 'No change'}</span>
      )}
      {bill.approved_by_name ? <span className="text-[13px] text-success-700">Credit approved by {bill.approved_by_name}</span> : null}
    </button>
  );
}

function cashPartOf(request: CreditRequest): bigint {
  return request.parts.filter(part => part.method_kind === 'CASH').reduce((sum, part) => sum + paisaOf(part.amount), 0n);
}

function WaitingPanel({ request }: { request: CreditRequest }) {
  const cash = cashPartOf(request);
  return (
    <div className="flex flex-col gap-3" data-testid="waiting-panel">
      <p className="flex items-center gap-2 rounded-control bg-warning-50 px-4 py-3 text-[16px] font-bold text-warning-700" role="status">
        <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-warning-600" aria-hidden="true" />
        Waiting for approval — CR-{request.request_number} ({request.customer.name}, {formatRs(request.credit_amount)})
      </p>
      <p className="text-[13.5px] text-ink-secondary">
        Over the limit by {formatRs(request.over_by)} · limit {formatRs(request.credit_limit)} ·{' '}
        {paisaOf(request.advance_before) > 0n ? `advance ${formatRs(request.advance_before)}` : `outstanding ${formatRs(request.outstanding_before)}`}. An Owner or Manager decides on
        their phone or in the ERP.
      </p>
      {cash > 0n ? (
        <p className="rounded-control border-2 border-warning-600 px-3 py-2 text-[15px] font-bold text-warning-700" data-testid="cash-aside">
          Keep the customer's cash {formatRs(cash)} aside — give it back if rejected
        </p>
      ) : null}
      <p className="text-[13.5px] font-semibold text-ink">The kitchen has the order. You can serve the next customer meanwhile.</p>
    </div>
  );
}

function RejectedPanel({ request, creditOnly }: { request: CreditRequest; creditOnly: boolean }) {
  const cash = cashPartOf(request);
  let text: string;
  if (request.status === 'REJECTED') text = `Not approved${request.decided_by_name ? ` by ${request.decided_by_name}` : ''}${request.decision_note ? `: ${request.decision_note}` : ''}`;
  else if (request.cancel_reason === 'WITHDRAWN') text = `Request CR-${request.request_number} was withdrawn.`;
  else text = `Request CR-${request.request_number} was closed.`;
  return (
    <div className="flex flex-col gap-3" data-testid="rejected-panel">
      <p role="alert" className="rounded-control bg-danger-50 px-4 py-3 text-[16px] font-bold text-danger-700">
        {text}
      </p>
      <p className="text-[13.5px] text-ink-secondary">
        {creditOnly
          ? 'The order is not paid. A Market Delivery bill goes to the customer\'s credit only: ask again later (for example after the limit is raised), or cancel the order.'
          : 'The order is not paid. Take cash or card now (PKQ-35), or later from the Unpaid list.'}
      </p>
      {cash > 0n ? (
        <p className="rounded-control border-2 border-warning-600 px-3 py-2 text-[15px] font-bold text-warning-700" data-testid="cash-give-back">
          Give back {formatRs(cash)} or take it as the payment
        </p>
      ) : null}
    </div>
  );
}

function OverLimitPanel({
  customer,
  overBy,
  canRequest,
  creditOnly,
  note,
  onNote,
}: {
  customer: CustomerRow | null;
  overBy: Money;
  canRequest: boolean;
  creditOnly: boolean;
  note: string;
  onNote: (note: string) => void;
}) {
  const balance = customer
    ? paisaOf(customer.advance) > 0n
      ? `advance ${formatRs(customer.advance)}, limit ${formatRs(customer.credit_limit)}`
      : `outstanding ${formatRs(customer.outstanding)}, limit ${formatRs(customer.credit_limit)}`
    : null;
  return (
    <div className="flex flex-col gap-3" data-testid="over-limit-panel">
      <p role="alert" className="rounded-control bg-warning-50 px-4 py-3 text-[16px] font-bold text-warning-700">
        Over the limit by {formatRs(overBy)}
        {balance ? ` (${balance})` : ''}
      </p>
      {customer ? <p className="text-[13.5px] text-ink">{customer.name} · {customer.phone}</p> : null}
      {canRequest ? (
        <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
          Note for the approver (optional)
          <textarea
            value={note}
            rows={2}
            maxLength={CREDIT_NOTE_MAX + 20}
            onChange={event => onNote(event.target.value)}
            className="rounded-control border border-line-strong px-3 py-2 text-[13.5px] font-normal text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
          />
          {!noteLengthOk(note) ? <span className="text-danger-600">A note has {NOTE_MIN} to {CREDIT_NOTE_MAX} characters (or none).</span> : null}
        </label>
      ) : (
        <p className="text-[13.5px] text-ink-secondary">{creditOnly ? 'You cannot ask for an approval.' : 'You cannot ask for an approval. Take cash or card instead.'}</p>
      )}
      <p className="text-[13px] text-ink-secondary">
        Ask for approval sends the order to the kitchen now; the payment waits for an Owner or Manager.
      </p>
    </div>
  );
}
