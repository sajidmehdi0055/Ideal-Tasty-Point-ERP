import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Modal, Spinner, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { useLiveRows } from '../../../lib/live';
import { listHandoverCandidates, setPlannedRider } from '../api';
import { CUSTOMER_DELIVERY_TEXT as T, describePosError } from '../messages';
import { formatRs } from '../money';
import { KitchenStatusBadge, orderLabel } from '../order/shared';
import type { DeliveryArea, HandoverCandidate, RiderRow } from '../types';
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

/** A correction is offered on an unpaid order with an area (not paid, no credit request waiting, not cancelled, D-11). */
export function correctable(row: HandoverCandidate): boolean {
  return row.payment_state === 'UNPAID' && !row.rider_id && Boolean(row.delivery_area_id);
}

/**
 * Mahir 1.11 (docs/engineering/mahir-1.11-customer-delivery-contract.md 6 F-4; design `dRider`): "Rider aur area" —
 * the delivery orders not yet with a rider (B5 `GET /api/pos/orders/handover-candidates`, re-read on live POS_ORDER
 * rows), each with Order, "Customer · area", Khana, the **Rider tay** select (active riders + "Rider tay nahi"),
 * "Area / address theek karein" (F-5; with `pos.delivery.charge.edit`, unpaid orders only) and "Hand over" (the
 * existing hand-over dialog with the plan preselected). "Save karein" sends one B3 per changed row, one after another;
 * an error stays on its row (PLANNED_RIDER_CHANGED shows the new plan).
 */
export function RiderAreaDialog({
  riders,
  areas,
  onHandOver,
  onClose,
}: {
  /** The POS_RIDER rows (live). */
  riders: readonly RiderRow[];
  areas: readonly DeliveryArea[];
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

  useEffect(() => {
    let ignore = false;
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

  const rows = load.status === 'live' ? load.rows : [];
  const riderName = (riderId: string | null | undefined) => (riderId ? (riders.find(rider => rider.id === riderId)?.name ?? '—') : null);

  function patchRow(orderId: string, change: Partial<HandoverCandidate>) {
    setLoad(current => (current.status === 'live' ? { status: 'live', rows: current.rows.map(row => (row.id === orderId ? { ...row, ...change } : row)) } : current));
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
        patchRow(row.id, { ...answer });
        forget(row.id);
        saved += 1;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'PLANNED_RIDER_CHANGED') {
          const now = typeof error.details?.planned_rider_id === 'string' ? error.details.planned_rider_id : null;
          patchRow(row.id, { planned_rider_id: now });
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
        <table className="w-full text-[13.5px]" aria-label={T.riderAreaTitle}>
          <thead className="sticky top-0 bg-canvas-muted text-left text-[12px] font-bold uppercase tracking-wide text-ink-secondary">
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
          <tbody className="divide-y divide-line">
            {rows.map(row => {
              const value = edits.get(row.id) ?? row.planned_rider_id ?? '';
              const error = rowErrors.get(row.id);
              return (
                <tr key={row.id} data-testid={`rider-area-row-${row.id}`} className={error ? 'bg-danger-50' : undefined}>
                  <td className="px-3 py-2 font-bold text-ink">{orderLabel(row)}</td>
                  <td className="px-3 py-2 text-ink">
                    {[row.customer_name, row.delivery_area_name].filter(Boolean).join(' · ') || '—'}
                    {row.delivery_charge !== undefined ? <span className="block text-[12px] tabular-nums text-ink-secondary">{formatRs(row.delivery_charge)}</span> : null}
                  </td>
                  <td className="px-3 py-2">
                    <KitchenStatusBadge status={row.kitchen_status} />
                  </td>
                  <td className="px-3 py-2">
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
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {canCorrect && correctable(row) ? (
                        <Button size="xs" variant="secondary" onClick={() => setCorrecting(row)} disabled={saving}>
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
        size="medium"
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
            patchRow(correcting.id, {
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
