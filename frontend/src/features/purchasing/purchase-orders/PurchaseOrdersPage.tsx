import { useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  LoadMore,
  NoAccessState,
  PageIntro,
  SearchField,
  SummaryTiles,
  useToast,
  type SummaryTile,
} from '../../../design-system/components';
import {
  ColumnsMenu,
  DataCell,
  DataRow,
  DataTable,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  useSlashFocus,
  useTableSettings,
  type ColumnDef,
} from '../../../design-system/data-table';
import { ChevronDownIcon, ClipboardListIcon, InfoIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { describeStockError } from '../../stock/format';
import { listPurchaseOrderPage } from '../api';
import { formatBusinessDate, PO_STATUS_LABELS, PO_STATUS_TONES } from '../format';
import { usePackCatalog, useSuppliers } from '../lookups';
import {
  PURCHASE_ORDER_STATUSES,
  type PurchaseOrderListQuery,
  type PurchaseOrderStatus,
  type PurchaseOrderStatusCounts,
  type PurchaseOrderSummary,
  type PurchaseOrderView,
} from '../types';
import { PurchaseOrderFormDialog } from './PurchaseOrderFormDialog';
import { PO_PURCHASER_TEXT } from '../../purchaser/messages';
import { usePurchaserOptions } from './AssignPurchaserDialog';

/** Rows per page of the purchase orders list. */
export const PURCHASE_ORDERS_PAGE_SIZE = 100;
/** Typing pause before the search is sent to the server. */
export const PURCHASE_ORDERS_SEARCH_DEBOUNCE_MS = 300;

const COLUMNS: ColumnDef[] = [
  { id: 'po', label: 'PO number', required: true, minWidth: 112, defaultWidth: 130 },
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 180 },
  { id: 'date', label: 'Order date', required: true, minWidth: 112, defaultWidth: 130 },
  { id: 'status', label: 'Status', required: true, minWidth: 140, defaultWidth: 170 },
  // PUR-1 (pur-1-contract 13.7).
  { id: 'purchaser', label: 'Purchaser', minWidth: 110, defaultWidth: 150 },
  { id: 'lines', label: 'Lines', minWidth: 72, defaultWidth: 90, align: 'right' },
  { id: 'receipts', label: 'Receipts', minWidth: 84, defaultWidth: 100, align: 'right' },
  { id: 'updated', label: 'Last change', minWidth: 140, defaultWidth: 160, defaultHidden: true },
  { id: 'actions', label: 'Actions', required: true, minWidth: 96, defaultWidth: 110, align: 'right', resizable: false, hideLabel: true },
];

export const PURCHASE_ORDERS_SCREEN_ID = 'purchase-orders';

/**
 * Purchase Orders list (Phase 2D, ADR-0010). ADR-0015: needs `po.view`;
 * New purchase order needs `po.manage`. ADR-0021: one server page at a time
 * ("Load more"); the status filter and the search run on the server, and the
 * tiles' counts come with the first page. Suppliers and the pack catalog are
 * read only when New purchase order is opened.
 */
