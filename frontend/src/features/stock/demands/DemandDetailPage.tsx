import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  SummaryTiles,
  useToast,
  type SummaryTile,
} from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { ArrowRightIcon, InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, formatQuantity, unitLabel } from '../../../lib/format';
import { isNewer, LIVE_REFETCH_DEBOUNCE_MS, useLiveRows } from '../../../lib/live';
import { useMediaQuery } from '../../../lib/use-media-query';
import { describeStockError } from '../format';
import { ChangedElsewhereBar } from '../../../lib/changed-elsewhere-bar';
import { ItemNameCode } from '../ledger/cells';
import { isPositiveQuantity } from '../quantity';
import { TransferStatusBadge } from '../transfers/TransferStatusBadge';
import { getDemand } from './api';
import { ApproveLinesDialog } from './ApproveLinesDialog';
import { ApprovalBadge, DemandStatusBadge } from './badges';
import { CancelDemandDialog } from './CancelDemandDialog';
import { CloseRemainderDialog } from './CloseRemainderDialog';
import { SendFromDemandDialog } from './SendFromDemandDialog';
import { isOpenStatus, type Requisition, type RequisitionLine } from './types';
import type { StockTransferStatus } from '../transfers/types';

type DemandState = { status: 'loading' } | { status: 'error'; message: string; notFound: boolean } | { status: 'live'; demand: Requisition };
type DialogKind = 'approve' | 'send' | 'close' | 'cancel';

const LINE_COLUMNS: ColumnDef[] = [
  { id: 'no', label: '#', required: true, minWidth: 44, defaultWidth: 52, align: 'right', resizable: false },
  { id: 'item', label: 'Item', required: true, minWidth: 170, defaultWidth: 220 },
  { id: 'requested', label: 'Requested', required: true, minWidth: 96, defaultWidth: 112, align: 'right' },
  { id: 'approval', label: 'Approval', required: true, minWidth: 150, defaultWidth: 210 },
  { id: 'sent', label: 'Sent', required: true, minWidth: 90, defaultWidth: 104, align: 'right' },
  { id: 'closed', label: 'Closed', minWidth: 110, defaultWidth: 170 },
  { id: 'open', label: 'Still open', required: true, minWidth: 96, defaultWidth: 110, align: 'right' },
];

function Qty({ value, unit }: { value: string; unit: string }) {
  return (
    <span className="tabular-nums">
      {formatQuantity(value).text} <span className="text-ink-muted">{unit}</span>
    </span>
  );
}

/** "by Ali — from phone notification (Ali's phone)" (P1b, design 4.4 "Audit"). */
export function decisionByText(line: Pick<RequisitionLine, 'decided_by_name' | 'decided_via'>): string | null {
  if (!line.decided_by_name) return null;
  const via = line.decided_via;
  const origin = !via ? ''
    : via.channel === 'LOCK_SCREEN' ? ` — from phone notification${via.device_label ? ` (${via.device_label})` : ''}`
      : via.channel === 'PUSH' ? ' — from phone notification'
        : ' — from notification';
  return `by ${line.decided_by_name}${origin}`;
}

