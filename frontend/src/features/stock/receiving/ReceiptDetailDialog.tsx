import { useEffect, useRef, useState } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { InfoIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { formatDateTime, formatQuantity } from '../../../lib/format';
import { lineName, lineUnit, unlabelledIds, type ItemLookup } from '../item-lookup';
import { describeStockError } from '../format';
import { getReceipt } from './api';
import { formatPlainDate } from './helpers';
import type { PackLookup } from './pack-lookup';
import type { GoodsReceipt, GoodsReceiptSummary } from './types';

type DetailState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; receipt: GoodsReceipt };

interface ReceiptDetailDialogProps {
  summary: GoodsReceiptSummary;
  /** "Main Store › Freezer 1" for the receipt's location. */
  locationLabel: string;
  items: ItemLookup;
  packs: PackLookup;
  /** An older server sent lines without names: the page then reads the pack lookups for the labels. */
  onUnlabelled?: () => void;
  onClose: () => void;
}

/** Read-only receipt with its lines (`GET /api/inventory/receipts/:id`). Receipts are never edited (ADR-0009 O-04). */
export function ReceiptDetailDialog({ summary, locationLabel, items, packs, onUnlabelled, onClose }: ReceiptDetailDialogProps) {
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [retry, setRetry] = useState(0);
  const can = useCan();
  const ensureItems = items.ensure;
  const unlabelledRef = useRef(onUnlabelled);
  useEffect(() => {
    unlabelledRef.current = onUnlabelled;
  });

  useEffect(() => {
    let ignore = false;
    getReceipt(summary.id)
      .then(receipt => {
        if (ignore) return;
        setState({ status: 'live', receipt });
        const unlabelled = unlabelledIds(receipt.lines);
        ensureItems(unlabelled);
        if (unlabelled.length > 0) unlabelledRef.current?.();
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [summary.id, retry, ensureItems]);

  const title = `Receipt · ${formatPlainDate(summary.receipt_date)} · ${summary.supplier_name}`;

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading receipt…" rows={3} />;
  else if (state.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load this receipt"
        message={state.message}
        onRetry={() => {
          setState({ status: 'loading' });
          setRetry(token => token + 1);
        }}
      />
    );
  } else {
    const { receipt } = state;
    // Mahir 4.1 F-5: cost columns only for item.cost.view, and only when the server sent the figures.
    const showCost = can('item.cost.view') && receipt.lines.some(line => line.cost);
    body = (
      <div className="flex flex-col gap-4">
        <dl className="grid grid-cols-[130px_1fr] gap-x-2 gap-y-2 rounded-control bg-canvas-sunken px-3.5 py-3 text-xs leading-[normal]">
          <dt className="text-ink-muted">Receipt date</dt>
          <dd className="text-[13px] font-medium text-ink">{formatPlainDate(receipt.receipt_date)}</dd>
          <dt className="text-ink-muted">Supplier</dt>
          <dd className="text-[13px] font-semibold text-ink">{summary.supplier_name}</dd>
          <dt className="text-ink-muted">Received at</dt>
          <dd className="text-[13px] font-medium text-ink">{locationLabel}</dd>
          <dt className="text-ink-muted">Supplier bill no.</dt>
          <dd className="text-[13px] font-medium text-ink">{receipt.supplier_bill_no ?? '—'}</dd>
          <dt className="text-ink-muted">Purchase order</dt>
          <dd className="text-[13px] font-medium text-ink">
            {receipt.purchase_order_id ? (summary.po_number ?? 'Linked order') : <Badge>Direct receipt</Badge>}
          </dd>
          <dt className="text-ink-muted">Recorded</dt>
          <dd className="text-[13px] font-medium text-ink">{formatDateTime(receipt.created_at)}</dd>
        </dl>

        <div className="overflow-x-auto rounded-control border border-line">
          <table className={`w-full text-left text-xs ${showCost ? 'min-w-[760px]' : 'min-w-[540px]'}`}>
            <caption className="sr-only">Receipt lines</caption>
            <thead className="bg-canvas-sunken text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
              <tr>
                <th scope="col" className="w-8 px-3 py-2">
                  #
                </th>
                <th scope="col" className="px-3 py-2">
                  Item · pack
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  Packs
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  In stock
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  Rate / pack
                </th>
                {showCost ? (
                  <>
                    <th scope="col" className="px-3 py-2 text-right">
                      Unit rate
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      Avg cost: pehle → baad
                    </th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {receipt.lines.map(line => {
                const unit = lineUnit(line, items);
                return (
                  <tr key={line.id}>
                    <td className="px-3 py-2 tabular-nums text-ink-muted">{line.line_no}</td>
                    <td className="max-w-0 px-3 py-2">
                      <span className="block truncate text-[13px] font-semibold text-ink">{lineName(line, items)}</span>
                      <span className="block truncate text-ink-muted">
                        {line.brand_name && line.pack_uom_name
                          ? `${line.brand_name} · ${line.pack_uom_name} of ${formatQuantity(line.conversion_factor).text}${unit ? ` ${unit}` : ''}`
                          : packs.state.status === 'live'
                          ? packs.packLabel(line.pack_variant_id, unit)
                          : `1 pack = ${formatQuantity(line.conversion_factor).text}${unit ? ` ${unit}` : ''}`}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-[13px] font-semibold text-ink">
                      {formatQuantity(line.pack_quantity).text}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-ink-secondary" title={formatQuantity(line.base_quantity).full}>
                      {formatQuantity(line.base_quantity).text} {unit}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-ink">{formatQuantity(line.rate).text}</td>
                    {showCost ? (
                      line.cost ? (
                        <>
                          <td className="px-3 py-2 text-right tabular-nums text-ink-secondary" title={formatQuantity(line.cost.unit_rate).full}>
                            {formatQuantity(line.cost.unit_rate).text}
                            {unit ? <span className="text-ink-muted"> / {unit}</span> : null}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                            <span className="text-ink-secondary">{line.cost.avg_before ? formatQuantity(line.cost.avg_before).text : 'none'}</span>
                            {' → '}
                            <span className="font-semibold text-ink">{formatQuantity(line.cost.avg_after).text}</span>
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="px-3 py-2 text-right text-ink-muted">—</td>
                          <td className="px-3 py-2 text-right text-ink-muted">—</td>
                        </>
                      )
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          Receipts are final and cannot be edited or deleted. To correct a quantity, use Adjust on the item's balance in the
          Stock Ledger.
        </p>
      </div>
    );
  }

  return (
    <Modal open size="medium" title={title} onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      {body}
    </Modal>
  );
}
