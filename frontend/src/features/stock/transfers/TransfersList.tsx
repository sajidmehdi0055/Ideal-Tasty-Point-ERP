import type { ReactNode } from 'react';
import { Button } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, type ColumnDef, type TableSettings } from '../../../design-system/data-table';
import { ArrowRightIcon } from '../../../design-system/icons';
import { formatDateTime, formatTime } from '../../../lib/format';
import { ActionMenu, type ActionMenuItem } from '../components/ActionMenu';
import { TransferStatusBadge } from './TransferStatusBadge';
import type { StockTransferSummary } from './types';

/**
 * Columns of the Stock Transfers table (screenId `stock-transfers`). Transfer + Actions can never be hidden.
 * Minimums fit "TRF-000006" and the widest status badge at 1024 px; the date columns shrink and wrap instead.
 */
export const TRANSFER_COLUMNS: readonly ColumnDef[] = [
  { id: 'number', label: 'Number', required: true, minWidth: 128, defaultWidth: 130 },
  { id: 'from', label: 'Kahan se', minWidth: 100, defaultWidth: 170 },
  { id: 'to', label: 'Kahan', minWidth: 100, defaultWidth: 170 },
  { id: 'lines', label: 'Items', minWidth: 64, defaultWidth: 76, align: 'right' },
  // ADR-0019 D-03: the kitchen demand a transfer was sent from ("—" for a direct transfer).
  { id: 'demand', label: 'Demand', minWidth: 100, defaultWidth: 120 },
  // Mahir 4.5 (issuance contract 4.1a, design Main).
  { id: 'by', label: 'Kis ne bheja', minWidth: 100, defaultWidth: 140 },
  { id: 'status', label: 'Halat', minWidth: 140, defaultWidth: 160 },
  { id: 'sent', label: 'Bheja', minWidth: 108, defaultWidth: 150 },
  { id: 'updated', label: 'Mila / radd', minWidth: 108, defaultWidth: 150 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 150, defaultWidth: 170, align: 'right', resizable: false, hideLabel: true },
];

/** Without transfer.receive and transfer.cancel there are no row actions, so no Actions column (the number opens the detail). */
export const TRANSFER_COLUMNS_READ_ONLY: readonly ColumnDef[] = TRANSFER_COLUMNS.filter(column => column.id !== 'actions');