export function PurchaseOrdersPage({ now }: { now?: Date | undefined } = {}) {
  const can = useCan();
  if (!can('po.view')) {
    return <NoAccessState title="You don't have access to Purchase Orders" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PurchaseOrdersContent now={now} canManage={can('po.manage')} canCatalog={can('pack_variant.view')} canAssign={can('po.assign')} />;
}

function buildTiles(counts: PurchaseOrderStatusCounts | null): SummaryTile[] {
  const value = (...statuses: PurchaseOrderStatus[]) =>
    counts ? statuses.reduce((sum, status) => sum + (counts[status] ?? 0), 0) : '—';
  return [
    { id: 'issued', label: 'Issued', value: value('ISSUED'), tone: 'info', note: 'open, nothing received yet' },
    {
      id: 'partial',
      label: 'Partially received',
      value: value('PARTIALLY_RECEIVED'),
      note: 'open, some goods received',
    },
    { id: 'received', label: 'Received', value: value('RECEIVED'), note: 'every line fully received' },
    {
      id: 'ended',
      label: 'Closed or cancelled',
      value: value('CLOSED', 'CANCELLED'),
      tone: 'neutral',
      note: 'final, ended with a reason',
    },
  ];
}

function PurchaseOrdersContent({ now, canManage, canCatalog, canAssign }: { now: Date | undefined; canManage: boolean; canCatalog: boolean; canAssign: boolean }) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const navigate = useNavigate();
  const toast = useToast();
  const settings = useTableSettings(PURCHASE_ORDERS_SCREEN_ID, COLUMNS);
  const searchRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<PurchaseOrderStatus | ''>('');
  const [search, setSearch] = useState('');
  // PUR-1 (13.7): "Assigned to" — all, anyone, nobody, or one purchaser (names need po.assign, 8.14).
  const [assignedTo, setAssignedTo] = useState<string>('');
  const purchaserOptions = usePurchaserOptions(canAssign);
  const [counts, setCounts] = useState<PurchaseOrderStatusCounts | null>(null);
  const [creating, setCreating] = useState(false);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  const suppliers = useSuppliers(creating);
  const catalog = usePackCatalog(canCatalog && creating);

  const appliedSearch = useDebouncedValue(search.trim(), PURCHASE_ORDERS_SEARCH_DEBOUNCE_MS);
  const listQuery: PurchaseOrderListQuery = {
    ...(status ? { status } : {}),
    ...(appliedSearch ? { search: appliedSearch } : {}),
    ...(assignedTo === 'yes' || assignedTo === 'no' ? { assigned: assignedTo } : assignedTo ? { purchaser_id: assignedTo } : {}),
  };
  const list = usePagedList<PurchaseOrderSummary>(
    JSON.stringify(listQuery),
    async cursor => {
      const page = await listPurchaseOrderPage(
        cursor
          ? { ...listQuery, limit: PURCHASE_ORDERS_PAGE_SIZE, cursor }
          : { ...listQuery, limit: PURCHASE_ORDERS_PAGE_SIZE, summary: true },
      );
      if (page.counts) setCounts(page.counts);
      return page;
    },
    describeStockError,
  );
  const state = list.state;

  function handleCreated(order: PurchaseOrderView) {
    setCreating(false);
    toast.success({ title: `${order.po_number} issued`, detail: `${order.lines.length} ${order.lines.length === 1 ? 'line' : 'lines'} · open for receiving` });
    navigate(`/purchase-orders/${order.id}`);
  }

  const newButton = canManage ? (
    <Button onClick={() => setCreating(true)} className="font-semibold">
      New purchase order
    </Button>
  ) : null;

  const shown = state.status === 'live' ? state.rows : [];
  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  const nothingYet = state.status === 'live' && !status && !appliedSearch && !assignedTo && shown.length === 0;

  const filters = (
    <>
      <SearchField
        ref={searchRef}
        label="Search PO number or supplier"
        placeholder="Search PO number or supplier"
        value={search}
        onChange={event => setSearch(event.target.value)}
        onClear={() => setSearch('')}
        {...(isWide ? { shortcutHint: '/' } : {})}
        className={isWide ? 'w-[280px] [&_input]:h-9' : 'min-w-0 flex-1'}
      />
      <div className={`relative flex items-center ${isWide ? 'h-9 w-[210px]' : 'h-11 w-full'}`}>
        <select
          aria-label="Status"
          value={status}
          onChange={event => setStatus(event.target.value as PurchaseOrderStatus | '')}
          className="h-full w-full appearance-none truncate rounded-control border border-line-strong bg-canvas py-0 pl-3 pr-8 text-[13px] font-medium text-ink outline-none transition-colors focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
        >
          <option value="">All statuses</option>
          {PURCHASE_ORDER_STATUSES.map(entry => (
            <option key={entry} value={entry}>
              {PO_STATUS_LABELS[entry]}
            </option>
          ))}
        </select>
        <ChevronDownIcon className="pointer-events-none absolute right-2.5 h-4 w-4 text-ink-secondary" />
      </div>
      <div className={`relative flex items-center ${isWide ? 'h-9 w-[200px]' : 'h-11 w-full'}`}>
        <select
          aria-label={PO_PURCHASER_TEXT.filterLabel}
          value={assignedTo}
          onChange={event => setAssignedTo(event.target.value)}
          className="h-full w-full appearance-none truncate rounded-control border border-line-strong bg-canvas py-0 pl-3 pr-8 text-[13px] font-medium text-ink outline-none transition-colors focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
        >
          <option value="">{PO_PURCHASER_TEXT.filterAll}</option>
          <option value="yes">{PO_PURCHASER_TEXT.filterAnyone}</option>
          <option value="no">{PO_PURCHASER_TEXT.filterNobody}</option>
          {purchaserOptions.state.status === 'live'
            ? purchaserOptions.state.options.map(option => (
                <option key={option.id} value={option.id}>
                  {option.display_name}
                </option>
              ))
            : null}
        </select>
        <ChevronDownIcon className="pointer-events-none absolute right-2.5 h-4 w-4 text-ink-secondary" />
      </div>
    </>
  );

  let body: ReactNode;
  if (state.status === 'error') {
    body = <ErrorState message={state.message} onRetry={list.retry} />;
  } else if (state.status === 'loading') {
    body = <LoadingState label="Loading purchase orders…" />;
  } else if (nothingYet) {
    body = (
      <EmptyState
        icon={<ClipboardListIcon />}
        title="No purchase orders yet"
        message="A purchase order records what was ordered from a supplier. Goods can then be received against it, in one or several deliveries."
        action={canManage ? <Button onClick={() => setCreating(true)}>New purchase order</Button> : undefined}
      />
    );
  } else if (shown.length === 0) {
    body = (
      <p className="px-4 py-10 text-center text-[13px] text-ink-muted">
        {appliedSearch || assignedTo || !status ? 'No purchase orders match your search.' : `No ${PO_STATUS_LABELS[status as PurchaseOrderStatus].toLowerCase()} purchase orders.`}
      </p>
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Purchase orders" maxHeight="calc(100vh - 360px)">
        {shown.map(order => (
          <DataRow key={order.id}>
            {settings.isVisible('po') ? (
              <DataCell>
                <Link to={`/purchase-orders/${order.id}`} className="font-semibold text-ink hover:underline">
                  {order.po_number}
                </Link>
              </DataCell>
            ) : null}
            {settings.isVisible('supplier') ? <DataCell title={order.supplier_name}>{order.supplier_name}</DataCell> : null}
            {settings.isVisible('date') ? <DataCell className="tabular-nums">{formatBusinessDate(order.order_date)}</DataCell> : null}
            {settings.isVisible('status') ? (
              <DataCell>
                <Badge tone={PO_STATUS_TONES[order.status]} dot>
                  {PO_STATUS_LABELS[order.status]}
                </Badge>
              </DataCell>
            ) : null}
            {settings.isVisible('purchaser') ? (
              <DataCell title={order.assigned_purchaser_name ?? ''}>
                {order.assigned_purchaser_name ?? <span className="text-ink-muted">—</span>}
              </DataCell>
            ) : null}
            {settings.isVisible('lines') ? <DataCell numeric>{order.line_count}</DataCell> : null}
            {settings.isVisible('receipts') ? <DataCell numeric>{order.receipt_count}</DataCell> : null}
            {settings.isVisible('updated') ? (
              <DataCell className="text-ink-secondary tabular-nums">{formatDateTime(order.updated_at)}</DataCell>
            ) : null}
            {settings.isVisible('actions') ? (
              <DataCell align="right">
                <Link
                  to={`/purchase-orders/${order.id}`}
                  aria-label={`Open ${order.po_number}`}
                  className="text-[13px] font-medium text-ink-secondary hover:text-ink hover:underline"
                >
                  Open
                </Link>
              </DataCell>
            ) : null}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Purchase orders"
        description="What was ordered from each supplier and how much has been received. An order is open for receiving as soon as it is saved."
        actions={newButton}
      />
      <SummaryTiles ariaLabel="Purchase order summary" tiles={buildTiles(counts)} />
      <section
        aria-label="Purchase orders"
        className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}
      >
        {isWide ? (
          <DataTableToolbar
            className="py-3.5!"
            start={nothingYet ? null : filters}
            end={
              <>
                {state.status === 'live' && !nothingYet ? (
                  <ResultCount>
                    {shown.length}
                    {more ? '+' : ''} {shown.length === 1 && !more ? 'order' : 'orders'}
                  </ResultCount>
                ) : null}
                <ColumnsMenu settings={settings} />
                <DensityToggle settings={settings} />
              </>
            }
          />
        ) : nothingYet ? null : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">{filters}</div>
        )}
        {body}
        {more && shown.length > 0 ? <LoadMore noun="purchase orders" state={more} onLoadMore={list.loadMore} /> : null}
        {state.status === 'live' && !nothingYet ? (
          <p className={`flex gap-1.5 text-xs text-ink-muted ${isWide ? 'border-t border-line px-4 py-3' : 'px-1'}`}>
            <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>
              An order can be edited or cancelled only before its first receipt. A partly received order can be closed when
              the rest will not come. Received, closed and cancelled orders are final.
            </span>
          </p>
        ) : null}
      </section>
      {creating ? (
        <PurchaseOrderFormDialog
          canAssign={canAssign}
          suppliers={suppliers.state}
          onRetrySuppliers={suppliers.retry}
          catalog={catalog.state}
          onRetryCatalog={catalog.retry}
          onSaved={handleCreated}
          onClose={() => setCreating(false)}
          now={now}
        />
      ) : null}
    </div>
  );
}
