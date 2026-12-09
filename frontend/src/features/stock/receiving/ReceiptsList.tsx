import type { ReactNode } from 'react';
import { Badge, Button } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, type ColumnDef, type TableSettings } from '../../../design-system/data-table';
import { formatDateTime } from '../../../lib/format';
import { formatPlainDate } from './helpers';
import type { GoodsReceiptSummary } from './types';

/** Columns of the Goods Receiving table (screenId `goods-receipts`). Supplier + View can never be hidden. */
export const RECEIPT_COLUMNS: readonly ColumnDef[] = [
  { id: 'date', label: 'Receipt date', minWidth: 112, defaultWidth: 130 },
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 160 },
  { id: 'location', label: 'Received at', minWidth: 112, defaultWidth: 190 },
  { id: 'bill', label: 'Bill no.', minWidth: 84, defaultWidth: 130 },
  { id: 'po', label: 'Purchase order', minWidth: 112, defaultWidth: 150 },
  { id: 'lines', label: 'Lines', minWidth: 64, defaultWidth: 80, align: 'right' },
  { id: 'recorded', label: 'Recorded', minWidth: 108, defaultWidth: 170 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 84, defaultWidth: 96, align: 'right', resizable: false, hideLabel: true },
];

interface ReceiptsListProps {
  rows: GoodsReceiptSummary[];
  locationLabel: (receipt: GoodsReceiptSummary) => string;
  onView: (receipt: GoodsReceiptSummary) => void;
}

function PoCell({ receipt }: { receipt: GoodsReceiptSummary }) {
  return receipt.purchase_order_id ? (
    <span className="font-medium text-ink">{receipt.po_number ?? 'Linked order'}</span>
  ) : (
    <Badge>Direct</Badge>
  );
}

export function ReceiptsTable({ settings, rows, locationLabel, onView }: ReceiptsListProps & { settings: TableSettings }) {
  return (
    <DataTable settings={settings} ariaLabel="Goods receipts" maxHeight="max(320px, calc(100dvh - 400px))">
      {rows.map(receipt => {
        const label = locationLabel(receipt);
        const cells: Record<string, ReactNode> = {
          date: (
            <DataCell key="date" className="font-medium">
              {formatPlainDate(receipt.receipt_date)}
            </DataCell>
          ),
          supplier: (
            <DataCell key="supplier" title={receipt.supplier_name}>
              <span className="text-sm font-semibold text-ink">{receipt.supplier_name}</span>
            </DataCell>
          ),
          location: (
            <DataCell key="location" title={label} className="text-ink-secondary">
              {label}
            </DataCell>
          ),
          bill: (
            <DataCell key="bill" title={receipt.supplier_bill_no ?? undefined} className="text-ink-secondary">
              {receipt.supplier_bill_no ?? '—'}
            </DataCell>
          ),
          po: (
            <DataCell key="po">
              <PoCell receipt={receipt} />
            </DataCell>
          ),
          lines: (
            <DataCell key="lines" numeric className="font-semibold">
              {receipt.line_count}
            </DataCell>
          ),
          recorded: (
            <DataCell key="recorded" wrap className="py-1.5 leading-tight text-ink-muted">
              {formatDateTime(receipt.created_at)}
            </DataCell>
          ),
          actions: (
            <DataCell key="actions" align="right">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => onView(receipt)}
                aria-label={`View receipt from ${receipt.supplier_name}, ${formatPlainDate(receipt.receipt_date)}`}
              >
                View
              </Button>
            </DataCell>
          ),
        };
        return (
          <DataRow key={receipt.id} data-testid={`receipt-row-${receipt.id}`}>
            {settings.visibleColumns.map(column => cells[column.id])}
          </DataRow>
        );
      })}
    </DataTable>
  );
}

/** Narrow screens (< 768 px): one card per receipt; tapping it opens the detail. */
export function ReceiptCards({ rows, locationLabel, onView }: ReceiptsListProps) {
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map(receipt => (
        <li key={receipt.id}>
          <button
            type="button"
            onClick={() => onView(receipt)}
            aria-label={`View receipt from ${receipt.supplier_name}, ${formatPlainDate(receipt.receipt_date)}`}
            className="flex w-full flex-col gap-1.5 rounded-card border border-line bg-canvas px-4 py-3 text-left shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          >
            <span className="flex w-full items-center justify-between gap-2">
              <span className="truncate text-[15px] font-semibold text-ink">{receipt.supplier_name}</span>
              <span className="shrink-0 text-[13px] font-medium text-ink-secondary">{formatPlainDate(receipt.receipt_date)}</span>
            </span>
            <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink-secondary">
              <span className="truncate">{locationLabel(receipt)}</span>
              <span aria-hidden="true">·</span>
              <span>
                {receipt.line_count} {receipt.line_count === 1 ? 'line' : 'lines'}
              </span>
              <PoCell receipt={receipt} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
