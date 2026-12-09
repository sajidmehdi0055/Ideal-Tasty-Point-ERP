import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { ArrowRightIcon, InfoIcon } from '../../../design-system/icons';
import { formatDateTime, formatQuantity } from '../../../lib/format';
import { isNewer, LIVE_REFETCH_DEBOUNCE_MS } from '../../../lib/live';
import { lineName, lineUnit, unlabelledIds, type ItemLookup } from '../item-lookup';
import { describeStockError } from '../format';
import { parseQuantity } from '../quantity';
import { getTransfer } from './api';
import { TransferStatusBadge } from './TransferStatusBadge';
import type { StockTransfer, StockTransferSummary } from './types';

type DetailState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; transfer: StockTransfer };

interface TransferDetailDialogProps {
  summary: StockTransferSummary;
  fromLabel: string;
  toLabel: string;
  items: ItemLookup;
  canReceive: boolean;
  canCancel: boolean;
  onReceive: (transfer: StockTransfer) => void;
  onCancel: (transfer: StockTransfer) => void;
  onClose: () => void;
}

/** Read-only transfer with its lines (`GET /api/inventory/transfers/:id`), plus Receive / Cancel while in transit. */
export function TransferDetailDialog({
  summary,
  fromLabel,
  toLabel,
  items,
  canReceive,
  canCancel,
  onReceive,
  onCancel,
  onClose,
}: TransferDetailDialogProps) {
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [retry, setRetry] = useState(0);
  const ensureItems = items.ensure;

  useEffect(() => {
    let ignore = false;
    getTransfer(summary.id)
      .then(transfer => {
        if (ignore) return;
        // An older answer never replaces a newer transfer on screen (design 7.2).
        setState(current =>
          current.status === 'live' && current.transfer.id === transfer.id && isNewer(current.transfer.live_version, transfer.live_version)
            ? current
            : { status: 'live', transfer },
        );
        ensureItems(unlabelledIds(transfer.lines));
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [summary.id, retry, ensureItems]);

  // Live data (design 7.3): the list row became newer than the transfer shown
  // (someone received or cancelled it): read this one transfer again, debounced.
  const shownVersion = state.status === 'live' ? state.transfer.live_version : undefined;
  const stale = state.status === 'live' && isNewer(summary.live_version, shownVersion);
  useEffect(() => {
    if (!stale) return;
    const timer = setTimeout(() => setRetry(token => token + 1), LIVE_REFETCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [stale, summary.live_version]);

  const transfer = state.status === 'live' ? state.transfer : null;
  const inTransit = transfer?.status === 'SENT';

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading transfer…" rows={3} />;
  else if (state.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load this transfer"
        message={state.message}
        onRetry={() => {
          setState({ status: 'loading' });
          setRetry(token => token + 1);
        }}
      />
    );
  } else {
    const { transfer: detail } = state;
    const final = detail.status !== 'SENT';
    body = (
      <div className="flex flex-col gap-4">
        <dl className="grid grid-cols-[120px_1fr] gap-x-2 gap-y-2 rounded-control bg-canvas-sunken px-3.5 py-3 text-xs leading-[normal]">
          <dt className="text-ink-muted">Status</dt>
          <dd>
            <TransferStatusBadge status={detail.status} />
          </dd>
          <dt className="text-ink-muted">Route</dt>
          <dd className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-ink">
            {fromLabel}
            <ArrowRightIcon className="h-3.5 w-3.5 text-ink-muted" />
            {toLabel}
          </dd>
          {detail.requisition_number ? (
            <>
              <dt className="text-ink-muted">Demand</dt>
              <dd className="text-[13px] font-medium text-ink">
                {detail.stock_requisition_id ? (
                  <Link to={`/stock/demands/${detail.stock_requisition_id}`} className="underline-offset-2 hover:underline">
                    {detail.requisition_number}
                  </Link>
                ) : (
                  detail.requisition_number
                )}
              </dd>
            </>
          ) : null}
          <dt className="text-ink-muted">Sent</dt>
          <dd className="text-[13px] font-medium text-ink">{formatDateTime(detail.created_at)}</dd>
          {final ? (
            <>
              <dt className="text-ink-muted">{detail.status === 'RECEIVED' ? 'Received' : 'Cancelled'}</dt>
              <dd className="text-[13px] font-medium text-ink">{formatDateTime(detail.updated_at)}</dd>
            </>
          ) : null}
          {detail.status === 'CANCELLED' ? (
            <>
              <dt className="text-ink-muted">Reason</dt>
              <dd className="text-[13px] font-medium text-ink">{detail.status_reason ?? '—'}</dd>
            </>
          ) : null}
        </dl>

        <div className="overflow-x-auto rounded-control border border-line">
          <table className="w-full min-w-[540px] text-left text-xs">
            <caption className="sr-only">Transfer lines</caption>
            <thead className="bg-canvas-sunken text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
              <tr>
                <th scope="col" className="w-8 px-3 py-2">
                  #
                </th>
                <th scope="col" className="px-3 py-2">
                  Item
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  Sent
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {detail.status === 'CANCELLED' ? 'Returned' : 'Received'}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  Difference
                </th>
                <th scope="col" className="px-3 py-2">
                  Reason
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {detail.lines.map(line => {
                const unit = lineUnit(line, items);
                // Received − sent: a shortage (variance) is negative, an extra (ADR-0018) positive.
                const shortage = line.variance_quantity !== null && (parseQuantity(line.variance_quantity) ?? 0n) > 0n;
                const extra = line.excess_quantity !== null && (parseQuantity(line.excess_quantity) ?? 0n) > 0n;
                const settled =
                  detail.status === 'CANCELLED'
                    ? formatQuantity(line.sent_quantity).text
                    : line.received_quantity !== null
                      ? formatQuantity(line.received_quantity).text
                      : '—';
                return (
                  <tr key={line.id}>
                    <td className="px-3 py-2 tabular-nums text-ink-muted">{line.line_no}</td>
                    <td className="max-w-0 truncate px-3 py-2 text-[13px] font-semibold text-ink">{lineName(line, items)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-ink">
                      {formatQuantity(line.sent_quantity).text} {unit}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-ink">
                      {settled}
                      {settled !== '—' ? ` ${unit}` : ''}
                    </td>
                    <td
                      className={`px-3 py-2 text-right tabular-nums ${
                        shortage ? 'font-semibold text-warning-700' : extra ? 'font-semibold text-info-700' : 'text-ink-muted'
                      }`}
                    >
                      {shortage && line.variance_quantity
                        ? `−${formatQuantity(line.variance_quantity).text} ${unit}`
                        : extra && line.excess_quantity
                          ? `+${formatQuantity(line.excess_quantity).text} ${unit}`
                          : '—'}
                    </td>
                    <td className="max-w-0 truncate px-3 py-2 text-ink-secondary" title={line.variance_reason ?? undefined}>
                      {line.variance_reason ?? '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          {detail.status === 'SENT'
            ? `In transit: the stock has left ${fromLabel} and is added to ${toLabel} only when received.`
            : detail.status === 'RECEIVED'
              ? 'Received transfers are final. A shortage does not go back to any location; an extra was taken out of the sending location. Mistakes are corrected with a reverse transfer or a stock adjustment.'
              : `Cancelled: the full sent quantity went back to ${fromLabel}. Cancelled transfers are final.`}
        </p>
      </div>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={`Transfer ${summary.transfer_number}`}
      onClose={onClose}
      footer={
        <>
          {transfer && inTransit && canCancel ? (
            <Button variant="danger-text" onClick={() => onCancel(transfer)} className="mr-auto">
              Cancel transfer
            </Button>
          ) : null}
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {transfer && inTransit && canReceive ? (
            <Button onClick={() => onReceive(transfer)} className="font-semibold">
              Receive
            </Button>
          ) : null}
        </>
      }
    >
      {body}
    </Modal>
  );
}
