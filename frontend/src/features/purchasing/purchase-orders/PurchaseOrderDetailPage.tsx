import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  SummaryTiles,
  getButtonClassName,
  useToast,
  type SummaryTile,
} from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { ArrowRightIcon, InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, formatQuantity } from '../../../lib/format';
import { useMediaQuery } from '../../../lib/use-media-query';
import { describeStockError } from '../../stock/format';
import { ItemNameCode } from '../../stock/ledger/cells';
import { isPositiveQuantity } from '../../stock/quantity';
import { getPurchaseOrder } from '../api';
import { PackQuantity, RateText } from '../cells';
import { formatBusinessDate, isFinalStatus, PO_STATUS_LABELS, PO_STATUS_TONES } from '../format';
import { describePackVariant, useItemsById, usePackCatalog, useSuppliers } from '../lookups';
import type { PurchaseOrder } from '../types';
import { PurchaseOrderFormDialog } from './PurchaseOrderFormDialog';
import { ReasonDialog, type ReasonAction } from './ReasonDialog';

type OrderState = { status: 'loading' } | { status: 'error'; message: string; notFound: boolean } | { status: 'live'; order: PurchaseOrder };

const LINE_COLUMNS: ColumnDef[] = [
  { id: 'no', label: '#', required: true, minWidth: 48, defaultWidth: 56, align: 'right', resizable: false },
  { id: 'item', label: 'Item', required: true, minWidth: 170 },
  { id: 'pack', label: 'Brand · pack', minWidth: 140, defaultWidth: 190 },
  { id: 'ordered', label: 'Ordered', required: true, minWidth: 96, defaultWidth: 118, align: 'right' },
  { id: 'received', label: 'Received', required: true, minWidth: 96, defaultWidth: 118, align: 'right' },
  { id: 'pending', label: 'Pending', required: true, minWidth: 96, defaultWidth: 118, align: 'right' },
  { id: 'excess', label: 'Excess', minWidth: 90, defaultWidth: 110, align: 'right' },
  { id: 'rate', label: 'Rate (est.)', minWidth: 110, defaultWidth: 140, align: 'right' },
];

export const PURCHASE_ORDER_LINES_SCREEN_ID = 'purchase-order-lines';

/**
 * Purchase order detail (Phase 2D, ADR-0010): current lines with ordered,
 * received, pending and excess quantities (derived by the server, D-04) and
 * the linked receipts. po.manage: Edit + Cancel while ISSUED, Close while
 * PARTIALLY_RECEIVED. "Receive goods" links to the Receiving screen when the
 * user has receipt.create and the order is still open.
 */
