import { useRef, type ReactNode } from 'react';
import { Button, EmptyState, ErrorState, LoadingState, LoadMore, SearchField } from '../../../design-system/components';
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
import { ChevronDownIcon, InfoIcon, ReceiptTextIcon, TruckIcon } from '../../../design-system/icons';
import { formatDateTime } from '../../../lib/format';
import type { PagedState } from '../../../lib/paging';
import { TextAction } from '../../stock/components/TextAction';
import { ItemNameCode } from '../../stock/ledger/cells';
import { PackQuantity, RateText } from '../cells';
import { formatBusinessDate, packSizeLabel } from '../format';
import type { PurchaseRecordView, Supplier } from '../types';

export type RecordsState = PagedState<PurchaseRecordView>;

interface PurchaseRecordsViewProps {
  isWide: boolean;
  state: RecordsState;
  onRetry: () => void;
  onLoadMore: () => void;
  /** A search or supplier filter is applied (an empty answer is "no match", not "nothing yet"). */
  filtered: boolean;
  suppliers: Supplier[];
  search: string;
  onSearchChange: (search: string) => void;
  supplierId: string;
  onSupplierChange: (supplierId: string) => void;
  onCompare: (record: PurchaseRecordView) => void;
  /** Omitted without purchase.record: the empty state then offers no button. */
  onRecord?: (() => void) | undefined;
}

const COLUMNS: ColumnDef[] = [
  { id: 'date', label: 'Date', required: true, minWidth: 104, defaultWidth: 124 },
  { id: 'item', label: 'Item', required: true, minWidth: 160 },
  { id: 'pack', label: 'Brand · pack', minWidth: 120, defaultWidth: 200 },
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 120, defaultWidth: 190 },
  { id: 'quantity', label: 'Quantity', required: true, minWidth: 92, defaultWidth: 116, align: 'right' },
  { id: 'rate', label: 'Rate', required: true, minWidth: 112, defaultWidth: 140, align: 'right' },
  { id: 'recorded', label: 'Recorded', minWidth: 140, defaultWidth: 160, defaultHidden: true },
  { id: 'actions', label: 'Actions', required: true, minWidth: 116, defaultWidth: 128, align: 'right', resizable: false, hideLabel: true },
];

export const PURCHASES_SCREEN_ID = 'purchases-records';

function packLabelOf(record: PurchaseRecordView): string {
  return `${record.brand_name} · ${packSizeLabel(record.pack_uom_name, record.conversion_factor, record.base_uom)}`;
}

/**
 * Purchase records, newest purchase date first (server order). ADR-0021: the
 * server sends one page at a time with every name on the row; search and the
 * supplier filter run on the server ("Load more" appends the next page).
 * Records are permanent: there is no edit or void.
 */
