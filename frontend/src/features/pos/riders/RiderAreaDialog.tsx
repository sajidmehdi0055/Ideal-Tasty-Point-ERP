import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, Spinner, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { useLiveRows } from '../../../lib/live';
import { listHandoverCandidates, listOrderRows, setPlannedRider } from '../api';
import { CUSTOMER_DELIVERY_TEXT as T, describePosError } from '../messages';
import { formatRs } from '../money';
import { riderCanTake } from '../order-types';
import { KitchenStatusBadge, orderLabel } from '../order/shared';
import type { DeliveryArea, HandoverCandidate, PosOrderRow, RiderRow } from '../types';
import { DeliveryCorrectionDialog } from './DeliveryCorrectionDialog';

/** Live POS_ORDER rows re-read the list after this pause (the Dispatcher's pattern, ADR-0021: no page reload). */
export const RIDER_AREA_LIVE_DEBOUNCE_MS = 400;

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: HandoverCandidate[] };

/** The plan select's options: active riders, "Rider tay nahi", and the planned rider when he is no longer active. */
export function planOptions(riders: readonly RiderRow[], plannedId: string | null | undefined): { value: string; label: string }[] {
  const active = riders.filter(rider => rider.active);
  const options = [{ value: '', label: T.noPlan }, ...active.map(rider => ({ value: rider.id, label: rider.name }))];
  if (plannedId && !active.some(rider => rider.id === plannedId)) {
    options.push({ value: plannedId, label: riders.find(rider => rider.id === plannedId)?.name ?? '—' });
  }
  return options;
}

/**
 * A correction is offered on an unpaid order not with a rider and not known to have no area (not paid, no credit
 * request waiting, not cancelled, D-11). A board row (In kitchen) does not carry its area (`undefined`): the button
 * shows and the correction window reads the order (an order without an area says so there, as B4 refuses it).
 */
export function correctable(row: HandoverCandidate): boolean {
  return row.payment_state === 'UNPAID' && !row.rider_id && row.delivery_area_id !== null;
}

/**
 * The board's In-kitchen rows that belong in the list (B5 lists only Ready / Done): delivery orders a rider can take
 * (Market Delivery once paid), not with a rider, no credit request waiting, not cancelled or written off — B5's filter.
 */
export function waitingInKitchen(rows: readonly PosOrderRow[]): HandoverCandidate[] {
  return rows.filter(
    row => row.kitchen_status === 'IN_KITCHEN' && riderCanTake(row.order_type, row.payment_state) && !row.rider_id && (row.payment_state === 'UNPAID' || row.payment_state === 'PAID'),
  );
}

/** The order list's largest page. */
const KITCHEN_ROWS_MAX = 500;

/** A row's change after a save, kept while its source row is still the version that was shown (`base`). */
interface Override {
  base: string;
  change: Partial<HandoverCandidate>;
}

/**
 * Mahir 1.11 (docs/engineering/mahir-1.11-customer-delivery-contract.md 6 F-4; design `dRider`): "Rider aur area" —
 * the delivery orders not yet with a rider: Ready / Done from B5 (`GET /api/pos/orders/handover-candidates`, re-read on
 * live POS_ORDER rows) and In kitchen from the board's live rows (`inKitchen`, no extra read), each with Order, "Customer · area", Khana, the **Rider tay** select (active riders + "Rider tay nahi"),
 * "Area / address theek karein" (F-5; with `pos.delivery.charge.edit`, unpaid orders only) and "Hand over" (the
 * existing hand-over dialog with the plan preselected). "Save karein" sends one B3 per changed row, one after another;
 * an error stays on its row (PLANNED_RIDER_CHANGED shows the new plan).
 */
