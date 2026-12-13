import { useId, useState, type ReactNode } from 'react';
import { Badge, Button, Modal } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { formatDateTime } from '../../lib/format';
import { describeStockError } from '../stock/format';
import { cancelPurchase } from './api';
import { money, qty } from './format';
import { FORM_TEXT, PURCHASES_TEXT } from './messages';
import { checkFreeText, oneLine } from './text';
import type { Purchase } from './types';
import { ItemName, NoBillBadge, PhotoStrip, PurchaseDates, StatusChip } from './ui';

/**
 * One purchase (13.5 detail, 13.6 drawer): shop, dates (Back-dated, O-3),
 * lines with the item's Urdu name, the bill photos (tap to enlarge), the
 * "Bill nahi mila" reason, the note and the receipt or cancel information.
 */
export function PurchaseDetailView({ purchase, manager = false, children }: { purchase: Purchase; manager?: boolean; children?: ReactNode }) {
  const photoIds = [...purchase.photos].sort((a, b) => a.position - b.position).map(photo => photo.id);
  return (
    <div className="flex flex-col gap-3" data-testid="purchase-detail">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[18px] font-extrabold text-ink">{purchase.purchase_number}</h2>
        <span className="flex flex-wrap items-center gap-1.5">
          {purchase.no_bill ? <NoBillBadge /> : null}
          <StatusChip status={purchase.status} manager={manager} />
        </span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[13.5px]">
        <dt className="text-ink-muted">PO</dt>
        <dd className="font-semibold text-ink">{purchase.po_number}</dd>
        {manager ? (
          <>
            <dt className="text-ink-muted">Purchaser</dt>
            <dd className="text-ink">{purchase.purchaser_name}</dd>
          </>
        ) : null}
        <dt className="text-ink-muted">{PURCHASES_TEXT.shop}</dt>
        <dd className={purchase.shop_typed ? 'italic text-ink' : 'text-ink'}>
          {purchase.shop_name ?? '—'}
          {purchase.shop_typed ? <span className="ml-1 text-[12px] not-italic text-ink-muted">({PURCHASES_TEXT.shopTyped})</span> : null}
        </dd>
        <dt className="text-ink-muted">Date</dt>
        <dd className="text-ink">
          <PurchaseDates purchasedOn={purchase.purchased_on} submittedAt={purchase.submitted_at} backDated={purchase.back_dated} />
          {purchase.submitted_at && !purchase.back_dated ? (
            <span className="ml-2 text-[12px] text-ink-muted">{PURCHASES_TEXT.submittedOn(formatDateTime(purchase.submitted_at))}</span>
          ) : null}
        </dd>
        <dt className="text-ink-muted">{PURCHASES_TEXT.billNo}</dt>
        <dd className="text-ink">{purchase.bill_no ?? '—'}</dd>
        <dt className="text-ink-muted">{PURCHASES_TEXT.payment}</dt>
        <dd className="text-ink">{purchase.payment === 'CASH' ? FORM_TEXT.cash : FORM_TEXT.credit}</dd>
      </dl>

      {purchase.no_bill ? (
        <div className="rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-[13.5px] text-danger-700" data-testid="no-bill-reason">
          <span className="font-semibold">{PURCHASES_TEXT.noBillReason}:</span> {purchase.no_bill_reason ?? '—'}
        </div>
      ) : null}

      <section aria-label={PURCHASES_TEXT.lines} className="flex flex-col gap-1.5">
        <h3 className="text-[13px] font-bold text-ink">{PURCHASES_TEXT.lines}</h3>
        <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-canvas">
          {purchase.lines.map(line => (
            <li key={line.id} className="flex flex-col gap-0.5 px-3 py-2.5">
              <span className="flex items-start justify-between gap-2">
                <ItemName name={line.item_name} nameUr={line.item_name_ur} />
                <span className="shrink-0 font-semibold tabular-nums text-ink">Rs {money(line.amount)}</span>
              </span>
              <span className="text-[12.5px] text-ink-secondary tabular-nums">
                {line.brand_name} · {qty(line.quantity)} {line.pack_uom_name} @ {money(line.rate)}
              </span>
              {!line.on_current_po ? <Badge tone="warning" className="self-start">{PURCHASES_TEXT.notOnPo}</Badge> : null}
              {purchase.over_bought_line_ids.includes(line.id) ? (
                <Badge tone="warning" className="self-start">
                  More than ordered
                </Badge>
              ) : null}
            </li>
          ))}
          <li className="flex items-center justify-between px-3 py-2.5 text-[14px]">
            <span className="font-semibold text-ink-secondary">{FORM_TEXT.total}</span>
            <span className="font-extrabold tabular-nums text-ink">Rs {money(purchase.total)}</span>
          </li>
        </ul>
      </section>

      {photoIds.length > 0 ? (
        <section aria-label={PURCHASES_TEXT.photos} className="flex flex-col gap-1.5">
          <h3 className="text-[13px] font-bold text-ink">{PURCHASES_TEXT.photos}</h3>
          <PhotoStrip ids={photoIds} />
        </section>
      ) : null}

      {purchase.note ? (
        <p className="text-[13.5px] text-ink">
          <span className="font-semibold">{PURCHASES_TEXT.note}:</span> {purchase.note}
        </p>
      ) : null}

      {purchase.status === 'RECEIVED' && purchase.received_at ? (
        <p className="rounded-control bg-success-50 px-3 py-2 text-[13.5px] text-success-700">
          {PURCHASES_TEXT.received(formatDateTime(purchase.received_at), purchase.received_by_name)}
          {purchase.receive_source === 'MANAGER_LINK' ? ' (linked by the Manager)' : ''}
        </p>
      ) : null}
      {purchase.status === 'CANCELLED' && purchase.cancelled_at ? (
        <p className="rounded-control bg-canvas-sunken px-3 py-2 text-[13.5px] text-ink-secondary">
          {PURCHASES_TEXT.cancelled(formatDateTime(purchase.cancelled_at), purchase.cancelled_by_name)}
          {purchase.cancel_reason ? ` — ${PURCHASES_TEXT.cancelReason}: ${purchase.cancel_reason}` : ''}
        </p>
      ) : null}
      {children}
    </div>
  );
}

