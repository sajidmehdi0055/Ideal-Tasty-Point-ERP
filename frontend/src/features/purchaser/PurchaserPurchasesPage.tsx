import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  LoadMore,
  Modal,
  NoAccessState,
  PageIntro,
  SearchField,
  useToast,
} from '../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../design-system/data-table';
import { ReceiptTextIcon } from '../../design-system/icons';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatDateTime } from '../../lib/format';
import { useLiveRows, type LiveEvent } from '../../lib/live';
import { useDebouncedValue, usePagedList } from '../../lib/paging';
import { useMediaQuery } from '../../lib/use-media-query';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { describeStockError } from '../stock/format';
import { getReceipt } from '../stock/receiving/api';
import type { GoodsReceipt } from '../stock/receiving/types';
import { getPoPurchases, getPurchase, listPurchasers, listPurchases } from './api';
import type { PurchaseListQuery, PurchaserPurchaseLive } from './extra-types';
import { addDays, formatDay, karachiToday, money, qty } from './format';
import { LinkReceiptDialog } from './LinkReceiptDialog';
import { MANAGER_TEXT, STATUS_TEXT_MANAGER } from './messages';
import { mergeLivePurchase } from './MyPurchasesPage';
import { MatchingTable } from './PoPurchasesPanel';
import { CancelPurchaseDialog, PurchaseDetailView } from './PurchaseDetail';
import type { PoMatchingLine, Purchase, PurchaseListSummary, PurchaserOption, PurchaseRow } from './types';
import { NoBillBadge, StatusChip, UrduName } from './ui';

export const PURCHASER_PURCHASES_PAGE_SIZE = 50;
export const PURCHASER_PURCHASES_SEARCH_DEBOUNCE_MS = 300;
/** The tiles count the last 30 days (contract 8.2 `PurchaseListSummary`). */
const TILE_DAYS = 30;

const COLUMNS: ColumnDef[] = [
  { id: 'number', label: 'Purchase', required: true, minWidth: 110, defaultWidth: 120 },
  { id: 'dates', label: 'Bought · entered', required: true, minWidth: 190, defaultWidth: 230 },
  { id: 'purchaser', label: 'Purchaser', minWidth: 110, defaultWidth: 140 },
  { id: 'shop', label: 'Shop', minWidth: 150, defaultWidth: 190 },
  { id: 'po', label: 'PO', minWidth: 100, defaultWidth: 110 },
  { id: 'total', label: 'Total', minWidth: 100, defaultWidth: 120, align: 'right' },
  { id: 'status', label: 'Status', required: true, minWidth: 130, defaultWidth: 160 },
];

type StatusFilter = '' | 'SUBMITTED' | 'RECEIVED' | 'CANCELLED';