export function PurchaseRecordsView(props: PurchaseRecordsViewProps) {
  const { isWide, state, suppliers, search, supplierId, filtered } = props;
  const settings = useTableSettings(PURCHASES_SCREEN_ID, COLUMNS);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef, { onClear: () => props.onSearchChange('') });

  const shown = state.status === 'live' ? state.rows : [];
  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  const nothingYet = state.status === 'live' && shown.length === 0 && !filtered;
  const supplierOptions = [...suppliers].sort((a, b) => a.name.localeCompare(b.name));

  const filters = !nothingYet ? (
    <>
      <SearchField
        ref={searchRef}
        label="Search item, supplier or brand"
        placeholder="Search item, supplier or brand"
        value={search}
        onChange={event => props.onSearchChange(event.target.value)}
        onClear={() => props.onSearchChange('')}
        {...(isWide ? { shortcutHint: '/' } : {})}
        className={isWide ? 'w-[300px] [&_input]:h-9' : 'min-w-0 flex-1'}
      />
      <div className={`relative flex items-center ${isWide ? 'h-9 w-[220px]' : 'h-11 w-full'}`}>
        <TruckIcon className="pointer-events-none absolute left-2.5 h-4 w-4 text-ink-secondary" />
        <select
          aria-label="Supplier"
          value={supplierId}
          onChange={event => props.onSupplierChange(event.target.value)}
          className="h-full w-full appearance-none truncate rounded-control border border-line-strong bg-canvas py-0 pl-8 pr-8 text-[13px] font-medium text-ink outline-none transition-colors focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
        >
          <option value="">All suppliers</option>
          {supplierOptions.map(supplier => (
            <option key={supplier.id} value={supplier.id}>
              {supplier.name}
            </option>
          ))}
        </select>
        <ChevronDownIcon className="pointer-events-none absolute right-2.5 h-4 w-4 text-ink-secondary" />
      </div>
    </>
  ) : null;

  const resultCount =
    state.status === 'live' && !nothingYet ? (
      <ResultCount>
        {shown.length}
        {more ? '+' : ''} {shown.length === 1 && !more ? 'purchase' : 'purchases'}
      </ResultCount>
    ) : null;

  const toolbar = isWide ? (
    <DataTableToolbar
      className="py-3.5!"
      start={filters}
      end={
        <>
          {resultCount}
          <ColumnsMenu settings={settings} />
          <DensityToggle settings={settings} />
        </>
      }
    />
  ) : (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">{filters}</div>
  );

  let body: ReactNode;
  if (state.status === 'error') {
    body = <ErrorState message={state.message} onRetry={props.onRetry} />;
  } else if (state.status === 'loading') {
    body = <LoadingState label="Loading purchases…" />;
  } else if (nothingYet) {
    body = (
      <EmptyState
        icon={<ReceiptTextIcon />}
        title="No purchases recorded yet"
        message="Purchase records keep the rate history of every item, brand and pack. Goods received through Receiving appear here automatically."
        action={props.onRecord ? <Button onClick={props.onRecord}>Record purchase</Button> : undefined}
      />
    );
  } else if (shown.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">No purchases match your search or filter.</p>;
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Purchase records" maxHeight="calc(100vh - 360px)">
        {shown.map(record => (
          <DataRow key={record.id}>
            {settings.isVisible('date') ? <DataCell className="tabular-nums">{formatBusinessDate(record.purchase_date)}</DataCell> : null}
            {settings.isVisible('item') ? (
              <DataCell>
                <ItemNameCode name={record.item_name} code={record.item_code} density={settings.density} />
              </DataCell>
            ) : null}
            {settings.isVisible('pack') ? <DataCell title={packLabelOf(record)}>{packLabelOf(record)}</DataCell> : null}
            {settings.isVisible('supplier') ? <DataCell title={record.supplier_name}>{record.supplier_name}</DataCell> : null}
            {settings.isVisible('quantity') ? (
              <DataCell numeric>
                <PackQuantity value={record.quantity} unit={record.pack_uom_name} />
              </DataCell>
            ) : null}
            {settings.isVisible('rate') ? (
              <DataCell numeric>
                <RateText value={record.rate} unit={record.pack_uom_name} />
              </DataCell>
            ) : null}
            {settings.isVisible('recorded') ? (
              <DataCell className="text-ink-secondary tabular-nums">{formatDateTime(record.created_at)}</DataCell>
            ) : null}
            {settings.isVisible('actions') ? (
              <DataCell align="right" wrap>
                <TextAction
                  tone="info"
                  aria-label={`Compare rates for ${record.item_name} (${packLabelOf(record)})`}
                  onClick={() => props.onCompare(record)}
                >
                  Compare rates
                </TextAction>
              </DataCell>
            ) : null}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  const footer =
    state.status === 'live' && !nothingYet ? (
      <p className={`flex gap-1.5 text-xs text-ink-muted ${isWide ? 'border-t border-line px-4 py-3' : 'px-1'}`}>
        <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
        <span>Purchase records are permanent — they cannot be edited or voided. Quantity is in packs; rate is per pack.</span>
      </p>
    ) : null;

  return (
    <div className={isWide ? '' : 'flex flex-col gap-3'}>
      {toolbar}
      {body}
      {more && shown.length > 0 ? <LoadMore noun="purchases" state={more} onLoadMore={props.onLoadMore} /> : null}
      {footer}
    </div>
  );
}
