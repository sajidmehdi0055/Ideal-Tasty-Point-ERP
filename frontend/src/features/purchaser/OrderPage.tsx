import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Button, ErrorState, getButtonClassName, LoadingState, NoAccessState } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCan, useCurrentUser } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatTime, unitLabel } from '../../lib/format';
import { LIVE_REFETCH_DEBOUNCE_MS, useLiveRows, type LiveEvent } from '../../lib/live';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { describeStockError } from '../stock/format';
import { getMyOrder } from './api';
import type { PurchaserPoLive } from './extra-types';
import { formatDay, formatShortDay, money, qty } from './format';
import { forget, recall, remember } from './memory';
import { ORDER_TEXT, ORDERS_TEXT } from './messages';
import type { AssignedOrder, AssignedOrderLine } from './types';
import { Banner, ItemName, PurchaseDates, StatusChip } from './ui';

type Status = { kind: 'loading' } | { kind: 'live' } | { kind: 'gone' } | { kind: 'error'; message: string; offline: boolean };

/** "Bag × 20 kg": the pack unit and how much of the base unit it holds. */
export function packText(line: Pick<AssignedOrderLine, 'pack_uom_name' | 'conversion_factor' | 'base_uom'>): string {
  return `${line.pack_uom_name} × ${qty(line.conversion_factor)} ${unitLabel(line.base_uom)}`;
}

/** 13.3 the order (`/buy/orders/:poId`): one request (8.4); stock / prices only when the answer has them. */
export function OrderPage() {
  const can = useCan();
  const { poId = '' } = useParams<{ poId: string }>();
  if (!can('purchaser.po.view')) return <NoAccessState title="No access to purchase orders" who="" message={NO_PERMISSION_MESSAGE} />;
  return <Order key={poId} poId={poId} canRecord={can('purchaser.purchase.record')} />;
}

