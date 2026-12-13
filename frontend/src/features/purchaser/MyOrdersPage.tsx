import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, EmptyState, ErrorState, LoadingState, NoAccessState } from '../../design-system/components';
import { ClipboardListIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan, useCurrentUser } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatTime } from '../../lib/format';
import { isNewer, useLiveRows, type LiveEvent } from '../../lib/live';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { describeStockError } from '../stock/format';
import { listMyOrders } from './api';
import { OPEN_ASSIGNED_STATUSES, type PurchaserPoLive } from './extra-types';
import { formatDay } from './format';
import { recall, remember } from './memory';
import { ORDERS_TEXT } from './messages';
import type { AssignedOrderRow } from './types';
import { Banner } from './ui';

type Status = { kind: 'loading' } | { kind: 'live' } | { kind: 'error'; message: string; offline: boolean };

/** Oldest order date first, as the server sends it (contract 5.1 read 1). */
function sortOrders(rows: AssignedOrderRow[]): AssignedOrderRow[] {
  return [...rows].sort((a, b) => (a.order_date === b.order_date ? (a.assigned_at < b.assigned_at ? -1 : 1) : a.order_date < b.order_date ? -1 : 1));
}

/**
 * Applies a PURCHASER_PO live row (contract 10.1, 13.2): `assigned: false` or a
 * final status removes the order from the list; otherwise the row is inserted
 * or updated (an older version is dropped). The live row has no draft count,
 * so the count on screen is kept (0 for a new order).
 */
export function applyPurchaserPoEvent(rows: AssignedOrderRow[], fields: PurchaserPoLive): AssignedOrderRow[] {
  const index = rows.findIndex(row => row.purchase_order_id === fields.purchase_order_id);
  const existing = index >= 0 ? rows[index] : undefined;
  if (existing && fields.live_version !== undefined && !isNewer(fields.live_version, existing.live_version)) return rows;
  if (!fields.assigned || !OPEN_ASSIGNED_STATUSES.includes(fields.status as AssignedOrderRow['status'])) {
    return existing ? rows.filter((_, i) => i !== index) : rows;
  }
  const next: AssignedOrderRow = {
    purchase_order_id: fields.purchase_order_id,
    po_number: fields.po_number,
    supplier_name: fields.supplier_name,
    order_date: fields.order_date,
    status: fields.status as AssignedOrderRow['status'],
    assigned_at: fields.assigned_at,
    line_count: fields.line_count,
    open_line_count: fields.open_line_count,
    my_draft_count: existing?.my_draft_count ?? 0,
    live_version: fields.live_version,
  };
  return sortOrders(existing ? rows.map((row, i) => (i === index ? next : row)) : [...rows, next]);
}

/** 13.2 My orders (`/buy`): one request (8.3), live PURCHASER_PO, the last list kept when the server cannot be reached. */
export function MyOrdersPage() {
  const can = useCan();
  if (!can('purchaser.po.view')) return <NoAccessState title="No access to purchase orders" who="" message={NO_PERMISSION_MESSAGE} />;
  return <MyOrders />;
}

function MyOrders() {
  const user = useCurrentUser();
  const memoryKey = `orders:${user.id}`;
  const [rows, setRows] = useState<AssignedOrderRow[] | null>(() => recall<AssignedOrderRow[]>(memoryKey)?.value ?? null);
  const [loadedAt, setLoadedAt] = useState<string | null>(() => recall<AssignedOrderRow[]>(memoryKey)?.at ?? null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [token, setToken] = useState(0);
  const rowsRef = useRef(rows);
  useLayoutEffect(() => {
    rowsRef.current = rows;
  });

  useEffect(() => {
    let ignore = false;
    listMyOrders()
      .then(list => {
        if (ignore) return;
        const sorted = sortOrders(list);
        const at = new Date();
        remember(memoryKey, sorted, at);
        setRows(sorted);
        setLoadedAt(at.toISOString());
        setStatus({ kind: 'live' });
      })
      .catch((error: unknown) => {
        if (ignore) return;
        const offline = error instanceof ApiError && (error.code === 'NETWORK_ERROR' || error.status === 0);
        setStatus({ kind: 'error', offline, message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [memoryKey, token]);

  const reload = useCallback(() => setToken(value => value + 1), []);
  useExtraLiveTopics(['PURCHASER_PO'], hello => {
    if (hello.fresh) reload();
  });
  useLiveRows('PURCHASER_PO', {
    onData: (event: LiveEvent) => {
      const current = rowsRef.current;
      if (!current) return;
      const next = applyPurchaserPoEvent(current, event.fields as unknown as PurchaserPoLive);
      if (next === current) return;
      remember(memoryKey, next);
      setRows(next);
    },
    onReset: reload,
  });

  const banner =
    status.kind === 'error' && status.offline ? (
      <Banner>{rows && loadedAt ? ORDERS_TEXT.offline(formatTime(loadedAt)) : ORDERS_TEXT.offlineNoList}</Banner>
    ) : null;

  if (!rows) {
    // 21 (QA MINOR-2): with no list kept, the card alone says the server cannot be reached (no banner repeating it).
    return (
      <div className="flex flex-col gap-3">
        <div className="rounded-card border border-line bg-canvas">
          {status.kind === 'error' ? <ErrorState message={status.offline ? ORDERS_TEXT.offlineNoList : status.message} onRetry={reload} /> : <LoadingState label={ORDERS_TEXT.loading} />}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {banner}
      {status.kind === 'error' && !status.offline ? <Banner tone="danger">{status.message}</Banner> : null}
      {rows.length === 0 ? (
        <div className="rounded-card border border-line bg-canvas">
          <EmptyState icon={<ClipboardListIcon />} title={ORDERS_TEXT.title} message={ORDERS_TEXT.empty} />
        </div>
      ) : (
        <ul className="flex flex-col gap-2.5" aria-label={ORDERS_TEXT.title}>
          {rows.map(row => (
            <li key={row.purchase_order_id}>
              <Link
                to={`/buy/orders/${row.purchase_order_id}`}
                className="flex min-h-[72px] flex-col gap-1 rounded-card border border-line bg-canvas px-4 py-3 shadow-card hover:border-line-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-bold text-ink">{row.po_number}</span>
                  {row.my_draft_count > 0 ? <Badge tone="neutral">{ORDERS_TEXT.draft(row.my_draft_count)}</Badge> : null}
                </span>
                <span className="truncate text-[14px] text-ink-secondary">{row.supplier_name}</span>
                <span className="flex flex-wrap items-center justify-between gap-x-3 text-[13px]">
                  <span className="text-ink-muted tabular-nums">{ORDERS_TEXT.ordered(formatDay(row.order_date))}</span>
                  <span className={row.open_line_count > 0 ? 'font-semibold text-ink' : 'text-ink-muted'}>
                    {row.open_line_count > 0 ? ORDERS_TEXT.toBuy(row.open_line_count, row.line_count) : ORDERS_TEXT.allBought}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
