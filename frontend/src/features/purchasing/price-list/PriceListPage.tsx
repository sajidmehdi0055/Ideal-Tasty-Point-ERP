import { useState, type ReactNode } from 'react';
import { Badge, Button, ErrorState, LoadingState, NoAccessState, PageIntro, Select } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { DownloadIcon, HistoryIcon, PlusIcon, PowerIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { plural } from '../../../lib/format';
import { usePagedList } from '../../../lib/paging';
import type { Item } from '../../items/types';
import { ItemPicker } from '../../stock/ledger/ItemPicker';
import { formatPlainDate } from '../../stock/receiving/helpers';
import { useSuppliers } from '../lookups';
import { useCsvDownload, useRefetchOnFocus } from '../supplier-ledger/hooks';
import { amountText } from '../supplier-ledger/messages';
import { TwoLine } from '../supplier-ledger/parts';
import { downloadPricesCsv, listPrices } from './api';
import { describePriceError, farqChip, packText, periodNote, rateText, VIEW_OPTIONS } from './messages';
import { PriceFormDialog, PriceHistoryDialog, StopPriceDialog } from './PriceDialogs';
import type { PriceFilters, PriceList, PriceRow, PriceView } from './types';

export const PRICE_LIST_PATH = '/price-list';

// Item, supplier, pack and the period note wrap instead of truncating, so the table fits 1024 px without scrolling.
const VIEW_COLUMNS: readonly ColumnDef[] = [
  { id: 'item', label: 'Item', required: true, minWidth: 104, defaultWidth: 200 },
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 100, defaultWidth: 190 },
  { id: 'pack', label: 'Pack', minWidth: 92, defaultWidth: 130 },
  { id: 'rate', label: 'Tay rate (Rs)', required: true, minWidth: 84, defaultWidth: 120, align: 'right' },
  { id: 'from', label: 'Kab se', minWidth: 96, defaultWidth: 150 },
  { id: 'bill', label: 'Aakhri bill (Rs)', minWidth: 84, defaultWidth: 130, align: 'right' },
  { id: 'farq', label: 'Farq', required: true, minWidth: 124, defaultWidth: 130 },
];
const MANAGE_COLUMNS: readonly ColumnDef[] = [
  ...VIEW_COLUMNS,
  { id: 'actions', label: 'Actions', required: true, hideLabel: true, minWidth: 214, defaultWidth: 214, resizable: false },
];

type Open = { kind: 'new' } | { kind: 'change' | 'stop' | 'history'; row: PriceRow } | null;

/**
 * Price list `/price-list` (Mahir 4.4 Part B contract 5; picture PriceList). `supplier.price.view` sees the agreed
 * rates (Accountant read-only); `supplier.price.manage` (Owner, Manager) writes them. Every figure is the server's.
 */