/**
 * Cancel a submitted purchase with a reason (6.3; own, or a Manager with
 * purchaser.purchase.manage), or discard a draft (no reason).
 */
export function CancelPurchaseDialog({ purchase, onDone, onClose }: { purchase: Purchase; onDone: (updated: Purchase) => void; onClose: () => void }) {
  const draft = purchase.status === 'DRAFT';
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const id = useId();

  async function confirm() {
    let value: string | null = null;
    if (!draft) {
      const checked = checkFreeText(reason, 'Reason', { min: 3, max: 300 });
      if ('error' in checked) {
        setError(checked.error);
        return;
      }
      value = checked.value;
    }
    setSaving(true);
    setError(undefined);
    try {
      onDone(await cancelPurchase(purchase.id, value));
    } catch (failure) {
      setSaving(false);
      if (failure instanceof ApiError) {
        if (failure.code === 'PURCHASE_ALREADY_RECEIVED') setError('This purchase was already received by the store; it cannot be cancelled.');
        else if (failure.code === 'PURCHASE_ALREADY_CANCELLED') setError('This purchase is already cancelled.');
        else if (failure.code === 'CANCEL_REASON_REQUIRED') setError('Give the reason (3 to 300 characters).');
        else if (failure.code === 'VALIDATION_ERROR') setError(failure.issues?.[0]?.message ?? failure.message);
        else setError(describeStockError(failure));
      } else setError(describeStockError(failure));
    }
  }

  return (
    <Modal
      open
      title={draft ? PURCHASES_TEXT.discardTitle : PURCHASES_TEXT.cancelTitle}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {PURCHASES_TEXT.keep}
          </Button>
          <Button variant="danger" loading={saving} onClick={() => void confirm()}>
            {draft ? PURCHASES_TEXT.discard : PURCHASES_TEXT.cancelConfirm}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[14px] text-ink-secondary">{draft ? PURCHASES_TEXT.discardHint : PURCHASES_TEXT.cancelHint}</p>
        {!draft ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={id} className="text-xs font-semibold text-ink">
              {PURCHASES_TEXT.cancelReasonLabel} <span className="text-danger-600">*</span>
            </label>
            <textarea
              id={id}
              rows={2}
              value={reason}
              onChange={event => {
                setReason(oneLine(event.target.value));
                setError(undefined);
              }}
              className="rounded-control border border-line-strong px-3 py-2 text-[15px] outline-none focus:border-primary-500"
            />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
