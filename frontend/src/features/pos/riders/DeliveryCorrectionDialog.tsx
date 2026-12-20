import { useEffect, useState } from 'react';
import { Button, Input, Modal, Select, Spinner } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { correctOrderDelivery, getOrder, listCustomerAddresses } from '../api';
import { CUSTOMER_DELIVERY_TEXT as T, describePosError } from '../messages';
import { formatRs, paisaOf } from '../money';
import { addressLine, addressOption, areaOption } from '../order/AddressPopup';
import { orderLabel } from '../order/shared';
import type { CustomerAddress, DeliveryArea, DeliveryCorrectionBody, DeliveryCorrectionResult, Money, PosOrder } from '../types';
import { reasonError } from './DeliveryChargeDialog';

/** The order's delivery address snapshot holds at most 300 characters (B4). */
export const CORRECTION_ADDRESS_MAX = 300;
const CONTROL = /[\u0000-\u001f\u007f]/;

export function correctionAddressError(text: string): string | null {
  const address = text.trim();
  if (address.length < 1 || address.length > CORRECTION_ADDRESS_MAX || CONTROL.test(address)) return T.addressError;
  return null;
}

/** The order's current area, address and charge, as B4 expects them back (`expected`). */
interface Current {
  areaId: string;
  areaName: string;
  address: string;
  charge: Money;
  /** A PKQ-41 lowering is in force (the charge now differs from the area charge the order took). */
  lowered: boolean;
}

function currentOf(order: PosOrder): Current | null {
  if (!order.delivery_area) return null;
  return {
    areaId: order.delivery_area.id,
    areaName: order.delivery_area.name,
    address: order.delivery_address ?? '',
    charge: order.delivery_charge,
    lowered: order.delivery_charge_changes.length > 0 && paisaOf(order.delivery_charge) !== paisaOf(order.area_delivery_charge),
  };
}

/** The values of a 409 DELIVERY_CHANGED (B4 details), with the area's name from the areas list or the one shown. */
function changedOf(details: Record<string, unknown>, shown: Current, areas: readonly DeliveryArea[]): Current | null {
  const { delivery_area_id: areaId, delivery_address: address, delivery_charge: charge } = details;
  if (typeof areaId !== 'string' || typeof address !== 'string' || typeof charge !== 'string') return null;
  const areaName = areas.find(area => area.id === areaId)?.name ?? (areaId === shown.areaId ? shown.areaName : '—');
  return { areaId, areaName, address, charge, lowered: shown.lowered };
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; order: PosOrder };

/**
 * Mahir 1.11 (docs/engineering/mahir-1.11-customer-delivery-contract.md 6 F-5, D-11 … D-13; PENDING PKQ-152 (a)):
 * "Area / address theek karein" on a sent delivery order that is unpaid and not with a rider — the order (read once
 * for its area, address and charge now), an area select (active areas with their charge), the address from the
 * customer's saved addresses (A3, composed as the Counter composes the order's snapshot) or typed, "Naya charge: Rs X"
 * when the area changes ("pehle ki kami khatam" when a PKQ-41 lowering existed), a required reason, and Save →
 * `PUT /api/pos/orders/:id/delivery` with the values shown as `expected` (and `expected_new_area_charge`).
 * DELIVERY_CHANGED / DELIVERY_CHARGE_CHANGED show the current values again; paid / handed over / gone close it.
 */