export function PriceListPage() {
  const can = useCan();
  if (!can('supplier.price.view')) {
    return <NoAccessState title="You don't have access to the Price list" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <Prices manage={can('supplier.price.manage')} />;
}

function Prices({ manage }: { manage: boolean }) {
  const [item, setItem] = useState<Item | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [view, setView] = useState<PriceView>('TODAY');
  const [open, setOpen] = useState<Open>(null);
  const suppliers = useSuppliers();
  const settings = useTableSettings(manage ? 'price-list-manage' : 'price-list', manage ? MANAGE_COLUMNS : VIEW_COLUMNS);
  const filters: PriceFilters = { view, ...(item ? { item_id: item.id } : {}), ...(supplierId ? { supplier_id: supplierId } : {}) };
  const { state, retry } = usePagedList<PriceList>(JSON.stringify(filters), async () => ({ rows: [await listPrices(filters)], nextCursor: null }), describePriceError);
  useRefetchOnFocus(retry);
  const csv = useCsvDownload(() => downloadPricesCsv(filters));

  const rows = state.status === 'live' ? (state.rows[0]?.rows ?? []) : [];
  const filtered = Boolean(item || supplierId || view !== 'TODAY');
  const supplierOptions = [
    { value: '', label: 'Sab suppliers' },
    ...(suppliers.state.status === 'live' ? suppliers.state.data.map(entry => ({ value: entry.id, label: entry.active ? entry.name : `${entry.name} (band)` })) : []),
  ];

  function cell(row: PriceRow, id: string): ReactNode {
    switch (id) {
      case 'item':
        return (
          <DataCell key={id} wrap className="font-bold">
            <TwoLine wrap main={row.item.name} sub={row.item.code} />
          </DataCell>
        );
      case 'supplier':
        return (
          <DataCell key={id} wrap>
            <TwoLine wrap main={row.supplier.name} sub={row.supplier.active ? null : 'Band supplier'} />
          </DataCell>
        );
      case 'pack': {
        const pack = packText(row.pack);
        return (
          <DataCell key={id} wrap>
            <TwoLine wrap main={pack.main} sub={pack.brand} />
          </DataCell>
        );
      }
      case 'rate':
        return (
          <DataCell key={id} numeric className="font-semibold">
            {rateText(row.rate)}
          </DataCell>
        );
      case 'from':
        return (
          <DataCell key={id} wrap>
            <TwoLine wrap main={formatPlainDate(row.start_date)} sub={periodNote(row)} />
          </DataCell>
        );
      case 'bill':
        return (
          <DataCell key={id} numeric title={row.last_bill ? formatPlainDate(row.last_bill.date) : undefined}>
            {row.last_bill ? amountText(row.last_bill.rate) : '–'}
          </DataCell>
        );
      case 'farq': {
        const chip = farqChip(row);
        return <DataCell key={id}>{chip ? <Badge tone={chip.tone}>{chip.label}</Badge> : '–'}</DataCell>;
      }
      default: {
        const live = row.kind === 'RATE' && (row.state === 'IN_FORCE' || row.state === 'UPCOMING');
        const label = `${row.item.name}, ${row.supplier.name}`;
        return (
          <DataCell key={id}>
            <span className="flex flex-nowrap gap-1.5 py-1.5">
              {live && row.supplier.active ? (
                <Button size="xs" variant="secondary" aria-label={`Rate badlein: ${label}`} onClick={() => setOpen({ kind: 'change', row })}>
                  Rate badlein
                </Button>
              ) : null}
              {live ? (
                <Button size="xs" variant="ghost" aria-label={`Band karein: ${label}`} title="Band karein" onClick={() => setOpen({ kind: 'stop', row })}>
                  <PowerIcon className="h-4 w-4" />
                </Button>
              ) : null}
              <Button size="xs" variant="ghost" aria-label={`History: ${label}`} title="History" onClick={() => setOpen({ kind: 'history', row })}>
                <HistoryIcon className="h-4 w-4" />
              </Button>
            </span>
          </DataCell>
        );
      }
    }
  }

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Price list aa rahi hai…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="Price list nahi khul saki" message={state.message} onRetry={retry} />;
  else if (rows.length === 0) {
    body = (
      <p className="px-4 py-10 text-center text-[13px] text-ink-muted">
        {filtered ? 'In filters par koi rate nahi.' : manage ? 'Abhi koi tay rate nahi. "Naya rate" se likhein.' : 'Abhi koi tay rate nahi.'}
      </p>
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Price list">
        {rows.map(row => (
          <DataRow key={row.id} data-testid={`price-${row.id}`}>
            {settings.visibleColumns.map(column => cell(row, column.id))}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  const saved = () => {
    setOpen(null);
    retry();
  };

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Price list"
        description="Har supplier se tay shuda rate. PO aur receiving mein yeh rate khud aa jata hai."
        actions={
          <>
            <Button variant="secondary" onClick={() => void csv.run()} loading={csv.downloading}>
              <DownloadIcon className="h-4 w-4" /> CSV (Excel)
            </Button>
            {manage ? (
              <Button onClick={() => setOpen({ kind: 'new' })}>
                <PlusIcon className="h-4 w-4" /> Naya rate
              </Button>
            ) : null}
          </>
        }
      />
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1.3fr]">
        <ItemPicker value={item} onChange={setItem} includeInactive placeholder="Naam ya code" />
        <Select label="Supplier" options={supplierOptions} value={supplierId} onChange={event => setSupplierId(event.target.value)} />
        <Select label="Dikhayein" options={VIEW_OPTIONS} value={view} onChange={event => setView(event.target.value as PriceView)} />
      </form>
      <section aria-label="Price list" className="overflow-hidden rounded-card border border-line bg-canvas shadow-card">
        {body}
      </section>
      {rows.length > 0 ? (
        <p aria-live="polite" className="text-[13.5px] text-ink-secondary">
          {plural(rows.length, 'rate', 'rates')} dikh {rows.length === 1 ? 'raha hai' : 'rahe hain'}.
        </p>
      ) : null}
      <section aria-label="Qaida" className="flex flex-col gap-2 rounded-card border border-line bg-canvas px-5 py-4 text-[13.5px] text-ink-secondary shadow-card">
        <h2 className="text-[15px] font-extrabold text-ink">Qaida</h2>
        <p>Rate sirf Owner aur Manager likhte aur badalte hain.</p>
        <p>Naya rate nayi tareekh se lagta hai. Purana rate khatam nahi hota.</p>
        <p>Tay rate na ho to aakhri khareed ka rate aata hai, jaise ab.</p>
      </section>

      {open?.kind === 'new' ? <PriceFormDialog onSaved={saved} onClose={() => setOpen(null)} /> : null}
      {open?.kind === 'change' ? <PriceFormDialog row={open.row} onSaved={saved} onClose={() => setOpen(null)} /> : null}
      {open?.kind === 'stop' ? <StopPriceDialog row={open.row} onSaved={saved} onClose={() => setOpen(null)} /> : null}
      {open?.kind === 'history' ? <PriceHistoryDialog row={open.row} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