/** "50 min se" / "3 ghante se" / "2 din se": how long a transfer has been in transit (design Main). */
export function inTransitFor(createdAt: string, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(createdAt)) / 60_000));
  if (minutes < 60) return `${minutes} min se`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} ghante se`;
  return `${Math.floor(minutes / (24 * 60))} din se`;
}

/** The line under the status: in transit since, received at, or the cancel reason (contract 4.1a fields). */
function statusNote(transfer: StockTransferSummary): string | null {
  if (transfer.status === 'SENT') return inTransitFor(transfer.created_at);
  if (transfer.status === 'RECEIVED') return transfer.settled_at ? formatTime(transfer.settled_at) : null;
  return transfer.status_reason ?? null;
}

function StatusCell({ transfer }: { transfer: StockTransferSummary }) {
  const note = statusNote(transfer);
  return (
    <span className="flex flex-col items-start gap-0.5">
      <TransferStatusBadge status={transfer.status} />
      {note ? (
        <span className="max-w-full truncate text-[11.5px] text-ink-muted" title={note}>
          {note}
        </span>
      ) : null}
    </span>
  );
}

export interface TransferRowActions {
  canReceive: boolean;
  canCancel: boolean;
  busyId: string | undefined;
  onView: (transfer: StockTransferSummary) => void;
  onReceive: (transfer: StockTransferSummary) => void;
  onCancel: (transfer: StockTransferSummary) => void;
}

interface TransfersListProps extends TransferRowActions {
  rows: StockTransferSummary[];
  label: (locationId: string, fallback: string) => string;
}

export function TransfersTable({ settings, rows, label, ...actions }: TransfersListProps & { settings: TableSettings }) {
  return (
    <DataTable settings={settings} ariaLabel="Stock transfers" maxHeight="max(320px, calc(100dvh - 400px))">
      {rows.map(transfer => {
        const from = label(transfer.from_location_id, transfer.from_location_name);
        const to = label(transfer.to_location_id, transfer.to_location_name);
        const inTransit = transfer.status === 'SENT';
        const busy = actions.busyId === transfer.id;
        const cells: Record<string, ReactNode> = {
          number: (
            <DataCell key="number">
              <button
                type="button"
                onClick={() => actions.onView(transfer)}
                aria-label={`View ${transfer.transfer_number}`}
                title="Open transfer"
                className="rounded-control text-sm font-semibold text-ink underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
              >
                {transfer.transfer_number}
              </button>
            </DataCell>
          ),
          from: (
            <DataCell key="from" title={from} wrap className="py-1.5 font-medium leading-tight">
              {from}
            </DataCell>
          ),
          to: (
            <DataCell key="to" title={to} wrap className="py-1.5 font-medium leading-tight">
              {to}
            </DataCell>
          ),
          lines: (
            <DataCell key="lines" numeric className="font-semibold">
              {transfer.line_count}
            </DataCell>
          ),
          demand: (
            <DataCell key="demand" className={transfer.requisition_number ? 'font-medium' : 'text-ink-muted'}>
              {transfer.requisition_number ?? '—'}
            </DataCell>
          ),
          by: (
            <DataCell key="by" className={transfer.created_by_name ? 'font-medium' : 'text-ink-muted'}>
              {transfer.created_by_name ?? '—'}
            </DataCell>
          ),
          status: (
            <DataCell key="status" wrap className="py-1.5">
              <StatusCell transfer={transfer} />
            </DataCell>
          ),
          sent: (
            <DataCell key="sent" wrap className="py-1.5 leading-tight text-ink-secondary">
              {formatDateTime(transfer.created_at)}
            </DataCell>
          ),
          updated: (
            <DataCell key="updated" wrap className="py-1.5 leading-tight text-ink-secondary">
              {inTransit ? '—' : formatDateTime(transfer.updated_at)}
            </DataCell>
          ),
          actions: (
            <DataCell key="actions" align="right">
              <span className="flex items-center justify-end gap-1.5">
                {inTransit && actions.canCancel ? (
                  <Button
                    variant="danger-text"
                    size="xs"
                    disabled={busy}
                    onClick={() => actions.onCancel(transfer)}
                    aria-label={`Cancel ${transfer.transfer_number}`}
                  >
                    Cancel
                  </Button>
                ) : null}
                {inTransit && actions.canReceive ? (
                  <Button
                    size="xs"
                    loading={busy}
                    onClick={() => actions.onReceive(transfer)}
                    aria-label={`Receive ${transfer.transfer_number}`}
                  >
                    Receive
                  </Button>
                ) : null}
              </span>
            </DataCell>
          ),
        };
        return (
          <DataRow key={transfer.id} data-testid={`transfer-row-${transfer.id}`}>
            {settings.visibleColumns.map(column => cells[column.id])}
          </DataRow>
        );
      })}
    </DataTable>
  );
}

/** Narrow screens (< 768 px): cards with the actions in a ⋮ menu. */
export function TransferCards({ rows, label, ...actions }: TransfersListProps) {
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map(transfer => {
        const inTransit = transfer.status === 'SENT';
        const menu: ActionMenuItem[] = [{ label: 'View', onSelect: () => actions.onView(transfer) }];
        if (inTransit && actions.canReceive && actions.busyId !== transfer.id) {
          menu.push({ label: 'Receive', tone: 'info', onSelect: () => actions.onReceive(transfer) });
        }
        if (inTransit && actions.canCancel && actions.busyId !== transfer.id) {
          menu.push({ label: 'Cancel', tone: 'danger', onSelect: () => actions.onCancel(transfer) });
        }
        return (
          <li key={transfer.id} className="flex items-center gap-3 rounded-card border border-line bg-canvas py-3 pl-4 pr-2 shadow-card">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-[15px] font-semibold text-ink">{transfer.transfer_number}</span>
                <TransferStatusBadge status={transfer.status} />
              </div>
              <div className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-secondary">
                <span className="truncate">{label(transfer.from_location_id, transfer.from_location_name)}</span>
                <ArrowRightIcon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{label(transfer.to_location_id, transfer.to_location_name)}</span>
              </div>
              <span className="text-xs text-ink-muted">
                {transfer.line_count} {transfer.line_count === 1 ? 'line' : 'lines'} · sent {formatDateTime(transfer.created_at)}
                {transfer.requisition_number ? ` · ${transfer.requisition_number}` : ''}
              </span>
            </div>
            <ActionMenu label={`Actions for ${transfer.transfer_number}`} items={menu} />
          </li>
        );
      })}
    </ul>
  );
}
