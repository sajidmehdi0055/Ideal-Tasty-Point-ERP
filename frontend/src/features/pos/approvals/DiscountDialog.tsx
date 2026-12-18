import { useRef, useState, type ReactNode } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { giveDiscount, getOrder, removeDiscount } from '../api';
import { APPROVER_TEXT, describeApproverError, describePosError } from '../messages';
import { computeBill, formatMoney, formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import type { ApprovalRequest, BillSettings, Discount, DiscountInput, Money, PosOrder } from '../types';
import { ApproverFields } from './ApproverFields';
import { useApproverEntry } from './use-approver-entry';
import { activeDiscount, discountableLine, discountPaisa, lineValueLeftPaisa, previewDiscount, type DiscountKind, type DiscountPreview } from './discount-math';
import { BeforeAfter, DISCOUNT_REASON_CHIPS, newestPrint, PrintedBillBanner, PrintedBillConfirm, printOf, ReasonField, reasonError, useActionKey, type UnpaidPrint } from './parts';

/** 14.2 quick buttons: 5 % · 10 % · 15 % · 100 % ("Free"). */
const QUICK = [
  { label: '5 %', value: '5' },
  { label: '10 %', value: '10' },
  { label: '15 %', value: '15' },
  { label: 'Free (100 %)', value: '100' },
] as const;

export type DiscountOutcome =
  | { kind: 'GIVEN'; order: PosOrder; discount: Discount }
  | { kind: 'ASKED'; order: PosOrder; request: ApprovalRequest };

/**
 * The cart's order discount (5.2): written with the order by Send / Pay & Send. Mahir 1.8 (D-3, F-2): `SELF` = given
 * by a holder of `pos.discount.approve`; `COUNTER` = a Cashier's, "Manager approval needed": an Owner / Manager types
 * his password in the popup at Send, Send & Print, Pay & Send or Cash & Send.
 */
export interface CartDiscount {
  kind: DiscountKind;
  value: Money;
  reason: string;
  expected_amount: Money;
  approval: 'SELF' | 'COUNTER';
}

/**
 * The discount dialog (docs/engineering/pos-5-contract.md 14.2): target "Whole order" or one item / deal line
 * (deal parts not offered), % / Rs, quick 5 · 10 · 15 · 100 % ("Free"), the live "Discount Rs 255 · New total
 * Rs 2,295" from discount-math, a reason (chips). "Give discount" for a holder of `pos.discount.approve`,
 * "Ask for approval" otherwise (`start.can.discount`); `expected_amount` is what the screen showed.
 * `DISCOUNT_CHANGED` re-reads the order; `DISCOUNT_EXISTS` offers "Remove the current discount";
 * `UNPAID_BILL_PRINTED` (a direct discount after an unpaid-bill print, M-3) asks to confirm and resends with
 * `printed_bill_ack`. In the cart (direct holders) it only returns the order discount, sent with the order.
 *
 * Mahir 1.8 (mahir-1.8-discount-popup-contract.md 2 D-2, D-5, D-6, 9 F-2; owner-approved "Discount" popup): on a
 * sent order a Cashier (`REQUEST`) also sees "Manager / Owner ki manzoori" (user name + password) with two
 * buttons: "Request bhejein" (the remote approval request, unchanged) and "Manager se pakka" (the same call with
 * `approver`: given at once, approved at the counter). The password is cleared after every try and never kept
 * elsewhere (S-4); a refusal (403 / 423 / 429) stays in the popup. A known unpaid-bill print shows the banner
 * and the call carries `printed_bill_ack`; a print in between (409) shows it and asks for the password again.
 */
export function DiscountDialog(
  props:
    | {
        order: PosOrder;
        mode: 'DIRECT' | 'REQUEST';
        initialLineId?: string | null;
        /** "Ask again" after STALE / REJECTED: the values asked before (14.6). */
        initial?: DiscountInput | null;
        knownPrint?: UnpaidPrint | null;
        onDone: (outcome: DiscountOutcome) => void;
        onClose: () => void;
        cart?: undefined;
      }
    | {
        cart: {
          subtotal: Money;
          deliveryCharge: Money;
          settings: Pick<BillSettings, 'tax'> | null;
          current: CartDiscount | null;
          /** Mahir 1.8 (D-3): `COUNTER` for a Cashier (`REQUEST`): the discount waits for the popup at Send / Pay. */
          approval: 'SELF' | 'COUNTER';
          onApply: (discount: CartDiscount | null) => void;
        };
        onClose: () => void;
        order?: undefined;
      },
) {
  const cart = props.cart;
  const [order, setOrder] = useState<PosOrder | null>(props.order ?? null);
  const asked = props.order ? (props.initial ?? null) : (cart?.current ?? null);
  const [lineId, setLineId] = useState<string | null>(props.order ? (props.initial?.line_id ?? props.initialLineId ?? null) : null);
  const [kind, setKind] = useState<DiscountKind>(asked?.kind ?? 'PERCENT');
  const [value, setValue] = useState(asked ? formatMoney(asked.value).replace(/,/g, '') : '');
  const [reason, setReason] = useState(asked?.reason ?? '');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmPrint, setConfirmPrint] = useState<UnpaidPrint | null>(null);
  const [existing, setExisting] = useState<Discount | null>(null);
  const [printSince, setPrintSince] = useState<UnpaidPrint | null>(null);
  /** Double-submit guard: a second press before React re-renders the disabled buttons sends nothing. */
  const busy = useRef(false);
  // Mahir 1.8: the approver's user name and password (only in these fields; the password is cleared after every try).
  const approver = useApproverEntry({ guard: busy });
  const [removeReason, setRemoveReason] = useState('');
  const keyFor = useActionKey();
  const direct = cart ? true : props.mode === 'DIRECT';
  const knownPrint = props.order ? newestPrint(newestPrint(props.knownPrint, props.order.unpaid_bill_printed), printSince) : null;
  /** Mahir 1.8 D-2: a Cashier on a sent order may have the discount approved at the counter. */
  const counter = !cart && !direct;

  const valuePaisa = parseAmount(value);
  const preview: DiscountPreview = order
    ? previewDiscount(order, lineId, kind, valuePaisa)
    : cartPreview(cart!.subtotal, cart!.deliveryCharge, cart!.settings, kind, valuePaisa);
  const valueProblem =
    value.trim() === ''
      ? touched
        ? 'Enter the discount.'
        : null
      : valuePaisa === null || valuePaisa <= 0n
        ? 'Enter an amount like 100 or a percent like 10.'
        : kind === 'PERCENT' && valuePaisa > 10_000n
          ? 'A percent discount is at most 100 %.'
          : kind === 'AMOUNT' && valuePaisa > paisaOf(preview.base)
            ? `Not more than ${formatRs(preview.base)} (what is left).`
            : null;
  const before = order ? order.figures.bill_total : computeBill(cart!.subtotal, cart!.settings, cart!.deliveryCharge).total;

  async function refresh() {
    if (!order) return;
    try {
      setOrder(await getOrder(order.id));
    } catch {
      // the message already says what happened; the figures stay
    }
  }

  async function submit(ack = false) {
    setTouched(true);
    if (valuePaisa === null || valueProblem || reasonError(reason) || (order && preview.problem)) return;
    const body = { kind, value: fromPaisa(valuePaisa), reason: reason.trim(), expected_amount: preview.amount };
    if (cart) {
      cart.onApply({ ...body, approval: cart.approval });
      return;
    }
    if (!order || !props.order) return;
    if (direct && !ack && knownPrint) {
      setConfirmPrint(knownPrint);
      return;
    }
    const input: DiscountInput = { line_id: lineId, ...body, ...(ack ? { printed_bill_ack: true } : {}) };
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setProblem(null);
    try {
      const answer = await giveDiscount(order.id, input, keyFor(input));
      setConfirmPrint(null);
      if (answer.discount) props.onDone({ kind: 'GIVEN', order: answer.order, discount: answer.discount });
      else props.onDone({ kind: 'ASKED', order: answer.order, request: answer.approval_request });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      const details = error instanceof ApiError ? error.details : undefined;
      if (code === 'UNPAID_BILL_PRINTED' && printOf(details)) {
        setConfirmPrint(printOf(details));
        return;
      }
      setConfirmPrint(null);
      if (code === 'DISCOUNT_EXISTS' && details && typeof details.discount === 'object' && details.discount !== null) setExisting(details.discount as Discount);
      if (code === 'DISCOUNT_CHANGED' || code === 'DISCOUNT_EXISTS' || code === 'DISCOUNT_TOO_LARGE' || code === 'NOTHING_TO_DISCOUNT') void refresh();
      setProblem(describePosError(error));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  /** Mahir 1.8 "Manager se pakka": the discount with the approver's user name and password, in one call. */
  async function approveAtCounter() {
    setTouched(true);
    if (busy.current || !order || !props.order || valuePaisa === null || valueProblem || reasonError(reason) || preview.problem) return;
    // D-6: the banner is on screen, so the approver confirms the printed bill with his password.
    const input: DiscountInput = {
      line_id: lineId, kind, value: fromPaisa(valuePaisa), reason: reason.trim(), expected_amount: preview.amount, ...(knownPrint ? { printed_bill_ack: true } : {}),
    };
    // The key is taken over the body without the approver: a retry after a refusal keeps it (the server hashes without the password).
    const key = keyFor(input);
    const onDone = props.onDone;
    await approver.attempt(async credentials => {
      setSaving(true);
      setProblem(null);
      try {
        const answer = await giveDiscount(order.id, { ...input, approver: credentials }, key);
        if (answer.discount) onDone({ kind: 'GIVEN', order: answer.order, discount: answer.discount });
        else onDone({ kind: 'ASKED', order: answer.order, request: answer.approval_request });
      } catch (error) {
        if (describeApproverError(error) !== null) throw error;
        const code = error instanceof ApiError ? error.code : '';
        const details = error instanceof ApiError ? error.details : undefined;
        if (code === 'UNPAID_BILL_PRINTED' && printOf(details)) {
          setPrintSince(printOf(details));
          approver.setProblem(APPROVER_TEXT.printedSince);
          return;
        }
        if (code === 'DISCOUNT_EXISTS' && details && typeof details.discount === 'object' && details.discount !== null) setExisting(details.discount as Discount);
        if (code === 'DISCOUNT_CHANGED' || code === 'DISCOUNT_EXISTS' || code === 'DISCOUNT_TOO_LARGE' || code === 'NOTHING_TO_DISCOUNT') void refresh();
        setProblem(describePosError(error));
      } finally {
        setSaving(false);
      }
    });
  }

  async function removeExisting() {
    if (!existing || reasonError(removeReason)) return;
    setSaving(true);
    try {
      const answer = await removeDiscount(existing.id, removeReason.trim());
      setOrder(answer.order);
      setExisting(null);
      setRemoveReason('');
      setProblem(null);
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setSaving(false);
    }
  }

  const lines = order ? order.lines.filter(line => line.kind !== 'DEAL_PART') : [];
  const title = cart ? 'Discount on this order' : direct ? 'Give discount' : 'Ask for a discount';
  return (
    <Modal
      open
      size="medium"
      title={title}
      onClose={props.onClose}
      dismissible={!saving}
      footer={
        <>
          {cart?.current ? (
            <Button variant="ghost" onClick={() => cart.onApply(null)} className="mr-auto">
              Remove discount
            </Button>
          ) : null}
          <Button variant="secondary" onClick={props.onClose} disabled={saving}>
            Cancel
          </Button>
          {counter ? (
            <>
              <Button variant="secondary" onClick={() => void submit()} disabled={saving}>
                {APPROVER_TEXT.request}
              </Button>
              <Button onClick={() => void approveAtCounter()} loading={saving}>
                {APPROVER_TEXT.approve}
              </Button>
            </>
          ) : (
            <Button onClick={() => void submit()} loading={saving && !confirmPrint} disabled={confirmPrint !== null}>
              {cart ? 'Apply discount' : 'Give discount'}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
      <form
        className="flex flex-col gap-3"
        noValidate
        data-testid="discount-dialog"
        onSubmit={event => {
          event.preventDefault();
          void submit();
        }}
      >
        <PrintedBillBanner print={knownPrint} />
        {order ? (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-[12.5px] font-semibold text-ink-secondary">Discount on</legend>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Discount on">
              <Choice selected={lineId === null} onClick={() => setLineId(null)}>
                Whole order
              </Choice>
              {lines.map(line => {
                const allowed = discountableLine(line);
                const has = activeDiscount(order.discounts, line.id);
                return (
                  <Choice key={line.id} selected={lineId === line.id} disabled={!allowed} onClick={() => setLineId(line.id)}>
                    {line.left_quantity} × {line.item_name}
                    {line.size_name !== 'Regular' ? ` ${line.size_name}` : ''} · {formatRs(fromPaisa(lineValueLeftPaisa(line, order.lines)))}
                    {has ? ' · has a discount' : ''}
                  </Choice>
                );
              })}
            </div>
          </fieldset>
        ) : null}
        <div className="flex flex-wrap items-end gap-2">
          <div className="inline-flex rounded-control border border-line-strong" role="radiogroup" aria-label="Kind">
            {(['PERCENT', 'AMOUNT'] as const).map(option => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={kind === option}
                onClick={() => setKind(option)}
                className={`min-h-11 min-w-14 px-4 text-[15px] font-bold ${kind === option ? 'bg-action text-on-action' : 'bg-canvas text-ink'}`}
              >
                {option === 'PERCENT' ? '%' : 'Rs'}
              </button>
            ))}
          </div>
          <div className="w-40">
            <Input
              label={kind === 'PERCENT' ? 'Percent' : 'Amount (Rs)'}
              value={value}
              inputMode="decimal"
              onChange={event => setValue(event.target.value)}
              error={valueProblem ?? undefined}
              autoComplete="off"
              data-autofocus
            />
          </div>
          <div className="flex flex-wrap gap-1.5" aria-label="Quick discounts">
            {QUICK.map(quick => (
              <button
                key={quick.label}
                type="button"
                onClick={() => {
                  setKind('PERCENT');
                  setValue(quick.value);
                }}
                className="min-h-11 rounded-control border border-line-strong px-3 text-[14px] font-semibold text-ink hover:bg-canvas-hover"
              >
                {quick.label}
              </button>
            ))}
          </div>
        </div>
        <p className="text-[15px] font-bold text-ink" data-testid="discount-live">
          Discount {formatRs(preview.amount)} · New total {formatRs(preview.newTotal)}
        </p>
        <BeforeAfter label="Discount" amount={preview.amount} before={before} after={preview.newTotal} />
        <p className="text-[12.5px] text-ink-muted">Taken before tax; never on the delivery charge.</p>
        {order && preview.problem && !existing ? <p className="text-[13px] font-medium text-warning-700">{preview.problem}</p> : null}
        <ReasonField value={reason} onChange={setReason} chips={DISCOUNT_REASON_CHIPS} showError={touched} />
        {!direct ? <p className="text-[12.5px] text-ink-secondary">An Owner or Manager approves it. The order waits (no payment) until then.</p> : null}
        {cart?.approval === 'COUNTER' ? (
          <p className="text-[12.5px] font-medium text-warning-700" data-testid="cart-discount-counter-note">
            {APPROVER_TEXT.cartNote}
          </p>
        ) : null}
        {existing ? (
          <div className="flex flex-col gap-2 rounded-control border border-line px-3 py-2" data-testid="remove-existing">
            <p className="text-[13px] font-semibold text-ink">
              Current discount: {existing.kind === 'PERCENT' ? `${formatMoney(existing.value)} %` : formatRs(existing.value)} ({formatRs(existing.counted_amount)}) · {existing.reason}
            </p>
            <ReasonField label="Why remove it" value={removeReason} onChange={setRemoveReason} chips={[]} showError={false} />
            <div>
              <Button size="sm" variant="secondary" onClick={() => void removeExisting()} loading={saving} disabled={reasonError(removeReason) !== null}>
                Remove the current discount
              </Button>
            </div>
          </div>
        ) : null}
        {confirmPrint ? (
          <PrintedBillConfirm print={confirmPrint} question="Give the discount anyway?" confirmLabel="Yes, give the discount" busy={saving} onConfirm={() => void submit(true)} onBack={() => setConfirmPrint(null)} />
        ) : null}
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
      {counter ? (
        <ApproverFields
          username={approver.username}
          onUsername={approver.setUsername}
          password={approver.password}
          onPassword={approver.setPassword}
          onEnter={() => void approveAtCounter()}
          disabled={saving}
          problem={approver.problem}
        />
      ) : null}
      </div>
    </Modal>
  );
}

function cartPreview(subtotal: Money, delivery: Money, settings: Pick<BillSettings, 'tax'> | null, kind: DiscountKind, value: bigint | null): DiscountPreview {
  const base = paisaOf(subtotal);
  const amount = value === null ? 0n : discountPaisa(base, kind, value);
  return { base: fromPaisa(base), amount: fromPaisa(amount), newTotal: computeBill(subtotal, settings, delivery, '0.00', fromPaisa(amount)).total, problem: base <= 0n ? 'Nothing to discount yet.' : null };
}

function Choice({ selected, disabled = false, onClick, children }: { selected: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onClick}
      className={`min-h-11 rounded-control border px-3 text-left text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-45 ${
        selected ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
      }`}
    >
      {children}
    </button>
  );
}
