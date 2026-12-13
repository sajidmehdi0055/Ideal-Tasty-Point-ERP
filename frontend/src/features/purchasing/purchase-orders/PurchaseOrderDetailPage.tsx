import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  ErrorState,
  LoadingState,
  Modal,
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
import { formatBusinessDate, isFinalStatus, packSizeLabel, PO_STATUS_LABELS, PO_STATUS_TONES } from '../format';
import { usePackCatalog, useSuppliers } from '../lookups';
import type { PurchaseOrderView } from '../types';
import { PurchaseOrderFormDialog } from './PurchaseOrderFormDialog';
import { ReasonDialog, type ReasonAction } from './ReasonDialog';
import { getPoPurchases } from '../../purchaser/api';
import { PO_PURCHASER_TEXT } from '../../purchaser/messages';
import { PoPurchasesPanel } from '../../purchaser/PoPurchasesPanel';
import { AssignPurchaserDialog } from './AssignPurchaserDialog';

type OrderState = { status: 'loading' } | { status: 'error'; message: string; notFound: boolean } | { status: 'live'; order: PurchaseOrderView };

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
 * ADR-0021: one request opens the screen — the order carries its supplier name
 * and each line its item, brand and pack names. Suppliers and the pack catalog
 * are read only when Edit is opened.
 *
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
      canAssign={can('po.assign')}
      canViewPurchases={can('purchaser.purchase.view_all')}
    />
  );
}