/** 13.6 Purchaser purchases (`/purchaser-purchases`, purchaser.purchase.view_all). */
export function PurchaserPurchasesPage({ now }: { now?: Date | undefined } = {}) {
  const can = useCan();
  if (!can('purchaser.purchase.view_all')) {
    return <NoAccessState title="You don't have access to Purchaser purchases" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ManagerList now={now} canManage={can('purchaser.purchase.manage')} canPickPurchaser={can('po.assign')} canViewReceipts={can('receipt.view')} />;
}

function ManagerList({ now, canManage, canPickPurchaser, canViewReceipts }: { now: Date | undefined; canManage: boolean; canPickPurchaser: boolean; canViewReceipts: boolean }) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const settings = useTableSettings('purchaser-purchases', COLUMNS);
  const [params] = useSearchParams();
  const [status, setStatus] = useState<StatusFilter>('');
  const [purchaserId, setPurchaserId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [noBill, setNoBill] = useState(false);
  const [typedShop, setTypedShop] = useState(false);
  const [search, setSearch] = useState('');
  const [summary, setSummary] = useState<PurchaseListSummary | null>(null);
  const [purchasers, setPurchasers] = useState<PurchaserOption[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const poFilter = params.get('purchase_order_id') ?? '';
  const appliedSearch = useDebouncedValue(search.trim(), PURCHASER_PURCHASES_SEARCH_DEBOUNCE_MS);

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

  const query: PurchaseListQuery = {
    scope: 'all',
    ...(status ? { status } : {}),
    ...(purchaserId ? { purchaser_id: purchaserId } : {}),
    ...(poFilter ? { purchase_order_id: poFilter } : {}),
    ...(dateFrom ? { date_from: dateFrom } : {}),
    ...(dateTo ? { date_to: dateTo } : {}),
    ...(noBill ? { no_bill: true } : {}),
    ...(typedShop ? { typed_shop: true } : {}),
    ...(appliedSearch ? { search: appliedSearch } : {}),
  };
  const list = usePagedList<PurchaseRow>(
    JSON.stringify(query),
    async cursor => {
      const page = await listPurchases(cursor ? { ...query, limit: PURCHASER_PURCHASES_PAGE_SIZE, cursor } : { ...query, limit: PURCHASER_PURCHASES_PAGE_SIZE, summary: true });
      if (page.summary) setSummary(page.summary);
      return page;
    },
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
      if (rowsRef.current.some(row => row.id === live.id)) patch(current => current.map(row => (row.id === live.id ? mergeLivePurchase(row, live) : row)));
      else retry();
    },
    onReset: retry,
  });

  const today = karachiToday(now);
  const filtered = Boolean(status || purchaserId || poFilter || dateFrom || dateTo || noBill || typedShop || appliedSearch);
  function clearFilters() {
    setStatus('');
    setPurchaserId('');
    setDateFrom('');
    setDateTo('');
    setNoBill(false);
    setTypedShop(false);
    setSearch('');
  }

  const tile = (id: string, label: string, value: number | undefined, note: string, active: boolean, onClick: () => void) => (
    <button
      key={id}
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex min-w-0 flex-col gap-0.5 rounded-card border px-[18px] py-4 text-left shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${active ? 'border-action bg-canvas' : 'border-line bg-canvas hover:border-line-strong'}`}
    >
      <span className="truncate text-[12.5px] font-semibold text-ink-muted">{label}</span>
      <span className="text-[26px] font-extrabold tabular-nums text-ink">{value ?? '—'}</span>
      <span className="truncate text-xs text-ink-muted">{note}</span>
    </button>
  );
  const last30 = addDays(today, -TILE_DAYS);

  const state = list.state;
  let body: ReactNode;
  if (state.status === 'error') body = <ErrorState message={state.message} onRetry={retry} />;
  else if (state.status === 'loading') body = <LoadingState label={MANAGER_TEXT.loading} />;
  else if (state.rows.length === 0) {
    body = filtered ? (
      <p className="px-4 py-10 text-center text-[13px] text-ink-muted">{MANAGER_TEXT.emptyFiltered}</p>
    ) : (
      <EmptyState icon={<ReceiptTextIcon />} title={MANAGER_TEXT.title} message={MANAGER_TEXT.empty} />
    );
  } else if (isWide) {
    body = (
      <DataTable settings={settings} ariaLabel={MANAGER_TEXT.title} maxHeight="calc(100vh - 380px)">
        {state.rows.map(row => (
          <DataRow key={row.id}>
            {settings.isVisible('number') ? (
              <DataCell>
                <button type="button" onClick={() => setOpenId(row.id)} className="font-semibold text-ink hover:underline">
                  {row.purchase_number}
                </button>
              </DataCell>
            ) : null}
            {settings.isVisible('dates') ? (
              <DataCell>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                  <span>{formatDay(row.purchased_on)}</span>
                  <span className="text-ink-muted">· {row.submitted_at ? formatDateTime(row.submitted_at) : '—'}</span>
                  {row.back_dated ? <span className="rounded-full bg-info-50 px-2 py-0.5 text-[11.5px] font-semibold text-info-700">{MANAGER_TEXT.backDated}</span> : null}
                </span>
              </DataCell>
            ) : null}
            {settings.isVisible('purchaser') ? <DataCell title={row.purchaser_name}>{row.purchaser_name}</DataCell> : null}
            {settings.isVisible('shop') ? (
              <DataCell title={row.shop_name ?? ''}>
                <span className={row.shop_typed ? 'italic' : ''}>{row.shop_name ?? '—'}</span>
                {row.shop_typed ? <span className="ml-1 text-[11.5px] not-italic text-ink-muted">{MANAGER_TEXT.notInList}</span> : null}
              </DataCell>
            ) : null}
            {settings.isVisible('po') ? <DataCell>{row.po_number}</DataCell> : null}
            {settings.isVisible('total') ? <DataCell numeric>{money(row.total)}</DataCell> : null}
            {settings.isVisible('status') ? (
              <DataCell>
                <span className="flex items-center gap-1.5">
                  <StatusChip status={row.status} manager />
                  {row.no_bill ? <NoBillBadge /> : null}
                </span>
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
          <li key={row.id}>
            <button type="button" onClick={() => setOpenId(row.id)} className="flex w-full flex-col gap-1 rounded-card border border-line bg-canvas px-4 py-3 text-left">
              <span className="flex items-center justify-between gap-2">
                <span className="font-bold text-ink">{row.purchase_number}</span>
                <span className="flex items-center gap-1.5">
                  {row.no_bill ? <NoBillBadge /> : null}
                  <StatusChip status={row.status} manager />
                </span>
              </span>
              <span className="text-[13px] text-ink-secondary">
                {row.purchaser_name} · <span className={row.shop_typed ? 'italic' : ''}>{row.shop_name ?? '—'}</span> · {row.po_number}
              </span>
              <span className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-muted tabular-nums">
                {formatDay(row.purchased_on)} · {row.submitted_at ? formatDateTime(row.submitted_at) : '—'}
                {row.back_dated ? <span className="rounded-full bg-info-50 px-2 py-0.5 font-semibold text-info-700">{MANAGER_TEXT.backDated}</span> : null}
                <span className="ml-auto font-semibold text-ink">Rs {money(row.total)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  }

  const selectClass = 'h-9 rounded-control border border-line-strong bg-canvas px-2 text-[13px] text-ink';
  return (
    <div className="flex flex-col gap-5">
      <PageIntro title={MANAGER_TEXT.title} description={MANAGER_TEXT.description} />
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3" role="group" aria-label="Purchaser purchase summary">
        {tile('to-receive', MANAGER_TEXT.toReceive, summary?.submitted, MANAGER_TEXT.toReceiveNote, status === 'SUBMITTED' && !noBill && !typedShop, () => {
          clearFilters();
          setStatus('SUBMITTED');
        })}
        {tile('no-bill', MANAGER_TEXT.noBill30, summary?.no_bill_30d, MANAGER_TEXT.noBillNote, noBill && dateFrom === last30, () => {
          clearFilters();
          setNoBill(true);
          setDateFrom(last30);
        })}
        {tile('typed-shop', MANAGER_TEXT.typedShop30, summary?.typed_shop_30d, MANAGER_TEXT.typedShopNote, typedShop && dateFrom === last30, () => {
          clearFilters();
          setTypedShop(true);
          setDateFrom(last30);
        })}
      </div>
      <section aria-label={MANAGER_TEXT.title} className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        <div className={`flex flex-wrap items-end gap-2.5 ${isWide ? 'border-b border-line px-4 py-3' : ''}`}>
          <SearchField
            label={MANAGER_TEXT.search}
            placeholder={MANAGER_TEXT.search}
            value={search}
            onChange={event => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            className={isWide ? 'w-[260px] [&_input]:h-9' : 'w-full'}
          />
          <select aria-label="Status" value={status} onChange={event => setStatus(event.target.value as StatusFilter)} className={selectClass}>
            <option value="">{MANAGER_TEXT.allStatuses}</option>
            {(['SUBMITTED', 'RECEIVED', 'CANCELLED'] as const).map(value => (
              <option key={value} value={value}>
                {STATUS_TEXT_MANAGER[value]}
              </option>
            ))}
          </select>
          {canPickPurchaser ? (
            <select aria-label="Purchaser" value={purchaserId} onChange={event => setPurchaserId(event.target.value)} className={selectClass}>
              <option value="">{MANAGER_TEXT.allPurchasers}</option>
              {purchasers.map(option => (
                <option key={option.id} value={option.id}>
                  {option.display_name}
                </option>
              ))}
            </select>
          ) : null}
          <label className="flex items-center gap-1.5 text-[12.5px] text-ink-secondary">
            {MANAGER_TEXT.from}
            <input type="date" aria-label="Bought from" value={dateFrom} max={today} onChange={event => setDateFrom(event.target.value)} className={selectClass} />
          </label>
          <label className="flex items-center gap-1.5 text-[12.5px] text-ink-secondary">
            {MANAGER_TEXT.to}
            <input type="date" aria-label="Bought to" value={dateTo} max={today} onChange={event => setDateTo(event.target.value)} className={selectClass} />
          </label>
          <label className="flex min-h-9 items-center gap-1.5 text-[13px] font-medium text-ink">
            <input type="checkbox" checked={noBill} onChange={event => setNoBill(event.target.checked)} className="h-4 w-4 accent-action" />
            {MANAGER_TEXT.noBillOnly}
          </label>
          <label className="flex min-h-9 items-center gap-1.5 text-[13px] font-medium text-ink">
            <input type="checkbox" checked={typedShop} onChange={event => setTypedShop(event.target.checked)} className="h-4 w-4 accent-action" />
            {MANAGER_TEXT.typedShopOnly}
          </label>
          {filtered ? (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              {MANAGER_TEXT.clearFilters}
            </Button>
          ) : null}
        </div>
        {body}
        {state.status === 'live' && state.nextCursor ? <LoadMore noun="purchases" state={state.more} onLoadMore={list.loadMore} /> : null}
      </section>
      {openId ? (
        <PurchaseDrawer
          id={openId}
          now={now}
          canManage={canManage}
          canViewReceipts={canViewReceipts}
          onClose={() => setOpenId(null)}
          onChanged={updated => patch(current => current.map(row => (row.id === updated.id ? { ...row, ...pickRow(updated) } : row)))}
        />
      ) : null}
    </div>
  );
}

function pickRow(purchase: Purchase): PurchaseRow {
  const {
    id, purchase_number, purchase_order_id, po_number, purchaser_id, purchaser_name, shop_name, shop_typed, purchased_on, status, payment, no_bill,
    total, line_count, photo_count, submitted_at, received_at, updated_at, live_version, back_dated,
  } = purchase;
  return {
    id, purchase_number, purchase_order_id, po_number, purchaser_id, purchaser_name, shop_name, shop_typed, purchased_on, status, payment, no_bill,
    total, line_count, photo_count, submitted_at, received_at, updated_at, live_version, back_dated,
  };
}

/** The detail drawer (13.6): lines with matching, photos, the "Bill nahi mila" reason, note, receipt; Link / Cancel (manage). */
function PurchaseDrawer({
  id,
  now,
  canManage,
  canViewReceipts,
  onClose,
  onChanged,
}: {
  id: string;
  now: Date | undefined;
  canManage: boolean;
  canViewReceipts: boolean;
  onClose: () => void;
  onChanged: (purchase: Purchase) => void;
}) {
  const toast = useToast();
  const [purchase, setPurchase] = useState<Purchase | null>(null);
  const [error, setError] = useState<string>();
  const [matching, setMatching] = useState<PoMatchingLine[] | null>(null);
  const [receipt, setReceipt] = useState<GoodsReceipt | null>(null);
  const [action, setAction] = useState<'link' | 'cancel' | null>(null);
  const [token, setToken] = useState(0);

  useEffect(() => {
    let ignore = false;
    getPurchase(id)
      .then(answer => {
        if (ignore) return;
        setPurchase(answer);
        getPoPurchases(answer.purchase_order_id)
          .then(po => {
            if (!ignore) setMatching(po.lines.filter(line => answer.lines.some(entry => entry.pack_variant_id === line.pack_variant_id)));
          })
          .catch(() => undefined);
        if (answer.received_goods_receipt_id && canViewReceipts) {
          getReceipt(answer.received_goods_receipt_id)
            .then(found => {
              if (!ignore) setReceipt(found);
            })
            .catch(() => undefined);
        }
      })
      .catch((failure: unknown) => {
        if (!ignore) setError(describeStockError(failure));
      });
    return () => {
      ignore = true;
    };
  }, [id, token, canViewReceipts]);

  const receiptLines = useMemo(() => {
    if (!receipt || !purchase) return [];
    return receipt.lines.filter(line => purchase.lines.some(entry => entry.pack_variant_id === line.pack_variant_id));
  }, [receipt, purchase]);

  function changed(updated: Purchase, message: string) {
    setAction(null);
    setPurchase(updated);
    onChanged(updated);
    toast.success({ title: message });
    setToken(value => value + 1);
  }

  return (
    <Modal
      open
      size="lg"
      title={purchase ? purchase.purchase_number : MANAGER_TEXT.title}
      onClose={onClose}
      footer={
        <>
          {canManage && purchase?.status === 'SUBMITTED' ? (
            <>
              <Button variant="danger-text" onClick={() => setAction('cancel')}>
                {MANAGER_TEXT.cancel}
              </Button>
              {canViewReceipts ? <Button onClick={() => setAction('link')}>{MANAGER_TEXT.link}</Button> : null}
            </>
          ) : null}
          <Button variant="secondary" onClick={onClose}>
            {MANAGER_TEXT.close}
          </Button>
        </>
      }
    >
      {error ? (
        <ErrorState message={error} onRetry={() => setToken(value => value + 1)} />
      ) : !purchase ? (
        <LoadingState label={MANAGER_TEXT.loading} rows={3} />
      ) : (
        <PurchaseDetailView purchase={purchase} manager>
          {matching && matching.length > 0 ? (
            <section className="flex flex-col gap-1.5" aria-label={MANAGER_TEXT.matching}>
              <h3 className="text-[13px] font-bold text-ink">{MANAGER_TEXT.matching}</h3>
              <div className="rounded-card border border-line">
                <MatchingTable lines={matching} />
              </div>
            </section>
          ) : null}
          {receiptLines.length > 0 ? (
            <section className="flex flex-col gap-1.5" aria-label={MANAGER_TEXT.receiptLines}>
              <h3 className="text-[13px] font-bold text-ink">{MANAGER_TEXT.receiptLines}</h3>
              <ul className="text-[12.5px] text-ink-secondary">
                {receiptLines.map(line => {
                  const mine = purchase.lines.find(entry => entry.pack_variant_id === line.pack_variant_id);
                  return (
                    <li key={line.id} className="flex flex-wrap gap-x-2">
                      <span className="text-ink">{line.item_name ?? mine?.item_name}</span>
                      <UrduName value={mine?.item_name_ur} />
                      <span className="tabular-nums">
                        Store {qty(line.pack_quantity)} @ {money(line.rate)} · Purchaser {mine ? `${qty(mine.quantity)} @ ${money(mine.rate)}` : '—'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </PurchaseDetailView>
      )}
      {action === 'link' && purchase ? (
        <LinkReceiptDialog purchase={purchase} now={now} onClose={() => setAction(null)} onDone={updated => changed(updated, MANAGER_TEXT.linked(updated.purchase_number))} />
      ) : null}
      {action === 'cancel' && purchase ? (
        <CancelPurchaseDialog purchase={purchase} onClose={() => setAction(null)} onDone={updated => changed(updated, `${updated.purchase_number} cancelled`)} />
      ) : null}
    </Modal>
  );
}
