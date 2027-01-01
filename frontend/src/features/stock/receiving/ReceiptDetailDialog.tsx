import { PartsTable } from '../../purchasing/payment-parts/PartsTable';
import { useEffect, useRef, useState } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal, type BadgeTone } from '../../../design-system/components';
import { InfoIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { formatDateTime, formatQuantity } from '../../../lib/format';
import { lineName, lineUnit, unlabelledIds, type ItemLookup } from '../item-lookup';
import { describeStockError } from '../format';
import { PurchaseReturnDialog } from '../purchase-returns/PurchaseReturnDialog';
import type { PurchaseReturnView } from '../purchase-returns/types';
import { getReceipt } from './api';
import { BillFiles } from './components/BillFiles';
import { parseQuantity } from '../quantity';
import { formatGrNumber, formatPlainDate, formatRsText } from './helpers';
import type { PackLookup } from './pack-lookup';
import {
  PAYMENT_STATUS_LABELS,
  type ChequeState,
  type BillFile,
  type GoodsReceipt,
  type GoodsReceiptSummary,
  type PaymentStatus,
  type PurchaseBillView,
} from './types';

/** What the detail needs from a list row (a receipt row, or a purchase bill row with `receipt_id` as `id`). */
export type ReceiptHeader = Pick<GoodsReceiptSummary, 'id' | 'receipt_date' | 'supplier_name' | 'po_number'>;

const STATUS_TONES: Record<PaymentStatus, BadgeTone> = { UNPAID: 'neutral', PARTLY: 'info', PAID: 'success' };
const CHEQUE_CHIP: Record<ChequeState, { label: string; tone: BadgeTone }> = {
  TO_CLEAR: { label: 'Cheque clear hona baqi', tone: 'warning' },
  CLEARED: { label: 'Cheque clear', tone: 'success' },
  BOUNCED: { label: 'Cheque bounce', tone: 'danger' },
};

/**
 * Mahir 4.4: what was given at receiving, and the state of its cheque. Not whether the bill is settled. A bounced
 * cheque gave nothing (the supplier ledger still owes it), so its "given" badge is never green (health check
 * 2026-12-24, row 1).
 */
export function PaymentStatusBadge({ status, cheque }: { status: PaymentStatus; cheque?: ChequeState | null | undefined }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={cheque === 'BOUNCED' ? 'neutral' : STATUS_TONES[status]} dot>
        {PAYMENT_STATUS_LABELS[status]}
      </Badge>
      {cheque ? <Badge tone={CHEQUE_CHIP[cheque].tone}>{CHEQUE_CHIP[cheque].label}</Badge> : null}
    </span>
  );
}

type DetailState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; receipt: GoodsReceipt };

interface ReceiptDetailDialogProps {
  summary: ReceiptHeader;
  /** "Main Store › Freezer 1" for the receipt's location. */
  locationLabel: string;
  items: ItemLookup;
  packs: PackLookup;
  /** An older server sent lines without names: the page then reads the pack lookups for the labels. */
  onUnlabelled?: () => void;
  /** Mahir 4.2: a file was added to the bill (the bills list updates its row). */
  onBillChanged?: (bill: PurchaseBillView) => void;
  /** Mahir 4.3: a return was saved from this receipt (the bills list updates its row). */
  onReturned?: (saved: PurchaseReturnView, billId: string) => void;
  onClose: () => void;
}

