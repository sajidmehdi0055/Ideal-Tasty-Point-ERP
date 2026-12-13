import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, ErrorState, LoadingState } from '../../design-system/components';
import { LIVE_REFETCH_DEBOUNCE_MS, useLiveRows, type LiveEvent } from '../../lib/live';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { describeStockError } from '../stock/format';
import { parseQuantity } from '../stock/quantity';
import { getPoPurchases } from './api';
import { money, qty } from './format';
import { MANAGER_TEXT, PURCHASES_TEXT } from './messages';
import type { PoMatchingLine, PoPurchases, Purchase, PurchaseLine } from './types';
import { ItemName, NoBillBadge, PhotoStrip, PurchaseDates, StatusChip, UrduName } from './ui';

/**
 * The per-line matching of a PO (pur-1-contract 6.6), read-only: ordered,
 * bought (submitted + received purchases), received by the store, still to
 * buy, and the difference received − bought-received (amber when not zero).
 */
export function MatchingTable({ lines }: { lines: readonly PoMatchingLine[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-[13px]" aria-label={MANAGER_TEXT.matching}>
        <thead>
          <tr className="border-b border-line text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">
            <th className="px-3 py-2">Item</th>
            <th className="px-3 py-2 text-right">Ordered</th>
            <th className="px-3 py-2 text-right">Bought</th>
            <th className="px-3 py-2 text-right">Received</th>
            <th className="px-3 py-2 text-right">To buy</th>
            <th className="px-3 py-2 text-right">Difference</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(line => {
            const difference = parseQuantity(line.difference_quantity) ?? 0n;
            return (
              <tr key={line.purchase_order_line_id} className="border-b border-line last:border-b-0" data-testid={`matching-${line.purchase_order_line_id}`}>
                <td className="px-3 py-2">
                  <span className="flex flex-col">
                    <ItemName name={line.item_name} nameUr={line.item_name_ur} />
                    <span className="text-[12px] text-ink-muted">
                      {line.brand_name} · {line.pack_uom_name}
                    </span>
                  </span>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{qty(line.ordered_quantity)}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {qty(line.bought_quantity)}
                  {line.over_bought ? (
                    <Badge tone="warning" className="ml-1.5">
                      over
                    </Badge>
                  ) : null}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{qty(line.received_quantity)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{qty(line.to_buy_quantity)}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {difference === 0n ? (
                    <span className="text-ink-muted">0</span>
                  ) : (
                    <span className="rounded bg-warning-50 px-1.5 py-0.5 font-semibold text-warning-700" title={`Store ${qty(line.received_quantity)} · purchaser (received) ${qty(line.bought_received_quantity)}`}>
                      {difference > 0n ? '+' : ''}
                      {qty(line.difference_quantity)}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PurchaseCard({ purchase }: { purchase: Purchase }) {
  const photoIds = [...purchase.photos].sort((a, b) => a.position - b.position).map(photo => photo.id);
  return (
    <li className="flex flex-col gap-2 rounded-card border border-line bg-canvas px-4 py-3" data-testid={`po-purchase-${purchase.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-ink">{purchase.purchase_number}</span>
        <span className="flex items-center gap-1.5">
          {purchase.no_bill ? <NoBillBadge /> : null}
          <StatusChip status={purchase.status} manager />
        </span>
      </div>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-secondary">
        <span>{purchase.purchaser_name}</span>
        <span className={purchase.shop_typed ? 'italic' : ''}>
          {purchase.shop_name ?? '—'}
          {purchase.shop_typed ? <span className="ml-1 not-italic text-ink-muted">({MANAGER_TEXT.notInList})</span> : null}
        </span>
        <PurchaseDates purchasedOn={purchase.purchased_on} submittedAt={purchase.submitted_at} backDated={purchase.back_dated} />
        <span className="font-semibold tabular-nums text-ink">Rs {money(purchase.total)}</span>
      </p>
      <ul className="flex flex-col gap-0.5 text-[12.5px] text-ink-secondary">
        {purchase.lines.map(line => (
          <li key={line.id} className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-ink">{line.item_name}</span>
            <UrduName value={line.item_name_ur} />
            <span className="tabular-nums">
              {qty(line.quantity)} {line.pack_uom_name} @ {money(line.rate)}
            </span>
          </li>
        ))}
      </ul>
      {purchase.no_bill && purchase.no_bill_reason ? (
        <p className="rounded-control bg-danger-50 px-2.5 py-1.5 text-[12.5px] text-danger-700">
          {PURCHASES_TEXT.noBillReason}: {purchase.no_bill_reason}
        </p>
      ) : null}
      <PhotoStrip ids={photoIds} size="sm" />
    </li>
  );
}

function NotOnPo({ lines }: { lines: readonly PurchaseLine[] }) {
  if (lines.length === 0) return null;
  return (
    <section aria-label={PURCHASES_TEXT.notOnPo} className="flex flex-col gap-1">
      <h4 className="text-[12px] font-semibold text-warning-700">{PURCHASES_TEXT.notOnPo}</h4>
      <ul className="text-[12.5px] text-ink-secondary">
        {lines.map(line => (
          <li key={line.id}>
            {line.item_name} <UrduName value={line.item_name_ur} /> · {line.brand_name} · {qty(line.quantity)} {line.pack_uom_name} @ {money(line.rate)}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The PO page tab "Purchases" (13.7, `purchaser.purchase.view_all`): one request (8.12), live PURCHASER_PURCHASE. */
export function PoPurchasesPanel({ poId, onLoaded }: { poId: string; onLoaded?: (data: PoPurchases) => void }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; data: PoPurchases }>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onLoadedRef = useRef(onLoaded);
  useEffect(() => {
    onLoadedRef.current = onLoaded;
  });

  useEffect(() => {
    let ignore = false;
    getPoPurchases(poId)
      .then(data => {
        if (ignore) return;
        setState({ status: 'live', data });
        onLoadedRef.current?.(data);
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [poId, token]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const reload = useCallback(() => setToken(value => value + 1), []);
  useExtraLiveTopics(['PURCHASER_PURCHASE']);
  useLiveRows('PURCHASER_PURCHASE', {
    onData: (event: LiveEvent) => {
      if ((event.fields as { purchase_order_id?: unknown }).purchase_order_id !== poId) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(reload, LIVE_REFETCH_DEBOUNCE_MS);
    },
    onReset: reload,
  });

  if (state.status === 'loading') return <LoadingState label="Loading purchaser purchases…" rows={3} />;
  if (state.status === 'error') return <ErrorState message={state.message} onRetry={reload} />;
  const { data } = state;
  return (
    <div className="flex flex-col gap-4 p-4" data-testid="po-purchases-panel">
      <p className="text-[13px] text-ink-secondary">
        Purchaser: <span className="font-semibold text-ink">{data.assigned_purchaser_name ?? 'nobody'}</span>
      </p>
      <section className="flex flex-col gap-2" aria-label={MANAGER_TEXT.matching}>
        <h4 className="text-[13px] font-bold text-ink">{MANAGER_TEXT.matching}</h4>
        <div className="rounded-card border border-line">
          <MatchingTable lines={data.lines} />
        </div>
      </section>
      <NotOnPo lines={data.not_on_po} />
      <section className="flex flex-col gap-2" aria-label="Purchaser entries">
        <h4 className="text-[13px] font-bold text-ink">Purchaser entries ({data.purchases.length})</h4>
        {data.purchases.length === 0 ? (
          <p className="text-[13px] text-ink-muted">No purchaser has submitted a purchase on this order yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {data.purchases.map(purchase => (
              <PurchaseCard key={purchase.id} purchase={purchase} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
