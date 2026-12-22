import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Button, ErrorState, LoadingState, NoAccessState, PageIntro, Select, useToast } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { HistoryIcon, PlusIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, plural } from '../../../lib/format';
import { usePagedList } from '../../../lib/paging';
import { formatPlainDate } from '../../stock/receiving/helpers';
import { usePackCatalog, useSuppliers } from '../lookups';
import { PurchaseOrderFormDialog, type PurchaseOrderDraft } from '../purchase-orders/PurchaseOrderFormDialog';
import { useRefetchOnFocus } from '../supplier-ledger/hooks';
import { amountText } from '../supplier-ledger/messages';
import { TwoLine } from '../supplier-ledger/parts';
import type { PurchaseOrderView } from '../types';
import { getRepeatDraft, listRepeatingOrders } from './api';
import {
  daysText,
  describeRepeatError,
  draftSourceLabel,
  DRAFT_STATE,
  openDraftsText,
  plain,
  RATE_SOURCE,
  repeatPackLabel,
  SKIP_REASON,
  todayChip,
} from './messages';
import { RepeatHistoryDialog, RepeatOrderFormDialog, SkipDraftDialog } from './RepeatDialogs';
import type { RepeatDraft, RepeatList, RepeatOrder, RepeatStatus } from './types';

export const REPEATING_ORDERS_PATH = '/repeating-orders';

const DRAFT_COLUMNS: readonly ColumnDef[] = [
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 140, defaultWidth: 220 },
  { id: 'made', label: 'Bana', required: true, minWidth: 120, defaultWidth: 160 },
  { id: 'items', label: 'Items', minWidth: 64, defaultWidth: 90, align: 'right' },
  { id: 'estimate', label: 'Andazan Rs', required: true, minWidth: 96, defaultWidth: 130, align: 'right' },
  { id: 'actions', label: 'Faisla', required: true, hideLabel: true, minWidth: 340, defaultWidth: 360, resizable: false },
];

const ORDER_COLUMNS: readonly ColumnDef[] = [
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 140, defaultWidth: 210 },
  { id: 'days', label: 'Kis din', required: true, minWidth: 120, defaultWidth: 200 },
  { id: 'items', label: 'Items', minWidth: 64, defaultWidth: 80, align: 'right' },
  { id: 'estimate', label: 'Andazan Rs', minWidth: 96, defaultWidth: 130, align: 'right' },
  { id: 'today', label: 'Aaj', required: true, minWidth: 140, defaultWidth: 180 },
  { id: 'actions', label: 'Actions', required: true, hideLabel: true, minWidth: 150, defaultWidth: 160, resizable: false },
];

const STATUS_OPTIONS: { value: RepeatStatus; label: string }[] = [
  { value: 'RUNNING', label: 'Chalte hue' },
  { value: 'STOPPED', label: 'Band' },
  { value: 'ALL', label: 'Sab' },
];

/** D-4 / D-5: the draft's lines for the normal PO dialog; lines of an inactive item or pack are listed, not put on it. */
export function toPurchaseOrderDraft(draft: RepeatDraft): PurchaseOrderDraft {
  return {
    supplier_id: draft.supplier.id,
    repeat_draft_id: draft.id,
    source_label: draftSourceLabel(draft, formatPlainDate(draft.business_date)),
    lines: (draft.lines ?? []).map(line => ({
      item_id: line.item.id,
      item_name: line.item.name,
      item_code: line.item.code,
      brand_id: line.pack.brand.id,
      pack_variant_id: line.skip_reason ? null : line.pack.id,
      pack_label: repeatPackLabel(line.pack),
      pack_uom_name: line.pack.uom_name,
      ordered_quantity: plain(line.quantity),
      rate: line.rate === null ? undefined : plain(line.rate),
      rate_label: RATE_SOURCE[line.rate_source] ?? undefined,
      left_out_reason: line.skip_reason ? SKIP_REASON[line.skip_reason] : undefined,
    })),
  };
}

type Open = { kind: 'new' } | { kind: 'change' | 'history'; order: RepeatOrder } | { kind: 'skip'; draft: RepeatDraft } | null;

/**
 * Repeating orders `/repeating-orders` (Mahir 4.4 Part C contract 5; picture Repeat). `po.view` sees the day's drafts
 * and the orders (the read makes today's drafts, D-1); `po.manage` (Owner, Manager) creates, changes, stops, skips and
 * confirms. Confirm opens the normal PO dialog; nothing goes to the supplier by itself.
 */