/** Read-only receipt with its lines (`GET /api/inventory/receipts/:id`). Receipts are never edited (ADR-0009 O-04). */
export function ReceiptDetailDialog({ summary, locationLabel, items, packs, onUnlabelled, onBillChanged, onReturned, onClose }: ReceiptDetailDialogProps) {
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [retry, setRetry] = useState(0);
  const [returning, setReturning] = useState(false);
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

  // The loaded receipt's own date; before it loads, the caller's (none when the caller does not know it, Mahir 4.4).
  const receiptDate = state.status === 'live' ? state.receipt.receipt_date : summary.receipt_date;
  // A caller with only the receipt's id (a link) has no name either (Mahir 10.4b).
  const supplierName = summary.supplier_name || (state.status === 'live' ? (state.receipt.supplier_name ?? '') : '');
  const title = ['Receipt', receiptDate ? formatPlainDate(receiptDate) : '', supplierName].filter(Boolean).join(' · ');
  // Mahir 4.3 F-4 (PKQ-145, PKQ-148): returns by purchase.return holders, only of a receipt with a 4.2 bill.
  const canReturn = can('purchase.return') && state.status === 'live' && state.receipt.bill !== undefined;

  if (returning) {
    return (
      <PurchaseReturnDialog
        receiptId={summary.id}
        onSaved={saved => {
          if (state.status === 'live' && state.receipt.bill) onReturned?.(saved, state.receipt.bill.id);
        }}
        onClose={() => {
          setReturning(false);
          // The receipt is read again so "Returned" shows the saved return.
          setRetry(token => token + 1);
        }}
      />
    );
  }

  function filesAdded(added: BillFile[]) {
    if (state.status !== 'live' || !state.receipt.bill) return;
    const bill = { ...state.receipt.bill, files: [...state.receipt.bill.files, ...added] };
    setState({ status: 'live', receipt: { ...state.receipt, bill } });
    onBillChanged?.(bill);
  }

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
    // The landed unit cost (4.2: cost.unit_rate) only for item.cost.view, and only when the server sent the figures.
    const showCost = can('item.cost.view') && receipt.lines.some(line => line.cost);
    // Mahir 4.2 F-2: amounts and the bill's shares when the server sent them (purchase.view).
    const showAmount = receipt.lines.some(line => line.amount !== undefined);
    const showShares = receipt.lines.some(line => line.bill_shares);
    const showReturned = receipt.lines.some(line => line.returned_pack_quantity !== undefined);
    const { bill } = receipt;
    body = (
      <div className="flex flex-col gap-4">
        <dl className="grid grid-cols-[130px_1fr] gap-x-2 gap-y-2 rounded-control bg-canvas-sunken px-3.5 py-3 text-xs leading-[normal]">
          <dt className="text-ink-muted">Receipt date</dt>
          <dd className="text-[13px] font-medium text-ink">{formatPlainDate(receipt.receipt_date)}</dd>
          <dt className="text-ink-muted">Supplier</dt>
          <dd className="text-[13px] font-semibold text-ink">{supplierName}</dd>
          <dt className="text-ink-muted">Received at</dt>
          <dd className="text-[13px] font-medium text-ink">{receipt.location_name ?? locationLabel}</dd>
          <dt className="text-ink-muted">Supplier bill no.</dt>
          <dd className="text-[13px] font-medium text-ink">{receipt.supplier_bill_no ?? '—'}</dd>
          <dt className="text-ink-muted">Purchase order</dt>
          <dd className="text-[13px] font-medium text-ink">
            {receipt.purchase_order_id ? (summary.po_number ?? 'Linked order') : <Badge>Direct receipt</Badge>}
          </dd>
          <dt className="text-ink-muted">Recorded</dt>
          <dd className="text-[13px] font-medium text-ink">{formatDateTime(receipt.created_at)}</dd>
        </dl>

        {bill ? <BillBlock bill={bill} /> : null}

        {/* No forced table width: the item name wraps in its column and the figures keep one line, so item, packs and stock
            are in view at once; the money columns to the right scroll sideways when the window is narrower than they are. */}
        <div className="overflow-x-auto rounded-control border border-line">
          <table className="w-full text-left text-xs [&_td]:whitespace-nowrap [&_th]:align-bottom">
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
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-right">
                  In stock
                </th>
                {showReturned ? (
                  <th scope="col" className="px-3 py-2 text-right">
                    Returned
                  </th>
                ) : null}
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-right">
                  Rate / pack
                </th>
                {showAmount ? (
                  <th scope="col" className="px-3 py-2 text-right">
                    Amount
                  </th>
                ) : null}
                {showShares ? (
                  <>
                    <th scope="col" className="px-3 py-2 text-right">
                      Discount share
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      Tax share
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      Charges share
                    </th>
                  </>
                ) : null}
                {showCost ? (
                  <>
                    <th scope="col" className="bg-primary-50 px-3 py-2 text-right text-primary-700">
                      Asal qeemat / unit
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
                    <td className="min-w-44 px-3 py-2 whitespace-normal!">
                      <span className="block break-words text-[13px] font-semibold text-ink">{lineName(line, items)}</span>
                      <span className="block break-words text-ink-muted">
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
                    {showReturned ? (
                      <td className="px-3 py-2 text-right tabular-nums text-ink-secondary">
                        {line.returned_pack_quantity && parseQuantity(line.returned_pack_quantity) ? formatQuantity(line.returned_pack_quantity).text : '—'}
                      </td>
                    ) : null}
                    <td className="px-3 py-2 text-right tabular-nums text-ink">{formatQuantity(line.rate).text}</td>
                    {showAmount ? (
                      <td className="px-3 py-2 text-right tabular-nums text-ink">{line.amount ? formatRsText(line.amount) : '—'}</td>
                    ) : null}
                    {showShares ? (
                      line.bill_shares ? (
                        <>
                          <td className="px-3 py-2 text-right tabular-nums text-ink-secondary">{formatRsText(line.bill_shares.discount_share)}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-ink-secondary">{formatRsText(line.bill_shares.tax_share)}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-ink-secondary">{formatRsText(line.bill_shares.charges_share)}</td>
                        </>
                      ) : (
                        <>
                          <td className="px-3 py-2 text-right text-ink-muted">—</td>
                          <td className="px-3 py-2 text-right text-ink-muted">—</td>
                          <td className="px-3 py-2 text-right text-ink-muted">—</td>
                        </>
                      )
                    ) : null}
                    {showCost ? (
                      line.cost ? (
                        <>
                          <td className="bg-primary-50 px-3 py-2 text-right tabular-nums font-semibold text-ink" title={formatQuantity(line.cost.unit_rate).full}>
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

        {showCost && bill ? (
          <p className="text-[11px] leading-[15px] text-ink-muted">
            Asal qeemat = rate − discount ka hissa + kiraye ka hissa, per base unit; tax is kept apart. The average cost is made from it.
          </p>
        ) : null}

        {bill ? (
          <BillFiles
            billId={bill.id}
            label={formatGrNumber(bill.gr_number)}
            files={bill.files}
            canAdd={can('receipt.create') && can('purchase.view')}
            onAdded={filesAdded}
          />
        ) : null}

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          Receipts are final and cannot be edited or deleted. To correct a quantity, use Adjust on the item's balance in the
          Stock Ledger{canReturn ? '; goods sent back to the supplier are recorded with Return goods' : ''}.
        </p>
      </div>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={title}
      onClose={onClose}
      footer={
        <>
          {canReturn ? (
            <Button variant="secondary" onClick={() => setReturning(true)}>
              Return goods
            </Button>
          ) : null}
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {body}
    </Modal>
  );
}

/** Mahir 4.2 F-2: the bill's figures as the server saved them. */
function BillBlock({ bill }: { bill: PurchaseBillView }) {
  const row = (label: string, value: string, strong = false) => (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-ink-muted">{label}</dt>
      <dd className={`tabular-nums ${strong ? 'text-[14px] font-extrabold text-ink' : 'text-[13px] font-medium text-ink'}`}>{value}</dd>
    </div>
  );
  return (
    <section aria-label="Purchase bill" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <dl className="flex flex-col gap-1.5 rounded-control border border-line px-3.5 py-3 text-xs">
        {row('GR no.', formatGrNumber(bill.gr_number))}
        {row('Items ki raqam', formatRsText(bill.items_amount))}
        {row(bill.discount_type === 'PERCENT' ? `Discount (${bill.discount_value}%)` : 'Discount', formatRsText(bill.discount_amount))}
        {row('Tax (GST)', formatRsText(bill.tax_amount))}
        {row('Kiraya / doosre kharche', formatRsText(bill.other_charges))}
        <div className="border-t border-line pt-1.5">{row('Bill total', formatRsText(bill.bill_total), true)}</div>
      </dl>
      <dl className="flex flex-col gap-1.5 rounded-control border border-line px-3.5 py-3 text-xs">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-ink-muted">Payment</dt>
          <dd>
            <PaymentStatusBadge status={bill.payment_status} cheque={bill.cheque_state} />
          </dd>
        </div>
        {row('Maal lete waqt diya', formatRsText(bill.amount_paid))}
        {bill.returned_value !== undefined && parseQuantity(bill.returned_value) ? row('Maal wapas (returns)', formatRsText(bill.returned_value)) : null}
      </dl>
      {bill.payments.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
          <h3 className="text-[13px] font-bold text-ink">Maal lete waqt diya, kahan se</h3>
          <PartsTable label="Maal lete waqt diya" parts={bill.payments} />
        </div>
      ) : null}
    </section>
  );
}
