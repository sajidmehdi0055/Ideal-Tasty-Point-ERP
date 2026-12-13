import { useEffect, useId, useState } from 'react';
import { Button, Modal, Spinner } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { formatDateTime } from '../../lib/format';
import { describeStockError } from '../stock/format';
import { listReceiptPage } from '../stock/receiving/api';
import type { GoodsReceiptSummary } from '../stock/receiving/types';
import { linkReceipt } from './api';
import { addDays, formatDay, karachiToday } from './format';
import { MANAGER_TEXT } from './messages';
import type { Purchase } from './types';

/** How far back the picker lists direct receipts (contract 6.5: "recent direct receipts"). */
export const DIRECT_RECEIPT_DAYS = 30;

/**
 * Manager link (pur-1-contract 6.5, 8.11; purchaser.purchase.manage): pick
 * one of the PO's receipts or a recent direct receipt (existing receipts
 * list, receipt.view) and link the SUBMITTED purchase to it.
 */
export function LinkReceiptDialog({ purchase, onDone, onClose, now }: { purchase: Purchase; onDone: (updated: Purchase) => void; onClose: () => void; now?: Date | undefined }) {
  const name = useId();
  const [poReceipts, setPoReceipts] = useState<GoodsReceiptSummary[] | null>(null);
  const [direct, setDirect] = useState<GoodsReceiptSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string>();
  const [chosen, setChosen] = useState('');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let ignore = false;
    const from = addDays(karachiToday(now), -DIRECT_RECEIPT_DAYS);
    Promise.all([
      listReceiptPage({ purchase_order_id: purchase.purchase_order_id, limit: 50 }),
      listReceiptPage({ origin: 'direct', date_from: from, limit: 50 }),
    ])
      .then(([byPo, recent]) => {
        if (ignore) return;
        setPoReceipts(byPo.rows);
        setDirect(recent.rows);
      })
      .catch((failure: unknown) => {
        if (!ignore) setLoadError(describeStockError(failure));
      });
    return () => {
      ignore = true;
    };
  }, [purchase.purchase_order_id, now]);

  async function save() {
    if (!chosen) {
      setError('Choose a receipt.');
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      onDone(await linkReceipt(purchase.id, chosen));
    } catch (failure) {
      setSaving(false);
      if (failure instanceof ApiError && failure.code === 'RECEIPT_NOT_LINKABLE') setError('This receipt belongs to another purchase order. Choose a receipt of this order or a direct receipt.');
      else if (failure instanceof ApiError && failure.code === 'PURCHASE_NOT_RECEIVABLE') setError('This purchase is no longer waiting (received or cancelled). Close and refresh.');
      else if (failure instanceof ApiError && failure.code === 'RECEIPT_NOT_FOUND') setError('This receipt was not found in your branch.');
      else setError(describeStockError(failure));
    }
  }

  const option = (receipt: GoodsReceiptSummary) => (
    <label key={receipt.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-canvas-hover">
      <input type="radio" name={name} value={receipt.id} checked={chosen === receipt.id} onChange={() => setChosen(receipt.id)} className="h-4 w-4 accent-action" />
      <span className="flex min-w-0 flex-col">
        <span className="text-[13.5px] font-semibold text-ink">
          {formatDay(receipt.receipt_date)} · {receipt.supplier_name}
          {receipt.po_number ? ` · ${receipt.po_number}` : ''}
        </span>
        <span className="text-[12px] text-ink-muted">
          {receipt.supplier_bill_no ? `Bill ${receipt.supplier_bill_no} · ` : ''}
          {receipt.line_count} lines · {receipt.location_name} · recorded {formatDateTime(receipt.created_at)}
        </span>
      </span>
    </label>
  );

  return (
    <Modal
      open
      size="medium"
      title={MANAGER_TEXT.linkTitle(purchase.purchase_number)}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button loading={saving} onClick={() => void save()}>
            {MANAGER_TEXT.linkSave}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-secondary">{MANAGER_TEXT.linkHint}</p>
        {loadError ? (
          <p role="alert" className="text-[13px] text-danger-700">
            {loadError}
          </p>
        ) : poReceipts === null || direct === null ? (
          <Spinner />
        ) : (
          <>
            <fieldset className="flex flex-col rounded-control border border-line">
              <legend className="px-1 text-xs font-semibold text-ink">{MANAGER_TEXT.linkPoReceipts}</legend>
              {poReceipts.length === 0 ? <p className="px-3 py-2 text-[13px] text-ink-muted">{MANAGER_TEXT.linkNone}</p> : poReceipts.map(option)}
            </fieldset>
            <fieldset className="flex flex-col rounded-control border border-line">
              <legend className="px-1 text-xs font-semibold text-ink">{MANAGER_TEXT.linkDirect}</legend>
              {direct.length === 0 ? <p className="px-3 py-2 text-[13px] text-ink-muted">{MANAGER_TEXT.linkNone}</p> : direct.map(option)}
            </fieldset>
          </>
        )}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