export function PurchaseOrderDetailPage({ now }: { now?: Date | undefined } = {}) {
  const can = useCan();
  const { id = '' } = useParams<{ id: string }>();
  if (!can('po.view')) {
    return <NoAccessState title="You don't have access to Purchase Orders" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return (
    <PurchaseOrderDetail
      key={id}
      id={id}
      now={now}
      canManage={can('po.manage')}
      canReceive={can('receipt.create')}
      canCatalog={can('pack_variant.view')}
    />
  );
}

function PurchaseOrderDetail({
  id,
  now,
  canManage,
  canReceive,
  canCatalog,
}: {
  id: string;
  now: Date | undefined;
  canManage: boolean;
  canReceive: boolean;
  canCatalog: boolean;
}) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const toast = useToast();
  const settings = useTableSettings(PURCHASE_ORDER_LINES_SCREEN_ID, LINE_COLUMNS);
  const [state, setState] = useState<OrderState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [editing, setEditing] = useState(false);
  const [reasonAction, setReasonAction] = useState<ReasonAction | null>(null);

  const suppliers = useSuppliers();
  const catalog = usePackCatalog(canCatalog);

  useEffect(() => {
    let ignore = false;
    async function load() {
      setState(current => (current.status === 'live' ? current : { status: 'loading' }));
      try {
        const order = await getPurchaseOrder(id);
        if (!ignore) setState({ status: 'live', order });
      } catch (error) {
        if (ignore) return;
        const notFound = error instanceof ApiError && (error.status === 404 || error.status === 400);
        setState({
          status: 'error',
          notFound,
          message: notFound ? 'This purchase order does not exist for your branch.' : describeStockError(error),
        });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [id, reloadToken]);

  const order = state.status === 'live' ? state.order : null;
  const itemIds = useMemo(() => order?.lines.map(line => line.item_id) ?? [], [order]);
  const { items, status: itemsStatus } = useItemsById(itemIds);
  const catalogData = catalog.state.status === 'live' ? catalog.state.data : null;
  const supplierName =
    order && suppliers.state.status === 'live'
      ? (suppliers.state.data.find(supplier => supplier.id === order.supplier_id)?.name ?? 'Unknown supplier')
      : null;

  const backLink = (
    <Link to="/purchase-orders" className="self-start text-[13px] font-medium text-ink-secondary hover:text-ink hover:underline">
      ← Purchase orders
    </Link>
  );

  if (state.status !== 'live' || !order) {
    return (
      <div className="flex flex-col gap-4">
        {backLink}
        <div className="rounded-card border border-line bg-canvas shadow-card">
          {state.status === 'error' ? (
            state.notFound ? (
              <ErrorState title="Purchase order not found" message={state.message} />
            ) : (
              <ErrorState message={state.message} onRetry={() => setReloadToken(token => token + 1)} />
            )
          ) : (
            <LoadingState label="Loading purchase order…" />
          )}
        </div>
      </div>
    );
  }

  const open = order.status === 'ISSUED' || order.status === 'PARTIALLY_RECEIVED';
  // Editing needs the pack names of the current lines once the catalog can be read.
  const editReady = (!canCatalog || catalog.state.status !== 'loading') && itemsStatus !== 'loading';

  const actions: ReactNode[] = [];
  if (canReceive && open) {
    actions.push(
      <Link key="receive" to={`/receiving?po=${encodeURIComponent(order.id)}`} className={getButtonClassName({ className: 'font-semibold' })}>
        Receive goods
        <ArrowRightIcon className="h-4 w-4" />
      </Link>,
    );
  }
  if (canManage && order.status === 'ISSUED') {
    actions.push(
      <Button key="edit" variant="secondary" onClick={() => setEditing(true)} disabled={!editReady}>
        Edit
      </Button>,
      <Button key="cancel" variant="danger-text" onClick={() => setReasonAction('cancel')}>
        Cancel order
      </Button>,
    );
  }
  if (canManage && order.status === 'PARTIALLY_RECEIVED') {
    actions.push(
      <Button key="close" variant="secondary" onClick={() => setReasonAction('close')}>
        Close order
      </Button>,
    );
  }

  const fullyReceived = order.lines.filter(line => !isPositiveQuantity(line.pending_quantity)).length;
  const withExcess = order.lines.filter(line => isPositiveQuantity(line.excess_quantity)).length;
  const tiles: SummaryTile[] = [
    { id: 'lines', label: 'Lines', value: order.lines.length, note: `revision ${order.revision}` },
    {
      id: 'received',
      label: 'Lines fully received',
      value: `${fullyReceived} / ${order.lines.length}`,
      tone: 'info',
      note: fullyReceived === order.lines.length ? 'nothing pending' : `${order.lines.length - fullyReceived} still pending`,
    },
    { id: 'excess', label: 'Lines with excess', value: withExcess, tone: 'neutral', note: 'received more than ordered' },
    {
      id: 'receipts',
      label: 'Receipts',
      value: order.receipts.length,
      note: order.receipts.length === 0 ? 'nothing received yet' : 'linked goods receipts',
    },
  ];

  function handleSaved(updated: PurchaseOrder, message: string) {
    setEditing(false);
    setReasonAction(null);
    setState({ status: 'live', order: updated });
    toast.success({ title: message, detail: `${updated.po_number} · ${PO_STATUS_LABELS[updated.status]}` });
  }

  return (
    <div className="flex flex-col gap-5">
      {backLink}
      <PageIntro
        title={order.po_number}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={PO_STATUS_TONES[order.status]} dot>
              {PO_STATUS_LABELS[order.status]}
            </Badge>
            <span>
              {supplierName ?? '…'} · ordered {formatBusinessDate(order.order_date)} · last change {formatDateTime(order.updated_at)}
            </span>
          </span>
        }
        actions={actions.length > 0 ? actions : null}
      />

      {order.status_reason && isFinalStatus(order.status) ? (
        <div role="note" className="rounded-control border border-line bg-canvas-sunken px-3.5 py-2.5 text-[13px] text-ink-secondary">
          <span className="font-semibold text-ink">{order.status === 'CANCELLED' ? 'Cancelled' : 'Closed'} — reason:</span>{' '}
          {order.status_reason}
        </div>
      ) : null}

      <SummaryTiles ariaLabel="Purchase order summary" tiles={tiles} />

      <section aria-label="Order lines" className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        <h3 className={`text-sm font-bold text-ink ${isWide ? 'border-b border-line px-4 py-3' : ''}`}>Lines</h3>
        <DataTable settings={settings} ariaLabel="Purchase order lines">
          {order.lines.map(line => {
            const item = items.get(line.item_id);
            const pack = catalogData?.packsById.get(line.pack_variant_id);
            const described = pack && catalogData ? describePackVariant(catalogData, pack, item?.base_uom) : null;
            const unit = pack ? catalogData?.uomsById.get(pack.pack_uom_id)?.name : undefined;
            const pending = isPositiveQuantity(line.pending_quantity);
            const excess = isPositiveQuantity(line.excess_quantity);
            return (
              <DataRow key={line.id}>
                {settings.isVisible('no') ? <DataCell numeric className="text-ink-muted">{line.line_no}</DataCell> : null}
                {settings.isVisible('item') ? (
                  <DataCell>
                    {item ? (
                      <ItemNameCode name={item.item_name} code={item.item_code} density={settings.density} />
                    ) : (
                      <span className="text-ink-muted">Unknown item</span>
                    )}
                  </DataCell>
                ) : null}
                {settings.isVisible('pack') ? (
                  <DataCell title={described?.label}>{described?.label ?? <span className="text-ink-muted">—</span>}</DataCell>
                ) : null}
                {settings.isVisible('ordered') ? (
                  <DataCell numeric>
                    <PackQuantity value={line.ordered_quantity} unit={unit} />
                  </DataCell>
                ) : null}
                {settings.isVisible('received') ? (
                  <DataCell numeric>
                    <PackQuantity value={line.received_quantity} unit={unit} />
                  </DataCell>
                ) : null}
                {settings.isVisible('pending') ? (
                  <DataCell numeric className={pending ? '' : 'text-ink-muted'}>
                    {pending ? <PackQuantity value={line.pending_quantity} unit={unit} /> : '—'}
                  </DataCell>
                ) : null}
                {settings.isVisible('excess') ? (
                  <DataCell numeric>
                    {excess ? (
                      <Badge tone="info">+{formatQuantity(line.excess_quantity).text}{unit ? ` ${unit}` : ''}</Badge>
                    ) : (
                      <span className="text-ink-muted">—</span>
                    )}
                  </DataCell>
                ) : null}
                {settings.isVisible('rate') ? (
                  <DataCell numeric>
                    {line.rate !== null ? <RateText value={line.rate} unit={unit} /> : <span className="text-ink-muted">—</span>}
                  </DataCell>
                ) : null}
              </DataRow>
            );
          })}
        </DataTable>
        <p className={`flex gap-1.5 text-xs text-ink-muted ${isWide ? 'border-t border-line px-4 py-3' : 'px-1'}`}>
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            Quantities are in packs. Received, pending and excess come from the goods receipts against this order. The rate is an
            optional estimate — the bill rate is entered when goods are received.
            {catalog.state.status === 'not-allowed' ? ' Brand and pack names need the “List pack variants” permission.' : ''}
          </span>
        </p>
      </section>

      <section aria-label="Receipts" className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        <h3 className={`text-sm font-bold text-ink ${isWide ? 'border-b border-line px-4 py-3' : ''}`}>Receipts</h3>
        {order.receipts.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-muted">No goods have been received against this order yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {order.receipts.map(receipt => (
              <li key={receipt.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]">
                <span className="font-semibold text-ink">Received {formatBusinessDate(receipt.receipt_date)}</span>
                <span className="text-ink-secondary">
                  {receipt.supplier_bill_no ? `Bill ${receipt.supplier_bill_no}` : 'No bill number'}
                </span>
                <span className="text-xs text-ink-muted tabular-nums">recorded {formatDateTime(receipt.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {editing ? (
        <PurchaseOrderFormDialog
          order={order}
          items={items}
          suppliers={suppliers.state}
          onRetrySuppliers={suppliers.retry}
          catalog={catalog.state}
          onRetryCatalog={catalog.retry}
          onSaved={updated => handleSaved(updated, 'Purchase order updated')}
          onClose={() => setEditing(false)}
          now={now}
        />
      ) : null}
      {reasonAction ? (
        <ReasonDialog
          action={reasonAction}
          order={order}
          onDone={updated => handleSaved(updated, reasonAction === 'cancel' ? 'Purchase order cancelled' : 'Purchase order closed')}
          onClose={() => setReasonAction(null)}
        />
      ) : null}
    </div>
  );
}