export function RiderAreaDialog({
  riders,
  areas,
  inKitchen = [],
  onHandOver,
  onClose,
}: {
  /** The POS_RIDER rows (live). */
  riders: readonly RiderRow[];
  areas: readonly DeliveryArea[];
  /** The board's In-kitchen rows (live POS_ORDER rows; carry the plan, not the area / address / charge). */
  inKitchen?: readonly PosOrderRow[] | undefined;
  /** Opens the hand-over dialog for the row (absent: no Hand over button). */
  onHandOver?: ((row: HandoverCandidate) => void) | undefined;
  onClose: () => void;
}) {
  const user = useCurrentUser();
  const toast = useToast();
  const canCorrect = can(user, 'pos.delivery.charge.edit');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  /** Changed plans by order id ('' = Rider tay nahi). */
  const [edits, setEdits] = useState<ReadonlyMap<string, string>>(new Map());
  const [rowErrors, setRowErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [saving, setSaving] = useState(false);
  const [correcting, setCorrecting] = useState<HandoverCandidate | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** Area and charge of the orders still in the kitchen: the board's rows do not carry them (without an answer the row shows the customer only). */
  const [kitchenAreas, setKitchenAreas] = useState<ReadonlyMap<string, Pick<HandoverCandidate, 'delivery_area_name' | 'delivery_charge'>>>(new Map());

  useEffect(() => {
    let ignore = false;
    listOrderRows({ state: 'IN_KITCHEN', order_type: ['DELIVERY', 'MARKET_DELIVERY'] }, { limit: KITCHEN_ROWS_MAX }).then(
      page => !ignore && setKitchenAreas(new Map(page.rows.map(row => [row.id, { delivery_area_name: row.area_name, delivery_charge: row.delivery_charge }]))),
      () => undefined,
    );
    listHandoverCandidates().then(
      rows => !ignore && setLoad({ status: 'live', rows }),
      // A failed live re-read keeps the rows shown; only the first read shows the error.
      (error: unknown) => !ignore && setLoad(current => (current.status === 'live' ? current : { status: 'error', message: describePosError(error) })),
    );
    return () => {
      ignore = true;
    };
  }, [token]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setToken(value => value + 1);
    }, RIDER_AREA_LIVE_DEBOUNCE_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useLiveRows('POS_ORDER', { onData: refresh, onReset: refresh });

  /** Changes made here (plan, correction) over the source rows until a newer version of the row arrives. */
  const [overrides, setOverrides] = useState<ReadonlyMap<string, Override>>(new Map());
  const rows = useMemo(() => {
    if (load.status !== 'live') return [];
    const fromServer = new Set(load.rows.map(row => row.id));
    const merged = [...load.rows, ...waitingInKitchen(inKitchen).filter(row => !fromServer.has(row.id)).map(row => ({ ...row, ...kitchenAreas.get(row.id) }))].sort(
      (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
    return merged.map(row => {
      const override = overrides.get(row.id);
      return override && override.base === row.live_version ? { ...row, ...override.change } : row;
    });
  }, [load, inKitchen, overrides, kitchenAreas]);
  const riderName = (riderId: string | null | undefined) => (riderId ? (riders.find(rider => rider.id === riderId)?.name ?? '—') : null);

  /** `row` is the shown row; an override never carries `live_version`, so the shown version is the source's. */
  function patchRow(row: HandoverCandidate, change: Partial<HandoverCandidate>) {
    const { live_version: _version, ...kept } = change;
    void _version;
    setOverrides(current => {
      const before = current.get(row.id);
      const base = row.live_version;
      return new Map(current).set(row.id, { base, change: { ...(before?.base === base ? before.change : {}), ...kept } });
    });
  }

  function forget(orderId: string) {
    setEdits(current => {
      const next = new Map(current);
      next.delete(orderId);
      return next;
    });
  }

  async function save() {
    if (saving) return;
    const changed = rows.filter(row => edits.has(row.id) && edits.get(row.id) !== (row.planned_rider_id ?? ''));
    if (changed.length === 0) {
      setNotice(T.nothingChanged);
      return;
    }
    setNotice(null);
    setSaving(true);
    let saved = 0;
    const errors = new Map<string, string>();
    for (const row of changed) {
      const riderId = edits.get(row.id) || null;
      try {
        const answer = await setPlannedRider(row.id, { rider_id: riderId, expected_rider_id: row.planned_rider_id ?? null });
        patchRow(row, { ...answer });
        forget(row.id);
        saved += 1;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'PLANNED_RIDER_CHANGED') {
          const now = typeof error.details?.planned_rider_id === 'string' ? error.details.planned_rider_id : null;
          patchRow(row, { planned_rider_id: now });
          forget(row.id);
          errors.set(row.id, `${describePosError(error)} ${T.planNow(riderName(now))}`);
        } else {
          errors.set(row.id, describePosError(error));
        }
      }
    }
    setRowErrors(errors);
    setSaving(false);
    if (saved > 0) toast.success({ title: T.planSaved(saved) });
    if (errors.size === 0) onClose();
  }

  let body;
  if (load.status === 'loading') {
    body = (
      <p className="flex items-center gap-2 py-3 text-[13px] text-ink-muted" role="status">
        <Spinner size="sm" /> Loading…
      </p>
    );
  } else if (load.status === 'error') {
    body = (
      <p role="alert" className="py-3 text-[13px] text-danger-700">
        {load.message}{' '}
        <button type="button" className="font-semibold underline" onClick={() => setToken(value => value + 1)}>
          {T.tryAgain}
        </button>
      </p>
    );
  } else if (rows.length === 0) {
    body = <p className="py-3 text-[13px] text-ink-muted">{T.noWaiting}</p>;
  } else {
    body = (
      <div className="max-h-[420px] overflow-auto rounded-control border border-line">
        {/* On a phone (below sm) each row stacks: order and food, customer, the rider, then the buttons (bug 51). */}
        <table className="w-full text-[13.5px] max-sm:block" aria-label={T.riderAreaTitle}>
          <thead className="max-sm:hidden sticky top-0 bg-canvas-muted text-left text-[12px] font-bold uppercase tracking-wide text-ink-secondary">
            <tr>
              <th className="px-3 py-2">{T.colOrder}</th>
              <th className="px-3 py-2">{T.colCustomerArea}</th>
              <th className="px-3 py-2">{T.colFood}</th>
              <th className="px-3 py-2">{T.colPlan}</th>
              <th className="px-3 py-2">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line max-sm:block">
            {rows.map(row => {
              const value = edits.get(row.id) ?? row.planned_rider_id ?? '';
              const error = rowErrors.get(row.id);
              return (
                <tr key={row.id} data-testid={`rider-area-row-${row.id}`} className={`max-sm:block max-sm:px-3 max-sm:py-2.5 ${error ? 'bg-danger-50' : ''}`}>
                  <td className="px-3 py-2 font-bold text-ink max-sm:inline-block max-sm:p-0 max-sm:pr-3">{orderLabel(row)}</td>
                  <td className="px-3 py-2 text-ink max-sm:block max-sm:px-0 max-sm:py-1">
                    {[row.customer_name, row.delivery_area_name].filter(Boolean).join(' · ') || '—'}
                    {row.delivery_charge !== undefined ? <span className="block text-[12px] tabular-nums text-ink-secondary">{formatRs(row.delivery_charge)}</span> : null}
                  </td>
                  <td className="px-3 py-2 max-sm:inline-block max-sm:p-0">
                    <KitchenStatusBadge status={row.kitchen_status} />
                  </td>
                  <td className="px-3 py-2 max-sm:block max-sm:px-0 max-sm:py-1">
                    <select
                      aria-label={`${T.colPlan}: ${orderLabel(row)}`}
                      value={value}
                      disabled={saving}
                      onChange={event => {
                        const next = event.target.value;
                        setEdits(current => new Map(current).set(row.id, next));
                      }}
                      className="h-9 w-full min-w-[140px] rounded-control border border-line-strong bg-canvas px-2 text-[13.5px] text-ink focus:border-primary-500 focus-visible:outline-none"
                    >
                      {planOptions(riders, row.planned_rider_id).map(option => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    {error ? (
                      <p role="alert" className="mt-1 text-[12px] font-medium text-danger-700">
                        {error}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 max-sm:block max-sm:px-0 max-sm:pb-0 max-sm:pt-1">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {canCorrect && correctable(row) ? (
                        <Button size="xs" variant="secondary" className="whitespace-nowrap" onClick={() => setCorrecting(row)} disabled={saving}>
                          {T.fixDelivery}
                        </Button>
                      ) : null}
                      {onHandOver ? (
                        <Button size="xs" onClick={() => onHandOver({ ...row, planned_rider_id: value || null })} disabled={saving}>
                          {T.handOver}
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <>
      <Modal
        open={!correcting}
        size="wide"
        title={T.riderAreaTitle}
        onClose={onClose}
        dismissible={!saving}
        footer={
          <>
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              {T.close}
            </Button>
            <Button onClick={() => void save()} loading={saving} disabled={load.status !== 'live' || rows.length === 0}>
              {T.save}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3" data-testid="rider-area-dialog">
          {body}
          {notice ? (
            <p role="status" className="text-[13px] font-medium text-ink-secondary">
              {notice}
            </p>
          ) : null}
          <p className="text-[12px] text-ink-muted">{T.riderAreaNote}</p>
        </div>
      </Modal>
      {correcting ? (
        <DeliveryCorrectionDialog
          orderId={correcting.id}
          areas={areas}
          onSaved={result => {
            // The order's next live row drops the patch below: the kitchen list must hold the new area by then.
            setKitchenAreas(current =>
              new Map(current).set(correcting.id, { delivery_area_name: result.correction.new_area_name, delivery_charge: result.delivery_charge }),
            );
            patchRow(correcting, {
              ...result.order,
              delivery_area_id: result.correction.new_area_id,
              delivery_area_name: result.correction.new_area_name,
              delivery_address: result.correction.new_address,
              delivery_charge: result.delivery_charge,
            });
            setCorrecting(null);
            toast.success({ title: T.correctionSaved(formatRs(result.delivery_charge)) });
          }}
          onGone={message => {
            setCorrecting(null);
            toast.error({ title: message });
            setToken(value => value + 1);
          }}
          onClose={() => setCorrecting(null)}
        />
      ) : null}
    </>
  );
}
