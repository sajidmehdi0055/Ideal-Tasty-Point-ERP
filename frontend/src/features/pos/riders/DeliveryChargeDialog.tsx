import { useState, type FormEvent } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { formatTime } from '../../../lib/format';
import { changeDeliveryCharge } from '../api';
import { describePosError } from '../messages';
import { formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import { Urdu } from '../order/shared';
import type { DeliveryChargeChange, Money, PosOrder } from '../types';
import { REASON_MAX, REASON_MIN } from './rider-math';

/** Quick reasons (14.2a): they fill the field, which stays editable. */
export const CHARGE_REASON_CHIPS = ['Near home', 'Old customer'] as const;

/** The reason check (POS-3 free-text rules: 3 … 200 characters, one line). */
export function reasonError(text: string): string | null {
  const reason = text.trim();
  if (reason.length < REASON_MIN) return `Write the reason (at least ${REASON_MIN} characters).`;
  if (reason.length > REASON_MAX) return `Use at most ${REASON_MAX} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(reason)) return 'Use plain text only (one line).';
  return null;
}

/** The charge check: 0 … the area's charge (never raised, PKQ-41 DEFAULT), and different from the charge now. */
export function chargeError(text: string, areaCharge: Money, current: Money): string | null {
  const paisa = parseAmount(text);
  if (paisa === null) return 'Enter an amount like 100 or 0.';
  if (paisa > paisaOf(areaCharge)) return `Not more than ${formatRs(areaCharge)}.`;
  if (paisa === paisaOf(current)) return 'This is the charge already.';
  return null;
}

export interface ChargeTarget {
  area: { name: string; name_ur: string | null };
  /** The area's charge the order took (or the cart's area now): the most it may be. */
  areaCharge: Money;
  /** The charge shown now. */
  current: Money;
}

/**
 * "Change delivery charge" (docs/engineering/pos-4-contract.md 14.2a, PKQ-41):
 * the area and its charge, "Remove (Rs 0)", an amount 0 … the area's charge,
 * a reason (required; quick chips) and Save. In the cart it only returns the
 * new charge (sent with the order, 6.4); on an order it saves with
 * `PUT /api/pos/orders/:id/delivery-charge` (6.4.1), sending the charge shown
 * as `expected_delivery_charge`.
 */
export function DeliveryChargeDialog({
  target,
  orderId,
  onSaved,
  onCart,
  onGone,
  onClose,
}: {
  target: ChargeTarget;
  /** Set for a sent order (PUT); absent in the cart. */
  orderId?: string | undefined;
  onSaved?: ((order: PosOrder) => void) | undefined;
  /** The cart: the chosen charge and reason. */
  onCart?: ((charge: Money, reason: string) => void) | undefined;
  /** ORDER_ALREADY_PAID / ALREADY_HANDED_OVER: the dialog closes with the message. */
  onGone?: ((message: string) => void) | undefined;
  onClose: () => void;
}) {
  const [current, setCurrent] = useState<Money>(target.current);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [changedBy, setChangedBy] = useState<string | null>(null);

  const amountProblem = amount.trim() === '' ? (touched ? 'Enter the new charge, or press Remove.' : null) : chargeError(amount, target.areaCharge, current);
  const reasonProblem = touched || reason !== '' ? reasonError(reason) : null;

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    setTouched(true);
    const paisa = parseAmount(amount);
    if (paisa === null || chargeError(amount, target.areaCharge, current) || reasonError(reason)) return;
    const charge = fromPaisa(paisa);
    if (!orderId) {
      onCart?.(charge, reason.trim());
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      const order = await changeDeliveryCharge(orderId, { delivery_charge: charge, expected_delivery_charge: current, reason: reason.trim() });
      onSaved?.(order);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'DELIVERY_CHARGE_CHANGED' && error instanceof ApiError) {
        const now = typeof error.details?.delivery_charge === 'string' ? error.details.delivery_charge : null;
        const changes = Array.isArray(error.details?.changes) ? (error.details.changes as DeliveryChargeChange[]) : [];
        const last = changes[changes.length - 1];
        if (now) setCurrent(now);
        setChangedBy(last ? `${last.changed_by_name} · ${last.reason} · ${formatTime(last.changed_at)}` : null);
        setProblem(describePosError(error));
      } else if (code === 'ORDER_ALREADY_PAID' || code === 'ALREADY_HANDED_OVER' || code === 'POS_ORDER_NOT_FOUND') {
        onGone?.(describePosError(error));
      } else {
        setProblem(describePosError(error));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title="Change delivery charge"
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} loading={saving}>
            Save
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={event => void submit(event)} data-testid="charge-dialog" noValidate>
        <p className="text-[15px] font-semibold text-ink" data-testid="charge-area">
          {target.area.name} · {formatRs(target.areaCharge)} <Urdu className="ml-1 text-ink-secondary">{target.area.name_ur}</Urdu>
        </p>
        <p className="text-[13px] text-ink-secondary" data-testid="charge-now">
          Charge now: <strong className="text-ink">{formatRs(current)}</strong>
          {changedBy ? <span className="block text-warning-700">Changed by {changedBy}</span> : null}
        </p>
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Input
              label="New charge (Rs)"
              value={amount}
              inputMode="decimal"
              onChange={event => setAmount(event.target.value)}
              error={amountProblem ?? undefined}
              hint={`0 … ${formatRs(target.areaCharge)}`}
              data-autofocus
              autoComplete="off"
            />
          </div>
          <Button variant="secondary" className="min-h-10" onClick={() => setAmount('0')} disabled={paisaOf(current) === 0n}>
            Remove (Rs 0)
          </Button>
        </div>
        <div className="flex flex-col gap-1.5">
          <Input
            label="Reason"
            required
            value={reason}
            maxLength={REASON_MAX + 10}
            onChange={event => setReason(event.target.value)}
            error={reasonProblem ?? undefined}
            autoComplete="off"
          />
          <div className="flex flex-wrap gap-1.5" aria-label="Quick reasons">
            {CHARGE_REASON_CHIPS.map(chip => (
              <button
                key={chip}
                type="button"
                onClick={() => setReason(chip)}
                className="min-h-9 rounded-full border border-line-strong px-3 text-[13px] font-semibold text-ink hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
              >
                {chip}
              </button>
            ))}
          </div>
        </div>
        <p className="text-[12.5px] text-ink-muted">The bill will say “Delivery charge (changed)”. The change is recorded with your name and the reason.</p>
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}
