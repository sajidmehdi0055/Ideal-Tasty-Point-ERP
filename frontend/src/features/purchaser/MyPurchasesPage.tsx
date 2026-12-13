import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, EmptyState, ErrorState, getButtonClassName, LoadingState, LoadMore, NoAccessState, useToast } from '../../design-system/components';
import { ReceiptTextIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { isNewer, LIVE_REFETCH_DEBOUNCE_MS, useLiveRows, type LiveEvent } from '../../lib/live';
import { usePagedList } from '../../lib/paging';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { describeStockError } from '../stock/format';
import { getMyOrder, getPurchase, listPurchases } from './api';
import type { PurchaserPurchaseLive } from './extra-types';
import { money } from './format';
import { PURCHASES_TEXT } from './messages';
import { CancelPurchaseDialog, PurchaseDetailView } from './PurchaseDetail';
import type { Purchase, PurchaseRow } from './types';
import { NoBillBadge, PurchaseDates, StatusChip } from './ui';

export const MY_PURCHASES_PAGE_SIZE = 50;

/** A PURCHASER_PURCHASE live row applied to a row on screen (amounts stay: the live row carries none, 10.1). */
export function mergeLivePurchase<T extends PurchaseRow>(row: T, live: PurchaserPurchaseLive): T {
  if (!isNewer(live.live_version, row.live_version)) return row;
  return { ...row, ...live };
}

/** 13.5 My purchases (`/buy/purchases`): paged 50, status chips, live own rows (Submitted turns Received). */
export function MyPurchasesPage() {
  const can = useCan();
  if (!can('purchaser.po.view')) return <NoAccessState title="No access to purchases" who="" message={NO_PERMISSION_MESSAGE} />;
  return <MyPurchases />;
}

function MyPurchases() {
  const list = usePagedList<PurchaseRow>(
    'mine',
    cursor => listPurchases(cursor ? { scope: 'mine', limit: MY_PURCHASES_PAGE_SIZE, cursor } : { scope: 'mine', limit: MY_PURCHASES_PAGE_SIZE }),
    describeStockError,
  );
  const { patch, retry } = list;
  const rowsRef = useRef<PurchaseRow[]>([]);
  const rows = list.state.status === 'live' ? list.state.rows : [];
  useLayoutEffect(() => {
    rowsRef.current = rows;
  });

  useExtraLiveTopics(['PURCHASER_PURCHASE'], hello => {
    if (hello.fresh) retry();
  });
  useLiveRows('PURCHASER_PURCHASE', {
    onData: (event: LiveEvent) => {
      const live = event.fields as unknown as PurchaserPurchaseLive;
      if (rowsRef.current.some(row => row.id === live.id)) {
        patch(current => current.map(row => (row.id === live.id ? mergeLivePurchase(row, live) : row)));
      } else {
        // A purchase not on screen (submitted on another device): read the first page again.
        retry();
      }
    },
    onReset: retry,
  });

  const state = list.state;
  if (state.status === 'loading') {
    return (
      <div className="rounded-card border border-line bg-canvas">
        <LoadingState label={PURCHASES_TEXT.loading} />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="rounded-card border border-line bg-canvas">
        <ErrorState message={state.message} onRetry={retry} />
      </div>
    );
  }
  if (state.rows.length === 0) {
    return (
      <div className="rounded-card border border-line bg-canvas">
        <EmptyState icon={<ReceiptTextIcon />} title={PURCHASES_TEXT.title} message={PURCHASES_TEXT.empty} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2.5">
      <ul className="flex flex-col gap-2.5" aria-label={PURCHASES_TEXT.title}>
        {state.rows.map(row => (
          <li key={row.id}>
            <Link
              to={`/buy/purchases/${row.id}`}
              className="flex min-h-[72px] flex-col gap-1 rounded-card border border-line bg-canvas px-4 py-3 shadow-card hover:border-line-strong"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-[15px] font-bold text-ink">{row.purchase_number}</span>
                <StatusChip status={row.status} />
              </span>
              <span className="flex items-center justify-between gap-2 text-[13.5px] text-ink-secondary">
                <span className={`truncate ${row.shop_typed ? 'italic' : ''}`}>{row.shop_name ?? '—'}</span>
                <span className="font-semibold tabular-nums text-ink">Rs {money(row.total)}</span>
              </span>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-muted">
                <span>{row.po_number}</span>
                <PurchaseDates purchasedOn={row.purchased_on} submittedAt={row.submitted_at} backDated={row.back_dated} />
                {row.no_bill ? <NoBillBadge /> : null}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {state.nextCursor ? <LoadMore noun="purchases" state={state.more} onLoadMore={list.loadMore} /> : null}
    </div>
  );
}

/** 13.5 detail (`/buy/purchases/:id`): Edit / Discard a draft, Cancel a submitted purchase with a reason. */
export function MyPurchaseDetailPage() {
  const can = useCan();
  const { id = '' } = useParams<{ id: string }>();
  if (!can('purchaser.po.view')) return <NoAccessState title="No access to purchases" who="" message={NO_PERMISSION_MESSAGE} />;
  return <MyPurchaseDetail key={id} id={id} canRecord={can('purchaser.purchase.record')} />;
}

function MyPurchaseDetail({ id, canRecord }: { id: string; canRecord: boolean }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string; notFound: boolean } | { status: 'live'; purchase: Purchase }>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let ignore = false;
    getPurchase(id)
      .then(purchase => {
        if (!ignore) setState({ status: 'live', purchase });
      })
      .catch((error: unknown) => {
        if (ignore) return;
        const notFound = error instanceof ApiError && error.status === 404;
        setState({ status: 'error', notFound, message: notFound ? PURCHASES_TEXT.notFound : describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [id, token]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // 21 (QA note): a draft whose PO left his list (reassigned, or final) cannot be edited any more; 8.4 answers 404
  // then. Only a 404 hides Edit (offline, the form itself says what it can).
  const draftPoId = state.status === 'live' && state.purchase.status === 'DRAFT' && canRecord ? state.purchase.purchase_order_id : null;
  const [offList, setOffList] = useState<string | null>(null);
  useEffect(() => {
    if (!draftPoId) return;
    let ignore = false;
    getMyOrder(draftPoId).then(
      () => {
        if (!ignore) setOffList(null);
      },
      (error: unknown) => {
        if (!ignore && error instanceof ApiError && error.status === 404) setOffList(draftPoId);
      },
    );
    return () => {
      ignore = true;
    };
  }, [draftPoId, token]);

  const reload = useCallback(() => setToken(value => value + 1), []);
  useLiveRows('PURCHASER_PURCHASE', {
    onData: (event: LiveEvent) => {
      if ((event.fields as { id?: unknown }).id !== id) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(reload, LIVE_REFETCH_DEBOUNCE_MS);
    },
  });

  const back = (
    <Link to="/buy/purchases" className="flex min-h-11 items-center self-start text-[14px] font-semibold text-ink-secondary hover:text-ink">
      {PURCHASES_TEXT.back}
    </Link>
  );
  if (state.status !== 'live') {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <div className="rounded-card border border-line bg-canvas">
          {state.status === 'error' ? <ErrorState message={state.message} onRetry={state.notFound ? undefined : reload} /> : <LoadingState label={PURCHASES_TEXT.loading} />}
        </div>
      </div>
    );
  }
  const purchase = state.purchase;
  return (
    <div className="flex flex-col gap-3">
      {back}
      <div className="rounded-card border border-line bg-canvas px-4 py-3">
        <PurchaseDetailView purchase={purchase}>
          {canRecord && purchase.status === 'DRAFT' ? (
            <div className="grid grid-cols-2 gap-2">
              {offList === purchase.purchase_order_id ? (
                <p className="flex h-12 items-center text-[14px] font-medium text-ink-secondary">{PURCHASES_TEXT.noLongerOnList}</p>
              ) : (
                <Link to={`/buy/purchases/${purchase.id}/edit`} className={getButtonClassName({ className: 'h-12 text-[15px]' })}>
                  {PURCHASES_TEXT.edit}
                </Link>
              )}
              <Button variant="secondary" className="h-12 text-[15px]" onClick={() => setCancelling(true)}>
                {PURCHASES_TEXT.discard}
              </Button>
            </div>
          ) : null}
          {canRecord && purchase.status === 'SUBMITTED' ? (
            <Button variant="danger-text" className="h-12 text-[15px]" onClick={() => setCancelling(true)}>
              {PURCHASES_TEXT.cancel}
            </Button>
          ) : null}
        </PurchaseDetailView>
      </div>
      {cancelling ? (
        <CancelPurchaseDialog
          purchase={purchase}
          onClose={() => setCancelling(false)}
          onDone={updated => {
            setCancelling(false);
            toast.success({ title: purchase.status === 'DRAFT' ? 'Draft discarded' : PURCHASES_TEXT.cancelledToast(updated.purchase_number) });
            if (purchase.status === 'DRAFT') navigate('/buy/purchases', { replace: true });
            else setState({ status: 'live', purchase: updated });
          }}
        />
      ) : null}
    </div>
  );
}