function ApprovalCell({ line, unit }: { line: RequisitionLine; unit: string }) {
  const lower = line.approval_state === 'APPROVED' && line.approved_quantity !== null && line.approved_quantity !== line.requested_quantity;
  return (
    <span className="flex min-w-0 flex-col gap-0.5 py-1 leading-tight">
      <span className="flex items-center gap-1.5">
        <ApprovalBadge state={line.approval_state} />
        {line.approval_state === 'APPROVED' && line.approved_quantity !== null ? (
          <span className={`text-xs tabular-nums ${lower ? 'font-semibold text-warning-700' : 'text-ink-secondary'}`}>
            {formatQuantity(line.approved_quantity).text} {unit}
          </span>
        ) : null}
      </span>
      {decisionByText(line) ? <span className="text-[11.5px] text-ink-muted">{decisionByText(line)}</span> : null}
      {line.decision_reason ? (
        <span className="truncate text-[11.5px] text-ink-muted" title={line.decision_reason}>
          {line.decision_reason}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Demand detail (`/stock/demands/:id`, ADR-0019 D-03): requested, approval,
 * sent, closed and still-open per line (all derived by the server) and the
 * linked transfers. Actions by permission and state: Approve / reject
 * (requisition.approve), Send from demand and Close remainder
 * (requisition.fulfil), Cancel (creator with requisition.create, or
 * requisition.cancel; only while nothing is sent).
 */
export function DemandDetailPage() {
  const can = useCan();
  const { id = '' } = useParams<{ id: string }>();
  if (!can('requisition.view')) {
    return <NoAccessState title="You don't have access to Kitchen demands" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DemandDetail key={id} id={id} />;
}

function DemandDetail({ id }: { id: string }) {
  const can = useCan();
  const user = useCurrentUser();
  const toast = useToast();
  const isWide = useMediaQuery('(min-width: 768px)');
  const settings = useTableSettings('stock-demand-lines', LINE_COLUMNS);
  const [state, setState] = useState<DemandState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  // Live data (design 7.3): the newest version announced for this demand, and
  // a new key for an open dialog after "Reload" (a fresh form on fresh data).
  const [announced, setAnnounced] = useState<string | undefined>();
  const [dialogEpoch, setDialogEpoch] = useState(0);
  const [reloading, setReloading] = useState(false);
  const transferVersions = useRef(new Map<string, string>());

  useEffect(() => {
    let ignore = false;
    async function load() {
      setState(current => (current.status === 'live' ? current : { status: 'loading' }));
      try {
        const demand = await getDemand(id);
        // An older answer never replaces a newer demand on screen (design 7.2).
        if (!ignore) setState(current => (current.status === 'live' && isNewer(current.demand.live_version, demand.live_version) ? current : { status: 'live', demand }));
      } catch (error) {
        if (ignore) return;
        const notFound = error instanceof ApiError && (error.status === 404 || error.status === 400);
        setState({ status: 'error', notFound, message: notFound ? 'This demand does not exist, or it belongs to another kitchen.' : describeStockError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [id, reloadToken]);

  const shownVersion = state.status === 'live' ? state.demand.live_version : undefined;
  const changed = state.status === 'live' && isNewer(announced, shownVersion);
  // No dialog open: read this one demand again, debounced. With a dialog open
  // the form is not changed under the person: a bar offers "Reload" instead.
  useEffect(() => {
    if (!changed || dialog) return;
    const timer = setTimeout(() => setReloadToken(token => token + 1), LIVE_REFETCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [changed, dialog, announced]);

  useLiveRows('REQUISITION', {
    onData: event => {
      if (event.id === id) setAnnounced(current => (isNewer(event.version, current) ? event.version : current));
    },
    onReset: () => setReloadToken(token => token + 1),
  });
  // Its transfers' rows patch in place from TRANSFER events (status, received or cancelled).
  useLiveRows('TRANSFER', {
    onData: event => {
      const seen = transferVersions.current.get(event.id);
      if (seen !== undefined && !isNewer(event.version, seen)) return;
      const status = event.fields.status as StockTransferStatus | undefined;
      setState(current => {
        if (current.status !== 'live' || !status || !current.demand.transfers.some(transfer => transfer.id === event.id)) return current;
        transferVersions.current.set(event.id, event.version);
        return {
          ...current,
          demand: { ...current.demand, transfers: current.demand.transfers.map(transfer => (transfer.id === event.id ? { ...transfer, status } : transfer)) },
        };
      });
    },
  });

  async function reloadUnderDialog() {
    setReloading(true);
    try {
      const fresh = await getDemand(id);
      setState(current => (current.status === 'live' && isNewer(current.demand.live_version, fresh.live_version) ? current : { status: 'live', demand: fresh }));
      if (!isOpenStatus(fresh.status)) setDialog(null);
      setDialogEpoch(epoch => epoch + 1);
    } catch {
      // The bar stays; the person can try again.
    } finally {
      setReloading(false);
    }
  }

  const backLink = (
    <Link to="/stock/demands" className="self-start text-[13px] font-medium text-ink-secondary hover:text-ink hover:underline">
      ← Kitchen demands
    </Link>
  );

  if (state.status !== 'live') {
    return (
      <div className="flex flex-col gap-4">
        {backLink}
        <div className="rounded-card border border-line bg-canvas shadow-card">
          {state.status === 'error' ? (
            state.notFound ? (
              <ErrorState title="Demand not found" message={state.message} />
            ) : (
              <ErrorState message={state.message} onRetry={() => setReloadToken(token => token + 1)} />
            )
          ) : (
            <LoadingState label="Loading demand…" />
          )}
        </div>
      </div>
    );
  }

  const demand = state.demand;
  const open = isOpenStatus(demand.status);
  const waitingLines = demand.lines.filter(line => line.approval_state === 'WAITING' && !line.closed);
  const readyLines = demand.lines.filter(line => isPositiveQuantity(line.can_send_quantity));
  const openLines = demand.lines.filter(line => isPositiveQuantity(line.open_quantity) && !line.closed);
  const sentAny = demand.lines.some(line => isPositiveQuantity(line.sent_quantity));
  const mayCancel = demand.status === 'OPEN' && !sentAny
    && (can('requisition.cancel') || (can('requisition.create') && demand.created_by === user.id));

  const actions: ReactNode[] = [];
  if (open && can('requisition.approve') && waitingLines.length > 0) {
    actions.push(
      <Button key="approve" onClick={() => setDialog('approve')} className="font-semibold">
        Approve / reject
      </Button>,
    );
  }
  if (open && can('requisition.fulfil') && readyLines.length > 0) {
    actions.push(
      <Button key="send" onClick={() => setDialog('send')} variant={actions.length > 0 ? 'secondary' : 'primary'} className="font-semibold">
        Send from demand
        <ArrowRightIcon className="h-4 w-4" />
      </Button>,
    );
  }
  if (open && can('requisition.fulfil') && openLines.length > 0) {
    actions.push(
      <Button key="close" variant="secondary" onClick={() => setDialog('close')}>
        Close remainder
      </Button>,
    );
  }
  if (mayCancel) {
    actions.push(
      <Button key="cancel" variant="danger-text" onClick={() => setDialog('cancel')}>
        Cancel demand
      </Button>,
    );
  }

  const tiles: SummaryTile[] = [
    { id: 'lines', label: 'Lines', value: demand.lines.length, note: `${demand.transfers.length} ${demand.transfers.length === 1 ? 'transfer' : 'transfers'}` },
    { id: 'waiting', label: 'Waiting approval', value: waitingLines.length, note: 'a Manager or Owner decides', tone: 'info' },
    { id: 'ready', label: 'Ready to send', value: readyLines.length, note: 'lines that can be sent now', tone: 'info' },
    { id: 'open', label: 'Lines still open', value: openLines.length, note: openLines.length === 0 ? 'nothing more is owed' : 'not yet sent or closed' },
  ];

  const notice = changed && dialog ? <ChangedElsewhereBar reloading={reloading} onReload={() => void reloadUnderDialog()} /> : undefined;

  function done(updated: Requisition, title: string, detail?: string) {
    setDialog(null);
    setState(current => (current.status === 'live' && isNewer(current.demand.live_version, updated.live_version) ? current : { status: 'live', demand: updated }));
    toast.success({ title, detail: detail ?? `${updated.requisition_number} · ${updated.kitchen_location_name}` });
  }

  return (
    <div className="flex flex-col gap-5">
      {backLink}
      <PageIntro
        title={demand.requisition_number}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <DemandStatusBadge status={demand.status} />
            <span>
              {demand.kitchen_location_name}
              {demand.needed_by ? ` · needed by ${formatDateTime(demand.needed_by)}` : ''} · by {demand.created_by_name ?? demand.created_by},{' '}
              {formatDateTime(demand.created_at)}
            </span>
          </span>
        }
        actions={actions.length > 0 ? actions : null}
      />

      {demand.note ? (
        <p className="rounded-control border border-line bg-canvas-sunken px-3.5 py-2.5 text-[13px] text-ink-secondary">
          <span className="font-semibold text-ink">Note:</span> {demand.note}
        </p>
      ) : null}
      {demand.status === 'CANCELLED' && demand.status_reason ? (
        <div role="note" className="rounded-control border border-line bg-canvas-sunken px-3.5 py-2.5 text-[13px] text-ink-secondary">
          <span className="font-semibold text-ink">Cancelled — reason:</span> {demand.status_reason}
        </div>
      ) : null}

      <SummaryTiles ariaLabel="Demand summary" tiles={tiles} />

      <section aria-label="Demand lines" className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        <h3 className={`text-sm font-bold text-ink ${isWide ? 'border-b border-line px-4 py-3' : ''}`}>Lines</h3>
        <DataTable settings={settings} ariaLabel="Demand lines">
          {demand.lines.map(line => {
            const unit = unitLabel(line.base_uom);
            const stillOpen = isPositiveQuantity(line.open_quantity);
            return (
              <DataRow key={line.id} data-testid={`demand-line-${line.line_no}`}>
                {settings.isVisible('no') ? <DataCell numeric className="text-ink-muted">{line.line_no}</DataCell> : null}
                {settings.isVisible('item') ? (
                  <DataCell title={line.note ?? undefined}>
                    <span className="flex min-w-0 flex-col">
                      <ItemNameCode name={line.item_name} code={line.item_code} density={settings.density} />
                      {line.note ? <span className="truncate text-[11.5px] text-ink-muted">{line.note}</span> : null}
                    </span>
                  </DataCell>
                ) : null}
                {settings.isVisible('requested') ? (
                  <DataCell numeric>
                    <Qty value={line.requested_quantity} unit={unit} />
                  </DataCell>
                ) : null}
                {settings.isVisible('approval') ? (
                  <DataCell>
                    <ApprovalCell line={line} unit={unit} />
                  </DataCell>
                ) : null}
                {settings.isVisible('sent') ? (
                  <DataCell numeric className={isPositiveQuantity(line.sent_quantity) ? 'font-semibold' : 'text-ink-muted'}>
                    {isPositiveQuantity(line.sent_quantity) ? <Qty value={line.sent_quantity} unit={unit} /> : '—'}
                  </DataCell>
                ) : null}
                {settings.isVisible('closed') ? (
                  <DataCell title={line.close_reason ?? undefined}>
                    {line.close_reason ? (
                      <span className="flex min-w-0 flex-col py-1 leading-tight">
                        <Qty value={line.closed_quantity} unit={unit} />
                        <span className="truncate text-[11.5px] text-ink-muted">{line.close_reason}</span>
                      </span>
                    ) : (
                      <span className="text-ink-muted">—</span>
                    )}
                  </DataCell>
                ) : null}
                {settings.isVisible('open') ? (
                  <DataCell numeric>
                    {stillOpen ? (
                      <Badge tone={line.approval_state === 'WAITING' ? 'warning' : 'info'}>
                        {formatQuantity(line.open_quantity).text} {unit}
                      </Badge>
                    ) : (
                      <span className="text-ink-muted">—</span>
                    )}
                  </DataCell>
                ) : null}
              </DataRow>
            );
          })}
        </DataTable>
        <p className={`flex gap-1.5 text-xs text-ink-muted ${isWide ? 'border-t border-line px-4 py-3' : 'px-1'}`}>
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            Quantities are in each item&apos;s base unit. “Sent” counts transfers that were not cancelled; a cancelled transfer makes
            its quantity open again. A short receipt in the kitchen does not reopen the demand.
          </span>
        </p>
      </section>

      <section aria-label="Transfers from this demand" className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        <h3 className={`text-sm font-bold text-ink ${isWide ? 'border-b border-line px-4 py-3' : ''}`}>Transfers</h3>
        {demand.transfers.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-muted">Nothing has been sent from this demand yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {demand.transfers.map(transfer => (
              <li key={transfer.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]">
                <span className="font-semibold text-ink">{transfer.transfer_number}</span>
                <span className="text-ink-secondary">
                  {transfer.from_location_name} → {transfer.to_location_name}
                </span>
                <TransferStatusBadge status={transfer.status} />
                <span className="text-xs tabular-nums text-ink-muted">sent {formatDateTime(transfer.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {dialog === 'approve' ? (
        <ApproveLinesDialog
          key={dialogEpoch}
          notice={notice}
          demand={demand}
          onDone={updated => done(updated, 'Decisions saved')}
          onStale={() => setReloadToken(token => token + 1)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'send' ? (
        <SendFromDemandDialog
          key={dialogEpoch}
          notice={notice}
          demand={demand}
          onSent={({ requisition, transfer }) => done(requisition, 'Transfer sent', `${transfer.transfer_number} from ${requisition.requisition_number}`)}
          onStale={() => setReloadToken(token => token + 1)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'close' ? (
        <CloseRemainderDialog
          key={dialogEpoch}
          notice={notice}
          demand={demand}
          onDone={updated => done(updated, 'Remainder closed')}
          onStale={() => setReloadToken(token => token + 1)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'cancel' ? (
        <CancelDemandDialog key={dialogEpoch} notice={notice} demand={demand} onDone={updated => done(updated, 'Demand cancelled')} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  );
}
