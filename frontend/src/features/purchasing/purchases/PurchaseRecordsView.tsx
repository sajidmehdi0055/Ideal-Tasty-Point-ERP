import { useMemo, useRef, type ReactNode } from 'react';
import { Button, EmptyState, ErrorState, LoadingState, SearchField } from '../../../design-system/components';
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
import type { Item } from '../../items/types';
import { TextAction } from '../../stock/components/TextAction';
import { ItemNameCode } from '../../stock/ledger/cells';
import { PackQuantity, RateText } from '../cells';
import { formatBusinessDate } from '../format';
import { describePackVariant, type CatalogState } from '../lookups';
import type { PurchaseRecord, Supplier } from '../types';

export type RecordsState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; records: PurchaseRecord[] };

interface PurchaseRecordsViewProps {
  isWide: boolean;
  state: RecordsState;
  onRetry: () => void;
  suppliers: Supplier[];
  catalog: CatalogState;
  items: Map<string, Item>;
  search: string;
  onSearchChange: (search: string) => void;
  supplierId: string;
  onSupplierChange: (supplierId: string) => void;
  onCompare: (record: PurchaseRecord) => void;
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

interface Row {
  record: PurchaseRecord;
  item: Item | undefined;
  supplierName: string;
  packLabel: string | null;
  packUnit: string | undefined;
}

/**
 * Purchase records, newest purchase date first (server order). The list
 * endpoint takes no filters, so search and the supplier filter work on the
 * loaded list in the browser. Records are permanent: there is no edit or void.
 */
export function PurchaseRecordsView(props: PurchaseRecordsViewProps) {
  const { isWide, state, suppliers, catalog, items, search, supplierId } = props;
  const settings = useTableSettings(PURCHASES_SCREEN_ID, COLUMNS);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef, { onClear: () => props.onSearchChange('') });

  const supplierNames = useMemo(() => new Map(suppliers.map(supplier => [supplier.id, supplier.name])), [suppliers]);
  const catalogData = catalog.status === 'live' ? catalog.data : null;

  const rows = useMemo<Row[]>(() => {
    if (state.status !== 'live') return [];
    return state.records.map(record => {
      const item = items.get(record.item_id);
      const pack = catalogData?.packsById.get(record.pack_variant_id);
      const described = pack && catalogData ? describePackVariant(catalogData, pack, item?.base_uom) : null;
      return {
        record,
        item,
        supplierName: supplierNames.get(record.supplier_id) ?? 'Unknown supplier',
        packLabel: described?.label ?? null,
        packUnit: pack ? catalogData?.uomsById.get(pack.pack_uom_id)?.name : undefined,
      };
    });
  }, [state, items, catalogData, supplierNames]);

  // Suppliers that appear in the history, for the filter.
  const usedSuppliers = useMemo(() => {
    const ids = new Set(rows.map(row => row.record.supplier_id));
    return [...ids]
      .map(id => ({ id, name: supplierNames.get(id) ?? 'Unknown supplier' }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, supplierNames]);

  const query = search.trim().toLowerCase();
  const shown = rows.filter(row => {
    if (supplierId && row.record.supplier_id !== supplierId) return false;
    if (!query) return true;
    return (
      (row.item?.item_name.toLowerCase().includes(query) ?? false) ||
      (row.item?.item_code.toLowerCase().includes(query) ?? false) ||
      row.supplierName.toLowerCase().includes(query) ||
      (row.packLabel?.toLowerCase().includes(query) ?? false)
    );
  });

  const nothingYet = state.status === 'live' && state.records.length === 0;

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
          {usedSuppliers.map(supplier => (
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
        {shown.length} {shown.length === 1 ? 'purchase' : 'purchases'}
        {shown.length !== state.records.length ? ` of ${state.records.length}` : ''}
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
        {shown.map(row => (
          <DataRow key={row.record.id}>
            {settings.isVisible('date') ? <DataCell className="tabular-nums">{formatBusinessDate(row.record.purchase_date)}</DataCell> : null}
            {settings.isVisible('item') ? (
              <DataCell>
                {row.item ? (
                  <ItemNameCode name={row.item.item_name} code={row.item.item_code} density={settings.density} />
                ) : (
                  <span className="text-ink-muted">Unknown item</span>
                )}
              </DataCell>
            ) : null}
            {settings.isVisible('pack') ? (
              <DataCell title={row.packLabel ?? undefined}>
                {row.packLabel ?? <span className="text-ink-muted">—</span>}
              </DataCell>
            ) : null}
            {settings.isVisible('supplier') ? <DataCell title={row.supplierName}>{row.supplierName}</DataCell> : null}
            {settings.isVisible('quantity') ? (
              <DataCell numeric>
                <PackQuantity value={row.record.quantity} unit={row.packUnit} />
              </DataCell>
            ) : null}
            {settings.isVisible('rate') ? (
              <DataCell numeric>
                <RateText value={row.record.rate} unit={row.packUnit} />
              </DataCell>
            ) : null}
            {settings.isVisible('recorded') ? (
              <DataCell className="text-ink-secondary tabular-nums">{formatDateTime(row.record.created_at)}</DataCell>
            ) : null}
            {settings.isVisible('actions') ? (
              <DataCell align="right" wrap>
                <TextAction
                  tone="info"
                  aria-label={`Compare rates for ${row.item?.item_name ?? 'this item'}${row.packLabel ? ` (${row.packLabel})` : ''}`}
                  onClick={() => props.onCompare(row.record)}
                  disabled={!row.item}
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
        <span>
          Purchase records are permanent — they cannot be edited or voided. Quantity is in packs; rate is per pack.
          {catalog.status === 'not-allowed' ? ' Brand and pack names need the “List pack variants” permission.' : ''}
        </span>
      </p>
    ) : null;

  return (
    <div className={isWide ? '' : 'flex flex-col gap-3'}>
      {toolbar}
      {body}
      {footer}
    </div>
  );
}