function Order({ poId, canRecord }: { poId: string; canRecord: boolean }) {
  const user = useCurrentUser();
  const memoryKey = `order:${user.id}:${poId}`;
  const [order, setOrder] = useState<AssignedOrder | null>(() => recall<AssignedOrder>(memoryKey)?.value ?? null);
  const [loadedAt, setLoadedAt] = useState<string | null>(() => recall<AssignedOrder>(memoryKey)?.at ?? null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [token, setToken] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let ignore = false;
    getMyOrder(poId)
      .then(answer => {
        if (ignore) return;
        const at = new Date();
        remember(memoryKey, answer, at);
        setOrder(answer);
        setLoadedAt(at.toISOString());
        setStatus({ kind: 'live' });
      })
      .catch((error: unknown) => {
        if (ignore) return;
        if (error instanceof ApiError && error.status === 404) {
          forget(memoryKey);
          setOrder(null);
          setStatus({ kind: 'gone' });
          return;
        }
        const offline = error instanceof ApiError && error.code === 'NETWORK_ERROR';
        setStatus({ kind: 'error', offline, message: describeStockError(error) });
      })
      .finally(() => {
        if (!ignore) setRefreshing(false);
      });
    return () => {
      ignore = true;
    };
  }, [poId, memoryKey, token]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const reload = useCallback(() => setToken(value => value + 1), []);
  const reloadSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      reload();
    }, LIVE_REFETCH_DEBOUNCE_MS);
  }, [reload]);

  useExtraLiveTopics(['PURCHASER_PO', 'PURCHASER_PURCHASE'], hello => {
    if (hello.fresh) reload();
  });
  // A PURCHASER_PO event for this PO (a receipt, an edit, a reassignment) re-reads the order (13.3, 10.1).
  useLiveRows('PURCHASER_PO', {
    onData: (event: LiveEvent) => {
      const fields = event.fields as unknown as PurchaserPoLive;
      if (fields.purchase_order_id !== poId) return;
      if (!fields.assigned) {
        forget(memoryKey);
        setOrder(null);
        setStatus({ kind: 'gone' });
        return;
      }
      reloadSoon();
    },
    onReset: reload,
  });
  // His own purchase on this PO changed (received by the store, cancelled by the Manager).
  useLiveRows('PURCHASER_PURCHASE', {
    onData: (event: LiveEvent) => {
      if ((event.fields as { purchase_order_id?: unknown }).purchase_order_id === poId) reloadSoon();
    },
  });

  const back = (
    <Link to="/buy" className="flex min-h-11 items-center self-start text-[14px] font-semibold text-ink-secondary hover:text-ink">
      {ORDER_TEXT.back}
    </Link>
  );

  if (status.kind === 'gone') {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <div className="rounded-card border border-line bg-canvas">
          <ErrorState title="Order not on your list" message={ORDER_TEXT.notFound} />
        </div>
      </div>
    );
  }

  const banner =
    status.kind === 'error' ? (
      status.offline ? (
        <Banner>{order && loadedAt ? ORDERS_TEXT.offline(formatTime(loadedAt)) : ORDERS_TEXT.offlineNoList}</Banner>
      ) : order ? (
        <Banner tone="danger">{status.message}</Banner>
      ) : null
    ) : null;

  if (!order) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        {banner}
        <div className="rounded-card border border-line bg-canvas">
          {status.kind === 'error' ? <ErrorState message={status.offline ? ORDERS_TEXT.offlineNoList : status.message} onRetry={reload} /> : <LoadingState label={ORDER_TEXT.loading} />}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {back}
      {banner}
      <section className="flex flex-col gap-1 rounded-card border border-line bg-canvas px-4 py-3 shadow-card" aria-label="Order">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[18px] font-extrabold text-ink">{order.po_number}</h2>
          <Button
            variant="secondary"
            size="sm"
            className="min-h-11"
            loading={refreshing}
            onClick={() => {
              setRefreshing(true);
              reload();
            }}
          >
            {refreshing ? ORDER_TEXT.refreshing : ORDER_TEXT.refresh}
          </Button>
        </div>
        <p className="text-[14px] text-ink-secondary">{order.supplier_name}</p>
        <p className="text-[13px] text-ink-muted tabular-nums">{ORDERS_TEXT.ordered(formatDay(order.order_date))}</p>
      </section>

      <ul className="flex flex-col gap-2.5" aria-label="Order lines">
        {order.lines.map(line => (
          <OrderLineCard key={line.purchase_order_line_id} line={line} readAt={order.read_at} />
        ))}
      </ul>

      <section aria-label={ORDER_TEXT.myPurchases} className="flex flex-col gap-2">
        <h3 className="px-1 text-[13px] font-bold text-ink">{ORDER_TEXT.myPurchases}</h3>
        {order.my_purchases.length === 0 ? (
          <p className="rounded-card border border-line bg-canvas px-4 py-4 text-[13px] text-ink-muted">{ORDER_TEXT.noPurchases}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {order.my_purchases.map(purchase => (
              <li key={purchase.id}>
                <Link
                  to={`/buy/purchases/${purchase.id}`}
                  className="flex min-h-[56px] flex-col gap-1 rounded-card border border-line bg-canvas px-4 py-2.5 hover:border-line-strong"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-ink">{purchase.purchase_number}</span>
                    <StatusChip status={purchase.status} />
                  </span>
                  <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[13px] text-ink-secondary">
                    <span className="truncate">{purchase.shop_name ?? '—'}</span>
                    <span className="font-semibold tabular-nums text-ink">Rs {money(purchase.total)}</span>
                  </span>
                  <span className="text-[12px] text-ink-muted">
                    <PurchaseDates purchasedOn={purchase.purchased_on} submittedAt={purchase.submitted_at} backDated={purchase.back_dated} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {canRecord ? (
        <div className="sticky bottom-[72px] z-10 -mx-3 mt-1 border-t border-line bg-canvas/95 px-3 py-2 backdrop-blur">
          <Link to={`/buy/orders/${order.purchase_order_id}/new`} className={getButtonClassName({ className: 'h-12 w-full text-[15px]' })}>
            {ORDER_TEXT.record}
          </Link>
        </div>
      ) : null}
    </div>
  );
}

function OrderLineCard({ line, readAt }: { line: AssignedOrderLine; readAt: string }) {
  const unit = line.pack_uom_name;
  return (
    <li className="flex flex-col gap-2 rounded-card border border-line bg-canvas px-4 py-3" aria-label={`Line ${line.line_no}: ${line.item_name}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <ItemName name={line.item_name} nameUr={line.item_name_ur} code={line.item_code} />
          <span className="text-[13px] text-ink-secondary">
            {line.brand_name} · {packText(line)}
          </span>
        </div>
        <div className="flex shrink-0 flex-col items-end">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{ORDER_TEXT.toBuy}</span>
          <span className="text-[22px] font-extrabold leading-tight tabular-nums text-ink" data-testid={`to-buy-${line.purchase_order_line_id}`}>
            {qty(line.to_buy_quantity)}
          </span>
          <span className="text-[12px] text-ink-muted">{unit}</span>
        </div>
      </div>
      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] tabular-nums text-ink-secondary">
        <div className="flex gap-1">
          <dt className="text-ink-muted">{ORDER_TEXT.ordered}</dt>
          <dd className="font-semibold">{qty(line.ordered_quantity)}</dd>
        </div>
        <div className="flex gap-1">
          <dt className="text-ink-muted">{ORDER_TEXT.bought}</dt>
          <dd className="font-semibold">{qty(line.bought_quantity)}</dd>
        </div>
        <div className="flex gap-1">
          <dt className="text-ink-muted">{ORDER_TEXT.received}</dt>
          <dd className="font-semibold">{qty(line.received_quantity)}</dd>
        </div>
        {line.over_bought ? <Badge tone="warning">{ORDER_TEXT.moreThanOrdered}</Badge> : null}
      </dl>
      {line.prices ? (
        <p className="text-[12.5px] text-ink-secondary" data-testid={`prices-${line.purchase_order_line_id}`}>
          {line.prices.po_rate !== null ? (
            <>
              {ORDER_TEXT.poRate} <span className="font-semibold tabular-nums">{money(line.prices.po_rate)}</span>
            </>
          ) : null}
          {line.prices.po_rate !== null ? ' · ' : ''}
          {line.prices.last.length > 0 ? (
            <>
              {ORDER_TEXT.last}{' '}
              {line.prices.last.map((entry, index) => (
                <span key={`${entry.date}-${index}`} className="tabular-nums">
                  {index > 0 ? ', ' : ''}
                  <span className="font-semibold">{money(entry.rate)}</span> ({formatShortDay(entry.date)}, {entry.supplier_name})
                </span>
              ))}
            </>
          ) : (
            <span className="text-ink-muted">{ORDER_TEXT.noPastPrice}</span>
          )}
        </p>
      ) : null}
      {line.stock ? (
        <p className="text-[12.5px] text-ink-secondary" data-testid={`stock-${line.purchase_order_line_id}`}>
          {ORDER_TEXT.store}: <span className="font-semibold tabular-nums">{qty(line.stock.total)} {unitLabel(line.stock.base_uom)}</span>
          {line.stock.stores.length > 1
            ? ` (${line.stock.stores.map(store => `${store.name} ${qty(store.quantity)}`).join(', ')})`
            : ''}
          <span className="text-ink-muted"> · {ORDER_TEXT.asOf(formatTime(readAt))}</span>
        </p>
      ) : null}
    </li>
  );
}