export function DeliveryCorrectionDialog({
  orderId,
  areas,
  onSaved,
  onGone,
  onClose,
}: {
  orderId: string;
  /** The branch's delivery areas (start data); only active ones are offered. */
  areas: readonly DeliveryArea[];
  onSaved: (result: DeliveryCorrectionResult) => void;
  /** ORDER_ALREADY_PAID / ALREADY_HANDED_OVER / CREDIT_APPROVAL_PENDING / ORDER_CANCELLED / not found: the dialog closes with the message. */
  onGone: (message: string) => void;
  onClose: () => void;
}) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [current, setCurrent] = useState<Current | null>(null);
  const [addresses, setAddresses] = useState<CustomerAddress[]>([]);
  const [areaId, setAreaId] = useState('');
  const [address, setAddress] = useState('');
  const [reason, setReason] = useState('');
  /** The area charge the server answered with (DELIVERY_CHARGE_CHANGED) until the areas are read again. */
  const [areaCharges, setAreaCharges] = useState<ReadonlyMap<string, Money>>(new Map());
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    getOrder(orderId).then(
      order => {
        if (ignore) return;
        const now = currentOf(order);
        setLoad({ status: 'live', order });
        setCurrent(now);
        if (now) {
          setAreaId(now.areaId);
          setAddress(now.address);
        }
        if (order.customer_id) {
          listCustomerAddresses(order.customer_id).then(
            rows => !ignore && setAddresses(rows.filter(row => row.active)),
            () => undefined, // typing the address stays possible
          );
        }
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [orderId, token]);

  const active = areas.filter(area => area.active);
  const options = active.map(area => ({ value: area.id, label: areaOption({ ...area, delivery_charge: areaCharges.get(area.id) ?? area.delivery_charge }) }));
  if (current && !active.some(area => area.id === current.areaId)) options.unshift({ value: current.areaId, label: current.areaName });
  const areaChanged = current !== null && areaId !== '' && areaId !== current.areaId;
  const newArea = areaChanged ? active.find(area => area.id === areaId) : undefined;
  const newCharge: Money | null = newArea ? (areaCharges.get(newArea.id) ?? newArea.delivery_charge) : null;
  const addressProblem = correctionAddressError(address);
  const reasonProblem = reasonError(reason) ? T.reasonRequired : null;
  const nothing = current !== null && !areaChanged && address.trim() === current.address;

  async function save() {
    setShown(true);
    if (!current || saving || addressProblem || reasonProblem || nothing || (areaChanged && !newArea)) return;
    const body: DeliveryCorrectionBody = {
      delivery_area_id: areaId,
      delivery_address: address.trim(),
      reason: reason.trim(),
      expected: { delivery_area_id: current.areaId, delivery_address: current.address, delivery_charge: current.charge },
      ...(areaChanged && newCharge !== null ? { expected_new_area_charge: newCharge } : {}),
    };
    setSaving(true);
    setProblem(null);
    try {
      onSaved(await correctOrderDelivery(orderId, body));
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      const details = error instanceof ApiError ? (error.details ?? {}) : {};
      if (code === 'DELIVERY_CHANGED') {
        // B4 sends the order's values now ({delivery_area_id, delivery_address, delivery_charge}); they are shown at
        // once, then the order is read once more (area name, an earlier lowering). What the cashier chose stays.
        setProblem(describePosError(error));
        const shownNow = changedOf(details, current, areas);
        if (shownNow) setCurrent(shownNow);
        const fresh = await getOrder(orderId).catch(() => null);
        if (fresh) setCurrent(currentOf(fresh));
      } else if (code === 'DELIVERY_CHARGE_CHANGED') {
        // B4 sends the new area's charge now as `delivery_charge` (with `delivery_area`).
        const now = typeof details.delivery_charge === 'string' ? details.delivery_charge : null;
        if (now) setAreaCharges(map => new Map(map).set(areaId, now));
        setProblem(now ? T.areaChargeChanged(formatRs(now)) : describePosError(error));
      } else if (
        code === 'ORDER_ALREADY_PAID' || code === 'ALREADY_HANDED_OVER' || code === 'POS_ORDER_NOT_FOUND' || code === 'ORDER_CANCELLED' || code === 'CREDIT_APPROVAL_PENDING'
      ) {
        onGone(describePosError(error));
      } else {
        setProblem(describePosError(error));
      }
    } finally {
      setSaving(false);
    }
  }

  let body;
  if (load.status === 'loading') {
    body = (
      <p className="flex items-center gap-2 text-[13px] text-ink-muted" role="status">
        <Spinner size="sm" /> Loading…
      </p>
    );
  } else if (load.status === 'error') {
    body = (
      <p role="alert" className="text-[13px] text-danger-700">
        {load.message}{' '}
        <button type="button" className="font-semibold underline" onClick={() => setToken(value => value + 1)}>
          {T.tryAgain}
        </button>
      </p>
    );
  } else if (!current) {
    body = <p className="text-[13px] text-danger-700">{describePosError(new ApiError(409, 'ORDER_HAS_NO_DELIVERY_AREA', ''))}</p>;
  } else {
    body = (
      <form
        className="flex flex-col gap-3"
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
        noValidate
        data-testid="correction-dialog"
      >
        <p className="text-[14px] font-semibold text-ink" data-testid="correction-now">
          {orderLabel(load.order)}
          {load.order.customer_name ? ` · ${load.order.customer_name}` : ''} · {current.areaName} · {T.chargeNow}: <strong>{formatRs(current.charge)}</strong>
        </p>
        <p className="text-[13px] text-ink-secondary">{current.address}</p>
        <Select label={T.area} options={options} value={areaId} onChange={event => setAreaId(event.target.value)} required />
        <p className={`text-[14px] font-bold ${areaChanged ? 'text-warning-700' : 'text-ink-secondary'}`} data-testid="correction-charge">
          {areaChanged && newCharge !== null
            ? `${T.newCharge(formatRs(newCharge))}${current.lowered ? ` (${T.lowerGone})` : ''}`
            : `${T.sameCharge}: ${formatRs(current.charge)}`}
        </p>
        {addresses.length > 0 ? (
          <Select
            label={T.savedAddress}
            placeholder={T.typeOwn}
            options={addresses.map(entry => ({ value: entry.id, label: addressOption(entry) }))}
            value={addresses.find(entry => addressLine(entry) === address.trim())?.id ?? ''}
            onChange={event => {
              const chosen = addresses.find(entry => entry.id === event.target.value);
              if (!chosen) return;
              setAddress(addressLine(chosen));
              // The saved address's area comes with it when that area is on (as at the Counter).
              if (chosen.delivery_area_id && active.some(area => area.id === chosen.delivery_area_id)) setAreaId(chosen.delivery_area_id);
            }}
          />
        ) : null}
        <Input
          label={T.typedAddress}
          value={address}
          maxLength={CORRECTION_ADDRESS_MAX + 10}
          onChange={event => setAddress(event.target.value)}
          error={shown ? (addressProblem ?? undefined) : undefined}
          required
          autoComplete="off"
        />
        <Input
          label={T.correctionReason}
          value={reason}
          maxLength={210}
          onChange={event => setReason(event.target.value)}
          error={shown ? (reasonProblem ?? undefined) : undefined}
          required
          autoComplete="off"
        />
        {shown && nothing ? <p className="text-[13px] text-warning-700">{T.nothingToCorrect}</p> : null}
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={T.correctionTitle}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {T.close}
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={!current}>
            {T.correctionSave}
          </Button>
        </>
      }
    >
      {body}
    </Modal>
  );
}