export function RepeatingOrdersPage({ now }: { now?: Date | undefined } = {}) {
  const can = useCan();
  if (!can('po.view')) {
    return <NoAccessState title="You don't have access to Repeating orders" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <RepeatingOrders manage={can('po.manage')} canCatalog={can('pack_variant.view')} now={now} />;
}

function RepeatingOrders({ manage, canCatalog, now }: { manage: boolean; canCatalog: boolean; now: Date | undefined }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [status, setStatus] = useState<RepeatStatus>('RUNNING');
  const [open, setOpen] = useState<Open>(null);
  const [confirming, setConfirming] = useState<RepeatDraft | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const suppliers = useSuppliers(confirming !== null);
  const catalog = usePackCatalog(canCatalog && confirming !== null);
  const draftSettings = useTableSettings('repeat-drafts', DRAFT_COLUMNS);
  const orderSettings = useTableSettings(manage ? 'repeat-orders-manage' : 'repeat-orders', ORDER_COLUMNS);
  const { state, retry } = usePagedList<RepeatList>(status, async () => ({ rows: [await listRepeatingOrders(status)], nextCursor: null }), describeRepeatError);
  useRefetchOnFocus(retry);

  const list = state.status === 'live' ? (state.rows[0] ?? null) : null;
  const drafts = list?.drafts ?? [];
  const openCount = drafts.filter(draft => draft.state === 'OPEN').length;

  async function review(draft: RepeatDraft) {
    setReading(draft.id);
    try {
      const full = await getRepeatDraft(draft.id);
      if (full.state === 'OPEN') setConfirming(full);
      else {
        toast.error({ title: 'Yeh kacha order ab khula nahi', detail: `${full.supplier.name}: ${DRAFT_STATE[full.state].label}.` });
        retry();
      }
    } catch (error) {
      toast.error({ title: 'Kacha order nahi khul saka', detail: describeRepeatError(error) });
      retry();
    } finally {
      setReading(null);
    }
  }

  function confirmed(order: PurchaseOrderView) {
    setConfirming(null);
    toast.success({ title: `${order.po_number} ban gaya`, detail: 'Kacha order confirm ho gaya.' });
    retry();
  }

  function draftCell(draft: RepeatDraft, id: string): ReactNode {
    switch (id) {
      case 'supplier':
        return (
          <DataCell key={id} className="font-bold" title={draft.supplier.name}>
            {draft.supplier.name}
          </DataCell>
        );
      case 'made':
        return (
          <DataCell key={id} wrap className="tabular-nums">
            {formatDateTime(draft.made_at)}
          </DataCell>
        );
      case 'items':
        return (
          <DataCell key={id} numeric>
            {draft.item_count}
          </DataCell>
        );
      case 'estimate':
        return (
          <DataCell key={id} numeric className="font-semibold">
            {amountText(draft.estimate)}
          </DataCell>
        );
      default: {
        if (draft.state === 'OPEN' && manage) {
          return (
            <DataCell key={id}>
              <span className="flex flex-wrap gap-2 py-2">
                <Button size="sm" onClick={() => void review(draft)} loading={reading === draft.id} disabled={reading !== null} aria-label={`Dekhein aur confirm karein: ${draft.supplier.name}`}>
                  Dekhein aur confirm karein
                </Button>
                <Button size="sm" variant="secondary" className="text-danger-700!" onClick={() => setOpen({ kind: 'skip', draft })} aria-label={`Is dafa nahi: ${draft.supplier.name}`}>
                  Is dafa nahi
                </Button>
              </span>
            </DataCell>
          );
        }
        const chip = DRAFT_STATE[draft.state];
        const po = draft.decision?.purchase_order;
        return (
          <DataCell key={id} wrap>
            <span className="flex flex-wrap items-center gap-2 py-2">
              <Badge tone={chip.tone}>{chip.label}</Badge>
              {po ? (
                <Link to={`/purchase-orders/${po.id}`} className="font-semibold text-action hover:underline">
                  {po.po_number}
                </Link>
              ) : null}
              {draft.decision?.reason ? <span className="text-xs text-ink-secondary">{draft.decision.reason}</span> : null}
              {draft.decision ? <span className="text-xs text-ink-muted">{draft.decision.by.name}</span> : null}
            </span>
          </DataCell>
        );
      }
    }
  }

  function orderCell(order: RepeatOrder, id: string): ReactNode {
    switch (id) {
      case 'supplier':
        return (
          <DataCell key={id} wrap className="font-bold">
            <TwoLine wrap main={order.supplier.name} sub={order.supplier.active ? null : 'Band supplier'} />
          </DataCell>
        );
      case 'days':
        return (
          <DataCell key={id} wrap>
            {order.stopped ? '–' : daysText(order.days)}
          </DataCell>
        );
      case 'items':
        return (
          <DataCell key={id} numeric>
            {order.lines.length}
          </DataCell>
        );
      case 'estimate':
        return (
          <DataCell key={id} numeric>
            {amountText(order.estimate)}
          </DataCell>
        );
      case 'today': {
        const chip = todayChip(order.today, order.stopped);
        return (
          <DataCell key={id} wrap>
            <TwoLine wrap main={<Badge tone={chip.tone}>{chip.label}</Badge>} sub={order.stopped ? order.stop_reason : null} />
          </DataCell>
        );
      }
      default:
        return (
          <DataCell key={id}>
            <span className="flex flex-nowrap gap-1.5 py-1.5">
              {manage && !order.stopped ? (
                <Button size="xs" variant="secondary" aria-label={`Badlein: ${order.supplier.name}`} onClick={() => setOpen({ kind: 'change', order })}>
                  Badlein
                </Button>
              ) : null}
              <Button size="xs" variant="ghost" aria-label={`Record: ${order.supplier.name}`} title="Record" onClick={() => setOpen({ kind: 'history', order })}>
                <HistoryIcon className="h-4 w-4" />
              </Button>
            </span>
          </DataCell>
        );
    }
  }

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Repeating orders aa rahe hain…" rows={4} />;
  else if (state.status === 'error') body = <ErrorState title="Repeating orders nahi khul sake" message={state.message} onRetry={retry} />;
  else if (list) {
    const orders = list.orders;
    body = (
      <>
        {openCount > 0 ? (
          <p role="status" className="rounded-card bg-info-50 px-3.5 py-3 text-[14px] leading-6 text-ink">
            <b>{openDraftsText(openCount)}</b> Dekh kar confirm karein, tab PO banega.
          </p>
        ) : (
          <p className="text-[13.5px] text-ink-secondary">Aaj koi kacha order baqi nahi.</p>
        )}
        {drafts.length > 0 ? (
          <section aria-label="Kache order" className="overflow-hidden rounded-card border border-line bg-canvas shadow-card">
            <DataTable settings={draftSettings} ariaLabel="Kache order">
              {drafts.map(draft => (
                <DataRow key={draft.id} data-testid={`draft-${draft.id}`}>
                  {draftSettings.visibleColumns.map(column => draftCell(draft, column.id))}
                </DataRow>
              ))}
            </DataTable>
          </section>
        ) : null}
        <section aria-label="Repeating orders" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="text-[17px] font-extrabold text-ink">Repeating orders</h2>
            <div className="w-[180px]">
              <Select label="Dikhayein" options={STATUS_OPTIONS} value={status} onChange={event => setStatus(event.target.value as RepeatStatus)} />
            </div>
          </div>
          <div className="overflow-hidden rounded-card border border-line bg-canvas shadow-card">
            {orders.length === 0 ? (
              <p className="px-4 py-10 text-center text-[13px] text-ink-muted">
                {status === 'STOPPED' ? 'Koi band repeating order nahi.' : manage ? 'Abhi koi repeating order nahi. "Naya repeating order" se banayein.' : 'Abhi koi repeating order nahi.'}
              </p>
            ) : (
              <DataTable settings={orderSettings} ariaLabel="Repeating orders">
                {orders.map(order => (
                  <DataRow key={order.id} data-testid={`order-${order.id}`}>
                    {orderSettings.visibleColumns.map(column => orderCell(order, column.id))}
                  </DataRow>
                ))}
              </DataTable>
            )}
          </div>
          {orders.length > 0 ? (
            <p aria-live="polite" className="text-[13px] text-ink-secondary">
              {plural(orders.length, 'repeating order', 'repeating orders')}
            </p>
          ) : null}
        </section>
      </>
    );
  }

  const saved = () => {
    setOpen(null);
    retry();
  };

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Repeating orders"
        description="Jo maal har hafte muqarrar din aata hai, us ka kacha order software khud banata hai. Supplier ko khud kuch nahi jata."
        actions={
          manage ? (
            <Button onClick={() => setOpen({ kind: 'new' })}>
              <PlusIcon className="h-4 w-4" /> Naya repeating order
            </Button>
          ) : null
        }
      />
      {body}
      <p className="text-[14px] leading-6 text-ink-secondary">
        Confirm wahi karta hai jo aaj PO banata hai: Owner aur Manager. Confirm karte waqt miqdar badal sakte hain.
      </p>

      {open?.kind === 'new' ? <RepeatOrderFormDialog onSaved={saved} onClose={() => setOpen(null)} /> : null}
      {open?.kind === 'change' ? <RepeatOrderFormDialog order={open.order} onSaved={saved} onClose={() => setOpen(null)} /> : null}
      {open?.kind === 'history' ? <RepeatHistoryDialog order={open.order} onClose={() => setOpen(null)} /> : null}
      {open?.kind === 'skip' ? <SkipDraftDialog draft={open.draft} onDone={saved} onClose={() => setOpen(null)} /> : null}
      {confirming ? (
        <PurchaseOrderFormDialog
          draft={toPurchaseOrderDraft(confirming)}
          suppliers={suppliers.state}
          onRetrySuppliers={suppliers.retry}
          catalog={catalog.state}
          onRetryCatalog={catalog.retry}
          onSaved={confirmed}
          onOpenOrder={id => {
            setConfirming(null);
            toast.error({ title: 'Is kache order ka PO pehle ban chuka hai', detail: 'Wahi PO khol rahe hain.' });
            navigate(`/purchase-orders/${id}`);
          }}
          onClose={() => setConfirming(null)}
          now={now}
        />
      ) : null}
    </div>
  );
}
