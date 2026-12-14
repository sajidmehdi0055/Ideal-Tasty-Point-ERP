import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, Input, LoadingState, LoadMore, Modal, NoAccessState, PageIntro, useToast } from '../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../design-system/data-table';
import { ArrowLeftRightIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatDateTime } from '../../lib/format';
import { newIdempotencyKey } from '../../lib/idempotency';
import { useLiveRows } from '../../lib/live';
import { usePagedList } from '../../lib/paging';
import { useMediaQuery } from '../../lib/use-media-query';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { formatQuantity, parseQuantity } from '../stock/quantity';
import { getMatch, listMatching, listPurchasers, reviewMatch, type MatchQuery, type MatchStatusFilter } from './api';
import { checkAmount, paisaOr0, rs, signedRs, toMoney } from './cash';
import { formatDay, qty } from './format';
import { MATCH_TEXT } from './messages';
import { describeMoneyError, isRetryable } from './money-errors';
import { checkFreeText, oneLine } from './text';
import type { MatchDetail, MatchRow, MatchStatus, PurchaserOption } from './types';
import { UrduName } from './ui';

/**
 * 13.2 Matching (`/purchaser-matching`, purchaser.match.view; pur-2-contract
 * 6.4, 8.9 – 8.11): per PO line, what the purchasers wrote against what the
 * store received. "Needs review (n)" tile; filters status, dates, purchaser,
 * PO; amounts only when the answer carries them (purchase.view). A row opens
 * the line (8.10) with its purchases, receipts and reviews; a
 * purchaser.match.review holder Accepts or Adjusts (8.11) with the state
 * token the screen saw. Live: PURCHASER_MATCH re-reads the row,
 * PURCHASER_PURCHASE (a receipt or Manager link) re-reads the page.
 */
export const MATCHING_PAGE_SIZE = 50;

const FITS: Record<MatchStatusFilter, readonly MatchStatus[]> = {
  NEEDS_REVIEW: ['NEEDS_REVIEW'],
  DIFFERENCE: ['NEEDS_REVIEW', 'REVIEWED'],
  WAITING: ['WAITING'],
  ALL: ['WAITING', 'MATCHED', 'NEEDS_REVIEW', 'REVIEWED'],
};

const STATUS_TONES: Record<MatchStatus, 'neutral' | 'warning' | 'success' | 'info'> = {
  WAITING: 'neutral',
  MATCHED: 'success',
  NEEDS_REVIEW: 'warning',
  REVIEWED: 'info',
};

export function MatchStatusChip({ status }: { status: MatchStatus }) {
  return (
    <Badge tone={STATUS_TONES[status]} dot>
      {MATCH_TEXT.chip[status]}
    </Badge>
  );
}

function hasAmounts(row: MatchRow): boolean {
  return typeof row.purchaser_amount === 'string' || typeof row.store_amount === 'string';
}

function Diff({ value }: { value: string }) {
  const parsed = parseQuantity(value) ?? 0n;
  return <span className={`font-semibold tabular-nums ${parsed !== 0n ? 'text-warning-700' : 'text-ink'}`}>{parsed === 0n ? '0' : formatQuantity(value, { signed: true })}</span>;
}

function MoneyDiff({ value }: { value: string | undefined }) {
  if (typeof value !== 'string') return <span className="text-ink-muted">{MATCH_TEXT.none}</span>;
  const amount = paisaOr0(value);
  return <span className={`font-semibold tabular-nums ${amount !== 0n ? 'text-warning-700' : 'text-ink'}`}>{signedRs(amount)}</span>;
}