function PurchaseOrderDetail({
  id,
  now,
  canManage,
  canReceive,
  canCatalog,
  canAssign,
  canViewPurchases,
}: {
  id: string;
  now: Date | undefined;
  canManage: boolean;
  canReceive: boolean;
  canCatalog: boolean;
  /** PUR-1 (pur-1-contract 9.1, 13.7): po.assign — Assign / Change / Remove the purchaser. */
  canAssign: boolean;
  /** PUR-1 13.7: purchaser.purchase.view_all — the Purchases tab and the edit warning. */
  canViewPurchases: boolean;
}) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const toast = useToast();
  const settings = useTableSettings(PURCHASE_ORDER_LINES_SCREEN_ID, LINE_COLUMNS);
  const [state, setState] = useState<OrderState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [editing, setEditing] = useState(false);
  const [reasonAction, setReasonAction] = useState<ReasonAction | null>(null);
  const [tab, setTab] = useState<'order' | 'purchases'>('order');
  const [assigning, setAssigning] = useState<'assign' | 'remove' | null>(null);
  const [editWarning, setEditWarning] = useState<number | null>(null);
  const [checkingEdit, setCheckingEdit] = useState(false);

  const suppliers = useSuppliers(editing);
  const catalog = usePackCatalog(canCatalog && editing);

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

  /** PUR-1 6.7 / 13.7: before an edit, warn when purchaser entries exist on the order (view_all holders can see them). */
  async function startEdit() {
    if (!canViewPurchases || !order) {
      setEditing(true);
      return;
    }
    setCheckingEdit(true);
    try {
      const purchases = await getPoPurchases(order.id);
      const count = purchases.purchases.filter(entry => entry.status === 'SUBMITTED' || entry.status === 'RECEIVED').length;
      if (count > 0) setEditWarning(count);
      else setEditing(true);
    } catch {
      // The warning is a courtesy; the server still guards the order date (409 PO_DATE_LOCKED).
      setEditing(true);
    } finally {
      setCheckingEdit(false);
    }
  }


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
      <Button key="edit" variant="secondary" loading={checkingEdit} onClick={() => void startEdit()}>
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

  function handleSaved(updated: PurchaseOrderView, message: string) {
    setEditing(false);
    setReasonAction(null);
    setAssigning(null);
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
              {order.supplier_name} · ordered {formatBusinessDate(order.order_date)} · last change {formatDateTime(order.updated_at)}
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

      {canAssign || order.assigned_purchaser_id ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control border border-line bg-canvas px-3.5 py-2.5 text-[13px]" data-testid="po-purchaser">
          <span className="font-semibold text-ink">{PO_PURCHASER_TEXT.purchaser}:</span>{' '}
          <span className="text-ink-secondary">
            {order.assigned_purchaser_id
              ? PO_PURCHASER_TEXT.since(order.assigned_purchaser_name ?? '—', order.assigned_at ? formatDateTime(order.assigned_at) : '—')
              : PO_PURCHASER_TEXT.none}
          </span>
          {canAssign && open ? (
            <span className="ml-auto flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setAssigning('assign')}>
                {order.assigned_purchaser_id ? PO_PURCHASER_TEXT.change : PO_PURCHASER_TEXT.assign}
              </Button>
              {order.assigned_purchaser_id ? (
                <Button size="sm" variant="danger-text" onClick={() => setAssigning('remove')}>
                  {PO_PURCHASER_TEXT.remove}
                </Button>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}

      {canViewPurchases ? (
        <div role="tablist" aria-label="Purchase order views" className="flex w-full max-w-[360px] rounded-control border border-line bg-canvas-sunken p-[3px]">
          {(['order', 'purchases'] as const).map(value => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              onClick={() => setTab(value)}
              className={`h-[30px] flex-1 rounded-[4px] text-[13px] ${tab === value ? 'bg-canvas font-semibold text-ink shadow-card' : 'font-medium text-ink-muted hover:text-ink'}`}
            >
              {value === 'order' ? PO_PURCHASER_TEXT.orderTab : PO_PURCHASER_TEXT.purchasesTab}
            </button>
          ))}
        </div>
      ) : null}

      {tab === 'purchases' && canViewPurchases ? (
        <section role="tabpanel" aria-label={PO_PURCHASER_TEXT.purchasesTab} className="rounded-card border border-line bg-canvas shadow-card">
          <PoPurchasesPanel poId={order.id} />
        </section>
      ) : (
      <>
      <SummaryTiles ariaLabel="Purchase order summary" tiles={tiles} />

      <section aria-label="Order lines" className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        <h3 className={`text-sm font-bold text-ink ${isWide ? 'border-b border-line px-4 py-3' : ''}`}>Lines</h3>
        <DataTable settings={settings} ariaLabel="Purchase order lines">
          {order.lines.map(line => {
            const packLabel = `${line.brand_name} · ${packSizeLabel(line.pack_uom_name, line.conversion_factor, line.base_uom)}`;
            const unit = line.pack_uom_name;
            const pending = isPositiveQuantity(line.pending_quantity);
            const excess = isPositiveQuantity(line.excess_quantity);
            return (
              <DataRow key={line.id}>
                {settings.isVisible('no') ? <DataCell numeric className="text-ink-muted">{line.line_no}</DataCell> : null}
                {settings.isVisible('item') ? (
                  <DataCell>
                    <ItemNameCode name={line.item_name} code={line.item_code} density={settings.density} />
                  </DataCell>
                ) : null}
                {settings.isVisible('pack') ? <DataCell title={packLabel}>{packLabel}</DataCell> : null}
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
      </>
      )}

      {editing ? (
        <PurchaseOrderFormDialog
          order={order}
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
      {assigning ? (
        <AssignPurchaserDialog order={order} remove={assigning === 'remove'} onDone={handleSaved} onClose={() => setAssigning(null)} />
      ) : null}
      {editWarning !== null ? (
        <Modal
          open
          title={PO_PURCHASER_TEXT.editWarnTitle}
          onClose={() => setEditWarning(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setEditWarning(null)}>
                Cancel
              </Button>
              <Button
                onClick={() => {
                  setEditWarning(null);
                  setEditing(true);
                }}
              >
                {PO_PURCHASER_TEXT.editAnyway}
              </Button>
            </>
          }
        >
          <p className="text-[13.5px] text-ink-secondary">{PO_PURCHASER_TEXT.editWarn(editWarning)}</p>
        </Modal>
      ) : null}
    </div>
  );
}