function columnsFor(amounts: boolean): ColumnDef[] {
  return [
    { id: 'po', label: MATCH_TEXT.po, required: true, minWidth: 110, defaultWidth: 130 },
    { id: 'item', label: MATCH_TEXT.item, required: true, minWidth: 160, defaultWidth: 220 },
    { id: 'pack', label: MATCH_TEXT.pack, minWidth: 100, defaultWidth: 130 },
    { id: 'ordered', label: MATCH_TEXT.ordered, minWidth: 80, defaultWidth: 90, align: 'right' },
    { id: 'purchaser', label: MATCH_TEXT.purchaser, minWidth: 100, defaultWidth: 120, align: 'right' },
    { id: 'store', label: MATCH_TEXT.store, minWidth: 80, defaultWidth: 90, align: 'right' },
    { id: 'difference', label: MATCH_TEXT.difference, required: true, minWidth: 90, defaultWidth: 100, align: 'right' },
    ...(amounts ? [{ id: 'amounts', label: MATCH_TEXT.amounts, minWidth: 160, defaultWidth: 200, align: 'right' as const }] : []),
    { id: 'status', label: MATCH_TEXT.status, required: true, minWidth: 120, defaultWidth: 140 },
    { id: 'review', label: MATCH_TEXT.lastReview, minWidth: 140, defaultWidth: 180 },
  ];
}

export function PurchaserMatchingPage() {
  const can = useCan();
  if (!can('purchaser.match.view')) {
    return <NoAccessState title="You don't have access to Purchaser matching" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <MatchingList canReview={can('purchaser.match.review')} canPickPurchaser={can('po.assign')} canSeeAmounts={can('purchase.view')} />;
}

function MatchingList({ canReview, canPickPurchaser, canSeeAmounts }: { canReview: boolean; canPickPurchaser: boolean; canSeeAmounts: boolean }) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const columns = useMemo(() => columnsFor(canSeeAmounts), [canSeeAmounts]);
  const settings = useTableSettings(canSeeAmounts ? 'purchaser-matching' : 'purchaser-matching-no-amounts', columns);
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState<MatchStatusFilter>('NEEDS_REVIEW');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [purchaserId, setPurchaserId] = useState('');
  const [purchasers, setPurchasers] = useState<PurchaserOption[]>([]);
  const [needsReview, setNeedsReview] = useState<number | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  /** Bumped by a live change while a line is open: the open line reads its detail again. */
  const [openTick, setOpenTick] = useState(0);
  const openIdRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    openIdRef.current = openId;
  });
  const poFilter = params.get('purchase_order_id') ?? '';

  useEffect(() => {
    if (!canPickPurchaser) return undefined;
    let ignore = false;
    listPurchasers()
      .then(list => {
        if (!ignore) setPurchasers(list);
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, [canPickPurchaser]);

  const query: MatchQuery = {
    status,
    ...(dateFrom ? { date_from: dateFrom } : {}),
    ...(dateTo ? { date_to: dateTo } : {}),
    ...(purchaserId ? { purchaser_id: purchaserId } : {}),
    ...(poFilter ? { purchase_order_id: poFilter } : {}),
  };
  const list = usePagedList<MatchRow>(
    JSON.stringify(query),
    async cursor => {
      const page = await listMatching({ ...query, limit: MATCHING_PAGE_SIZE, ...(cursor ? { cursor } : {}) });
      if (page.needsReview !== null) setNeedsReview(page.needsReview);
      return page;
    },
    describeMoneyError,
  );
  const { patch, retry } = list;
  const rowsRef = useRef<MatchRow[]>([]);
  const rows = list.state.status === 'live' ? list.state.rows : [];
  useLayoutEffect(() => {
    rowsRef.current = rows;
  });
  const statusRef = useRef(status);
  useLayoutEffect(() => {
    statusRef.current = status;
  });

  /** A newer row (a review's answer, a re-read): replaced in place, or removed when it no longer fits the status filter. */
  function applyRow(row: MatchRow) {
    const fits = FITS[statusRef.current].includes(row.status);
    patch(current => {
      if (!current.some(entry => entry.purchase_order_line_id === row.purchase_order_line_id)) return current;
      return fits ? current.map(entry => (entry.purchase_order_line_id === row.purchase_order_line_id ? row : entry)) : current.filter(entry => entry.purchase_order_line_id !== row.purchase_order_line_id);
    });
  }

  useExtraLiveTopics(['PURCHASER_MATCH', 'PURCHASER_PURCHASE'], hello => {
    if (hello.fresh) retry();
  });
  useLiveRows('PURCHASER_MATCH', {
    onData: event => {
      if (event.id === openIdRef.current) setOpenTick(value => value + 1);
      if (!rowsRef.current.some(row => row.purchase_order_line_id === event.id)) {
        retry();
        return;
      }
      getMatch(event.id).then(applyRow, () => retry());
    },
    onReset: retry,
  });
  // A receipt or a Manager link turns purchases RECEIVED (10.1): the page is read again.
  useLiveRows('PURCHASER_PURCHASE', {
    onData: () => {
      retry();
      if (openIdRef.current) setOpenTick(value => value + 1);
    },
    onReset: retry,
  });

  const filtered = Boolean(dateFrom || dateTo || purchaserId || poFilter || status !== 'NEEDS_REVIEW');
  function clearFilters() {
    setStatus('NEEDS_REVIEW');
    setDateFrom('');
    setDateTo('');
    setPurchaserId('');
    if (poFilter) setParams({}, { replace: true });
  }

  const state = list.state;
  let body: ReactNode;
  if (state.status === 'error') body = <ErrorState message={state.message} onRetry={retry} />;
  else if (state.status === 'loading') body = <LoadingState label={MATCH_TEXT.loading} />;
  else if (state.rows.length === 0) body = filtered ? <p className="px-4 py-10 text-center text-[13px] text-ink-muted">{MATCH_TEXT.empty}</p> : <EmptyState icon={<ArrowLeftRightIcon />} title={MATCH_TEXT.title} message={MATCH_TEXT.empty} />;
  else if (isWide) {
    body = (
      <DataTable settings={settings} ariaLabel={MATCH_TEXT.title} maxHeight="calc(100vh - 380px)">
        {state.rows.map(row => (
          <DataRow key={row.purchase_order_line_id} data-testid={`match-row-${row.purchase_order_line_id}`}>
            {settings.isVisible('po') ? (
              <DataCell title={`${row.po_number} · ${row.supplier_name}`}>
                <button type="button" onClick={() => setOpenId(row.purchase_order_line_id)} className="font-semibold text-ink hover:underline">
                  {row.po_number}
                </button>
                <span className="ml-1 text-[12px] text-ink-muted">{formatDay(row.order_date)}</span>
              </DataCell>
            ) : null}
            {settings.isVisible('item') ? (
              <DataCell title={row.item_name}>
                <span className="font-medium text-ink">{row.item_name}</span> <UrduName value={row.item_name_ur} />
              </DataCell>
            ) : null}
            {settings.isVisible('pack') ? <DataCell title={`${row.brand_name} · ${row.pack_label}`}>{row.pack_label}</DataCell> : null}
            {settings.isVisible('ordered') ? <DataCell numeric>{qty(row.ordered_quantity)}</DataCell> : null}
            {settings.isVisible('purchaser') ? (
              <DataCell numeric title={row.purchasers.map(entry => entry.name).join(', ')}>
                {qty(row.bought_quantity)}
                {(parseQuantity(row.waiting_quantity) ?? 0n) > 0n ? <span className="ml-1 text-[11.5px] text-ink-muted">+{qty(row.waiting_quantity)} {MATCH_TEXT.waiting}</span> : null}
              </DataCell>
            ) : null}
            {settings.isVisible('store') ? <DataCell numeric>{qty(row.received_quantity)}</DataCell> : null}
            {settings.isVisible('difference') ? (
              <DataCell numeric>
                <Diff value={row.difference_quantity} />
              </DataCell>
            ) : null}
            {settings.isVisible('amounts') ? (
              <DataCell numeric title={hasAmounts(row) ? `${MATCH_TEXT.purchaser} ${rs(row.purchaser_amount ?? '0')} · ${MATCH_TEXT.store} ${rs(row.store_amount ?? '0')}` : ''}>
                {hasAmounts(row) ? (
                  <span className="tabular-nums">
                    <span className="text-ink-muted">{rs(row.purchaser_amount ?? '0')} / {rs(row.store_amount ?? '0')} · </span>
                    <MoneyDiff value={row.difference_amount} />
                  </span>
                ) : (
                  <span className="text-ink-muted">{MATCH_TEXT.none}</span>
                )}
              </DataCell>
            ) : null}
            {settings.isVisible('status') ? (
              <DataCell>
                <MatchStatusChip status={row.status} />
              </DataCell>
            ) : null}
            {settings.isVisible('review') ? (
              <DataCell title={row.last_review ? formatDateTime(row.last_review.reviewed_at) : ''}>
                {row.last_review ? MATCH_TEXT.reviewedBy(MATCH_TEXT.outcome[row.last_review.outcome], row.last_review.reviewed_by_name) : MATCH_TEXT.none}
              </DataCell>
            ) : null}
          </DataRow>
        ))}
      </DataTable>
    );
  } else {
    body = (
      <ul className="flex flex-col gap-2">
        {state.rows.map(row => (
          <li key={row.purchase_order_line_id} data-testid={`match-row-${row.purchase_order_line_id}`}>
            <button type="button" onClick={() => setOpenId(row.purchase_order_line_id)} className="flex w-full flex-col gap-1 rounded-card border border-line bg-canvas px-4 py-3 text-left">
              <span className="flex items-center justify-between gap-2">
                <span className="font-bold text-ink">
                  {row.po_number} · {row.item_name}
                </span>
                <MatchStatusChip status={row.status} />
              </span>
              <span className="text-[13px] text-ink-secondary tabular-nums">
                {MATCH_TEXT.ordered} {qty(row.ordered_quantity)} · {MATCH_TEXT.purchaser} {qty(row.bought_quantity)} · {MATCH_TEXT.store} {qty(row.received_quantity)} · {MATCH_TEXT.difference} <Diff value={row.difference_quantity} />
              </span>
              {hasAmounts(row) ? (
                <span className="text-[12.5px] text-ink-muted tabular-nums">
                  {rs(row.purchaser_amount ?? '0')} / {rs(row.store_amount ?? '0')} · <MoneyDiff value={row.difference_amount} />
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    );
  }

  const selectClass = 'h-9 rounded-control border border-line-strong bg-canvas px-2 text-[13px] text-ink';
  const openRow = openId ? rows.find(row => row.purchase_order_line_id === openId) : undefined;
  return (
    <div className="flex flex-col gap-5">
      <PageIntro title={MATCH_TEXT.title} description={MATCH_TEXT.description} />
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3" role="group" aria-label="Matching summary">
        <button
          type="button"
          aria-pressed={status === 'NEEDS_REVIEW'}
          onClick={() => setStatus('NEEDS_REVIEW')}
          className={`flex min-w-0 flex-col gap-0.5 rounded-card border px-[18px] py-4 text-left shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${status === 'NEEDS_REVIEW' ? 'border-action bg-canvas' : 'border-line bg-canvas hover:border-line-strong'}`}
        >
          <span className="truncate text-[12.5px] font-semibold text-ink-muted">{MATCH_TEXT.needsReview(null)}</span>
          <span className="text-[26px] font-extrabold tabular-nums text-ink" data-testid="needs-review-count">
            {needsReview ?? '—'}
          </span>
          <span className="truncate text-xs text-ink-muted">{MATCH_TEXT.needsReviewNote}</span>
        </button>
      </div>
      <section aria-label={MATCH_TEXT.title} className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        <div className={`flex flex-wrap items-end gap-2.5 ${isWide ? 'border-b border-line px-4 py-3' : ''}`}>
          <select aria-label={MATCH_TEXT.status} value={status} onChange={event => setStatus(event.target.value as MatchStatusFilter)} className={selectClass}>
            {(Object.keys(MATCH_TEXT.statusOptions) as MatchStatusFilter[]).map(value => (
              <option key={value} value={value}>
                {MATCH_TEXT.statusOptions[value]}
              </option>
            ))}
          </select>
          {canPickPurchaser ? (
            <select aria-label={MATCH_TEXT.purchaser} value={purchaserId} onChange={event => setPurchaserId(event.target.value)} className={selectClass}>
              <option value="">{MATCH_TEXT.allPurchasers}</option>
              {purchasers.map(option => (
                <option key={option.id} value={option.id}>
                  {option.display_name}
                </option>
              ))}
            </select>
          ) : null}
          <label className="flex items-center gap-1.5 text-[12.5px] text-ink-secondary">
            {MATCH_TEXT.from}
            <input type="date" aria-label="Order date from" value={dateFrom} onChange={event => setDateFrom(event.target.value)} className={selectClass} />
          </label>
          <label className="flex items-center gap-1.5 text-[12.5px] text-ink-secondary">
            {MATCH_TEXT.to}
            <input type="date" aria-label="Order date to" value={dateTo} onChange={event => setDateTo(event.target.value)} className={selectClass} />
          </label>
          {poFilter ? (
            <Badge tone="info">
              {MATCH_TEXT.poFilter(rows[0]?.purchase_order_id === poFilter ? rows[0].po_number : '')}
            </Badge>
          ) : null}
          {filtered ? (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              {poFilter ? MATCH_TEXT.clearPo : 'Clear filters'}
            </Button>
          ) : null}
        </div>
        {body}
        {state.status === 'live' && state.nextCursor ? <LoadMore noun="lines" state={state.more} onLoadMore={list.loadMore} /> : null}
      </section>
      {openId ? <MatchDrawer key={openId} poLineId={openId} initial={openRow} liveTick={openTick} canReview={canReview} onRow={applyRow} onClose={() => setOpenId(null)} /> : null}
    </div>
  );
}

function pickRow(detail: MatchDetail): MatchRow {
  const row: Record<string, unknown> = { ...detail };
  delete row.purchases;
  delete row.receipts;
  delete row.reviews;
  return row as unknown as MatchRow;
}

function MatchDrawer({
  poLineId,
  initial,
  liveTick,
  canReview,
  onRow,
  onClose,
}: {
  poLineId: string;
  initial: MatchRow | undefined;
  liveTick: number;
  canReview: boolean;
  onRow: (row: MatchRow) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [detail, setDetail] = useState<MatchDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [action, setAction] = useState<'ACCEPTED' | 'ADJUSTED' | null>(null);

  // A live change while open (liveTick) reads the detail again.
  useEffect(() => {
    let ignore = false;
    getMatch(poLineId).then(
      answer => {
        if (ignore) return;
        setDetail(answer);
        setError(null);
      },
      (failure: unknown) => {
        if (!ignore) setError(describeMoneyError(failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, [poLineId, token, liveTick]);

  const title = detail ? `${detail.po_number} · ${detail.item_name}` : initial ? `${initial.po_number} · ${initial.item_name}` : MATCH_TEXT.title;
  const reviewable = canReview && detail?.status === 'NEEDS_REVIEW';
  return (
    <Modal
      open
      size="lg"
      title={title}
      onClose={onClose}
      footer={
        <>
          {reviewable ? (
            <>
              <Button variant="secondary" onClick={() => setAction('ADJUSTED')}>
                {MATCH_TEXT.adjust}
              </Button>
              <Button onClick={() => setAction('ACCEPTED')}>{MATCH_TEXT.accept}</Button>
            </>
          ) : null}
          <Button variant="secondary" onClick={onClose}>
            {MATCH_TEXT.close}
          </Button>
        </>
      }
    >
      {error && !detail ? (
        <ErrorState message={error} onRetry={() => setToken(value => value + 1)} />
      ) : !detail ? (
        <LoadingState label={MATCH_TEXT.loading} rows={3} />
      ) : (
        <MatchDetailView detail={detail} />
      )}
      {action && detail ? (
        <ReviewDialog
          detail={detail}
          outcome={action}
          onClose={() => setAction(null)}
          onRow={row => {
            onRow(row);
            setDetail(current => (current ? { ...current, ...row } : current));
            setToken(value => value + 1);
          }}
          onNotReviewable={row => {
            setAction(null);
            onRow(row);
            setToken(value => value + 1);
            toast.error({ title: MATCH_TEXT.notReviewable });
          }}
          onDone={answer => {
            setAction(null);
            setDetail(answer);
            onRow(pickRow(answer));
            toast.success({ title: action === 'ACCEPTED' ? MATCH_TEXT.accepted : MATCH_TEXT.adjusted });
          }}
        />
      ) : null}
    </Modal>
  );
}

function MatchDetailView({ detail }: { detail: MatchDetail }) {
  return (
    <div className="flex flex-col gap-4" data-testid="match-detail">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink-secondary">
        <span>
          <span className="font-semibold text-ink">{detail.item_name}</span> <UrduName value={detail.item_name_ur} /> · {detail.brand_name} · {detail.pack_label}
        </span>
        <span>{detail.supplier_name}</span>
        <MatchStatusChip status={detail.status} />
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          [MATCH_TEXT.ordered, qty(detail.ordered_quantity)],
          [MATCH_TEXT.purchaser, qty(detail.bought_quantity)],
          [MATCH_TEXT.store, qty(detail.received_quantity)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-control border border-line px-3 py-2">
            <dt className="text-[12px] font-semibold text-ink-muted">{label}</dt>
            <dd className="text-[18px] font-extrabold tabular-nums text-ink">{value}</dd>
          </div>
        ))}
        <div className="rounded-control border border-line px-3 py-2">
          <dt className="text-[12px] font-semibold text-ink-muted">{MATCH_TEXT.difference}</dt>
          <dd className="text-[18px]">
            <Diff value={detail.difference_quantity} />
            {typeof detail.difference_amount === 'string' ? (
              <span className="ml-2 text-[13px]">
                <MoneyDiff value={detail.difference_amount} />
              </span>
            ) : null}
          </dd>
        </div>
      </dl>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section aria-label={MATCH_TEXT.purchases} className="flex flex-col gap-1.5">
          <h3 className="text-[13px] font-bold text-ink">{MATCH_TEXT.purchases}</h3>
          {detail.purchases.length === 0 ? (
            <p className="text-[12.5px] text-ink-muted">{MATCH_TEXT.noPurchases}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line rounded-card border border-line text-[12.5px]">
              {detail.purchases.map(entry => (
                <li key={entry.id} className="flex flex-wrap justify-between gap-x-2 px-3 py-2">
                  <span>
                    <span className="font-semibold text-ink">{entry.purchase_number}</span> · {entry.purchaser_name} · {entry.status === 'RECEIVED' ? 'Received' : MATCH_TEXT.chip.WAITING}
                  </span>
                  <span className="tabular-nums text-ink">
                    {qty(entry.quantity)}
                    {typeof entry.rate === 'string' ? ` @ ${rs(entry.rate)}` : ''}
                    {typeof entry.amount === 'string' ? ` = ${rs(entry.amount)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-label={MATCH_TEXT.receipts} className="flex flex-col gap-1.5">
          <h3 className="text-[13px] font-bold text-ink">{MATCH_TEXT.receipts}</h3>
          {detail.receipts.length === 0 ? (
            <p className="text-[12.5px] text-ink-muted">{MATCH_TEXT.noReceipts}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line rounded-card border border-line text-[12.5px]">
              {detail.receipts.map(receipt => (
                <li key={receipt.goods_receipt_id} className="flex flex-wrap justify-between gap-x-2 px-3 py-2">
                  <span>
                    <span className="font-semibold text-ink">{receipt.receipt_number}</span> · {formatDateTime(receipt.received_at)}
                  </span>
                  <span className="tabular-nums text-ink">
                    {qty(receipt.quantity)}
                    {typeof receipt.rate === 'string' ? ` @ ${rs(receipt.rate)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <section aria-label={MATCH_TEXT.reviews} className="flex flex-col gap-1.5">
        <h3 className="text-[13px] font-bold text-ink">{MATCH_TEXT.reviews}</h3>
        {detail.reviews.length === 0 ? (
          <p className="text-[12.5px] text-ink-muted">{MATCH_TEXT.noReviews}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-[12.5px] text-ink-secondary">
            {detail.reviews.map(review => (
              <li key={review.id}>
                <span className="font-semibold text-ink">{MATCH_TEXT.reviewedBy(MATCH_TEXT.outcome[review.outcome], review.reviewed_by_name)}</span> · {formatDateTime(review.reviewed_at)}
                {review.adjustment ? (
                  <>
                    {' '}
                    · {review.adjustment.purchaser_name}
                    {typeof review.adjustment.amount === 'string' ? ` ${signedRs(review.adjustment.amount)}` : ''} · {review.adjustment.reason}
                  </>
                ) : null}
                {review.note ? ` · ${review.note}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ReviewDialog({
  detail,
  outcome,
  onClose,
  onRow,
  onNotReviewable,
  onDone,
}: {
  detail: MatchDetail;
  outcome: 'ACCEPTED' | 'ADJUSTED';
  onClose: () => void;
  /** 409 MATCH_CHANGED: the new figures. */
  onRow: (row: MatchRow) => void;
  /** 409 MATCH_NOT_REVIEWABLE. */
  onNotReviewable: (row: MatchRow) => void;
  onDone: (detail: MatchDetail) => void;
}) {
  const [stateToken, setStateToken] = useState(detail.state);
  const [note, setNote] = useState('');
  // ADJUSTMENT_PURCHASER_INVALID (8.13): only a purchaser with a RECEIVED purchase on this line.
  const adjustable = [...new Map(detail.purchases.filter(p => p.status === 'RECEIVED').map(p => [p.purchaser_id, { id: p.purchaser_id, name: p.purchaser_name }])).values()];
  const [purchaserId, setPurchaserId] = useState(adjustable.length === 1 ? adjustable[0]!.id : '');
  const [direction, setDirection] = useState<'PLUS' | 'MINUS' | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [saving, setSaving] = useState(false);
  const [key] = useState(newIdempotencyKey);

  const noteCheck = checkFreeText(note, 'Note', { min: 1, max: 300, optional: true });
  const amountCheck = checkAmount(amount);
  const reasonCheck = checkFreeText(reason, 'Reason', { min: 3, max: 300 });
  const adjusting = outcome === 'ADJUSTED';
  const difference = parseQuantity(detail.difference_quantity) ?? 0n;
  const amountDifference = typeof detail.difference_amount === 'string' ? paisaOr0(detail.difference_amount) : 0n;
  const less = difference < 0n || (difference === 0n && amountDifference < 0n);
  const more = difference > 0n || (difference === 0n && amountDifference > 0n);

  async function save() {
    setShowErrors(true);
    if ('error' in noteCheck) return;
    const noteValue = noteCheck.value ? { note: noteCheck.value } : {};
    let body: Parameters<typeof reviewMatch>[1];
    if (adjusting) {
      if (!purchaserId || !direction || !amountCheck || !('paisa' in amountCheck) || !('value' in reasonCheck) || !reasonCheck.value) return;
      const signed = direction === 'MINUS' ? -amountCheck.paisa : amountCheck.paisa;
      body = { outcome: 'ADJUSTED', state: stateToken, ...noteValue, adjustment: { purchaser_id: purchaserId, amount: toMoney(signed), reason: reasonCheck.value } };
    } else body = { outcome: 'ACCEPTED', state: stateToken, ...noteValue };
    setSaving(true);
    setError(null);
    setRetry(false);
    try {
      onDone(await reviewMatch(detail.purchase_order_line_id, body, key));
    } catch (failure) {
      if (isRetryable(failure)) {
        setRetry(true);
        setError('The review did not reach the server (or its answer was lost). Retry saves it once — never twice.');
      } else if (failure instanceof ApiError && failure.code === 'MATCH_NOT_REVIEWABLE' && failure.details?.row) {
        onNotReviewable(failure.details.row as MatchRow);
      } else {
        setError(describeMoneyError(failure));
        if (failure instanceof ApiError && failure.code === 'MATCH_CHANGED' && failure.details?.row) {
          const row = failure.details.row as MatchRow;
          setStateToken(row.state);
          onRow(row);
        }
      }
    } finally {
      setSaving(false);
    }
  }

  const choice = (value: 'PLUS' | 'MINUS', label: string) => (
    <label className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-[13.5px] font-semibold text-ink ${direction === value ? 'border-action bg-canvas-sunken' : 'border-line-strong bg-canvas hover:bg-canvas-hover'}`}>
      <input type="radio" name="review-direction" checked={direction === value} onChange={() => setDirection(value)} className="h-4 w-4 accent-action" />
      {label}
    </label>
  );

  return (
    <Modal
      open
      size="small"
      title={adjusting ? MATCH_TEXT.adjustTitle : MATCH_TEXT.acceptTitle}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            {retry ? 'Retry' : adjusting ? MATCH_TEXT.save : MATCH_TEXT.accept}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
      >
        <p className="text-[13px] text-ink-secondary">
          {detail.po_number} · {detail.item_name} · {MATCH_TEXT.difference} <Diff value={detail.difference_quantity} />
        </p>
        {adjusting ? (
          <>
            <label className="flex flex-col gap-1.5 text-xs font-semibold text-ink">
              {MATCH_TEXT.adjustPurchaser}
              <select aria-label={MATCH_TEXT.adjustPurchaser} value={purchaserId} onChange={event => setPurchaserId(event.target.value)} className="h-10 rounded-control border border-line-strong bg-canvas px-2 text-[13px] font-normal text-ink">
                <option value="">{MATCH_TEXT.adjustPick}</option>
                {adjustable.map(entry => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
              {showErrors && !purchaserId ? <span role="alert" className="font-medium text-danger-700">{MATCH_TEXT.adjustPick}.</span> : null}
            </label>
            {less ? <p className="text-[12.5px] text-ink-muted">{MATCH_TEXT.storeLess}</p> : more ? <p className="text-[12.5px] text-ink-muted">{MATCH_TEXT.storeMore}</p> : null}
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 text-xs font-semibold text-ink">Direction</legend>
              {choice('PLUS', MATCH_TEXT.plus)}
              {choice('MINUS', MATCH_TEXT.minus)}
              {showErrors && direction === null ? <span role="alert" className="text-[12.5px] font-medium text-danger-700">Choose the direction.</span> : null}
            </fieldset>
            <Input
              label="Amount (Rs)"
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={event => setAmount(event.target.value)}
              error={amountCheck && 'error' in amountCheck ? amountCheck.error : showErrors && !amountCheck ? 'Type the amount.' : undefined}
              required
            />
            <Input
              label={MATCH_TEXT.reason}
              value={reason}
              maxLength={320}
              onChange={event => setReason(oneLine(event.target.value))}
              error={'error' in reasonCheck && (showErrors || reason !== '') ? reasonCheck.error : undefined}
              required
            />
          </>
        ) : (
          <p className="text-[13px] text-ink-secondary">{MATCH_TEXT.acceptHint}</p>
        )}
        <Input label={MATCH_TEXT.note} value={note} maxLength={320} onChange={event => setNote(oneLine(event.target.value))} error={'error' in noteCheck ? noteCheck.error : undefined} />
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
