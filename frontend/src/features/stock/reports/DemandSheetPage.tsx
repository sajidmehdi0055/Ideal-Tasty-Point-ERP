import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Badge, Button, EmptyState, ErrorState, Input, LoadingState, NoAccessState, PageIntro, Select, useToast,
} from '../../../design-system/components';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, formatQuantity, unitLabel } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listItemCategories } from '../../catalog-settings/categories/api';
import { byName } from '../../catalog-settings/shared';
import { NewPurchaseDemandDialog, type DemandPrefillLine } from '../purchase-demands/NewPurchaseDemandDialog';
import { MAX_PURCHASE_DEMAND_LINES } from '../purchase-demands/types';
import { listSuppliers } from '../receiving/api';
import { demandPrefill, groupBySupplier } from '../reorder/demand-prefill';
import { downloadDemandSheetCsv, getDemandSheet } from './api';
import { DEMAND_SHEET_PATH } from './paths';
import { PrintTable, ReportActions, ReportTabs, useCanOpenReport, type PrintColumn } from './shared';
import type { DemandSheetFilters, DemandSheetRow } from './types';
import { useReport } from './use-report';

/**
 * Purchase demand sheet `/stock/reports/demand-sheet` (Mahir 6.9, docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 6):
 * what to buy for the stores today, by last supplier; ticked rows go on the A4 paper (two signature lines) or into a new purchase
 * demand. `stock.view` and `po.view`. No rate and no Rs anywhere (PKQ-217).
 */
export function DemandSheetPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(DEMAND_SHEET_PATH)) {
    return <NoAccessState title="You don't have access to the Purchase demand sheet" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DemandSheetScreen />;
}

const SEARCH_DEBOUNCE_MS = 300;
const NO_SUPPLIER = 'NONE';
type Miqdar = 'BOTH' | 'UNIT' | 'PACK';
const MIQDAR: { value: Miqdar; label: string }[] = [
  { value: 'BOTH', label: 'Unit aur pack dono' },
  { value: 'UNIT', label: 'Sirf unit' },
  { value: 'PACK', label: 'Sirf pack' },
];

const inUnit = (value: string, row: DemandSheetRow) => `${formatQuantity(value).text} ${unitLabel(row.base_uom)}`;
const bare = (value: string | null) => (value === null ? '–' : formatQuantity(value).text);
const hasOrder = (row: DemandSheetRow) => Number(row.on_order) > 0;
/** "Mangwana hai"; empty = no figure, written by hand (D-9). */
const toBuy = (row: DemandSheetRow) => (row.buy_quantity === null ? '' : inUnit(row.buy_quantity, row));
/** "5 × bag 50 kg"; without an active pack the unit itself: "60 × kg" (the design), in every choice of Miqdar. */
function packsText(row: DemandSheetRow): string {
  if (row.packs !== null && row.pack) {
    return `${formatQuantity(row.packs).text} × ${unitLabel(row.pack.uom_name)} ${inUnit(row.pack.conversion_factor, row)}`;
  }
  return row.buy_quantity === null ? '' : `${formatQuantity(row.buy_quantity).text} × ${unitLabel(row.base_uom)}`;
}

/** The row in the shape the Reorder list's grouping and demand prefill take (demand-prefill.ts, one definition for both). */
const asReorder = (row: DemandSheetRow) => ({
  ...row,
  last_purchase: row.supplier && row.pack ? {
    supplier_id: row.supplier.id, supplier_name: row.supplier.name, supplier_active: row.supplier.active,
    pack_variant_id: row.pack.id, conversion_factor: row.pack.conversion_factor, pack_active: row.pack.active,
  } : null,
});
type SheetRow = ReturnType<typeof asReorder>;

function DemandSheetScreen() {
  const canDemand = useCan()('purchase.demand.create');
  const user = useCurrentUser();
  const toast = useToast();
  const [supplierId, setSupplierId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [miqdar, setMiqdar] = useState<Miqdar>('BOTH');
  const [search, setSearch] = useState('');
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  /** Every row starts ticked (D-10): only what was unticked is kept, also over a change of filter. */
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [demandLines, setDemandLines] = useState<DemandPrefillLine[] | null>(null);
  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const filters: DemandSheetFilters = { supplier_id: supplierId || undefined, category_id: categoryId || undefined, search: typed || undefined };
  const { load, reload } = useReport(filters, getDemandSheet);
  const sheet = load.status === 'live' ? load.report : null;
  const rows = useMemo(() => (sheet?.rows ?? []).map(asReorder), [sheet]);
  const ticked = rows.filter(row => !unticked.has(row.item_id));

  useEffect(() => {
    let ignore = false;
    // A filter list that cannot be read stays at "all"; the sheet shows its own errors.
    listSuppliers().then(list => { if (!ignore) setSuppliers([...list].sort(byName)); }, () => {});
    listItemCategories().then(list => { if (!ignore) setCategories(list); }, () => {});
    return () => {
      ignore = true;
    };
  }, []);

  function tick(items: SheetRow[], on: boolean) {
    setUnticked(current => {
      const next = new Set(current);
      for (const row of items) {
        if (on) next.delete(row.item_id);
        else next.add(row.item_id);
      }
      return next;
    });
  }

  const tooMany = ticked.length > MAX_PURCHASE_DEMAND_LINES;
  let body: ReactNode;
  if (load.status === 'loading') body = <LoadingState label="Demand sheet ban rahi hai…" rows={6} />;
  else if (load.status === 'error') body = <ErrorState title="Demand sheet nahi khul saki" message={load.message} onRetry={reload} />;
  else if (rows.length === 0) {
    body = <EmptyState title="Abhi kuch mangwana nahi" message="Stores mein har item apni reorder had se upar hai, ya us ka level nahi laga. Filter badal kar bhi dekhen." />;
  } else body = <SheetTable rows={rows} unticked={unticked} miqdar={miqdar} onTick={tick} />;

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro
          title="Purchase demand sheet"
          description="Stores ke liye aaj kya mangwana hai, supplier ke hisaab se. Chhap kar bazaar le jayein, ya yahin se demand banayein."
        />
        <div className="flex flex-wrap items-center gap-2">
          <ReportActions
            disabled={rows.length === 0}
            printDisabled={ticked.length === 0}
            download={() => downloadDemandSheetCsv(filters)}
            print={{
              title: 'Purchase demand sheet', about: '', table: null,
              page: printedAt => <Paper rows={ticked} miqdar={miqdar} printedAt={printedAt} madeBy={user.display_name} />,
            }}
          />
          {canDemand ? (
            <Button
              size="sm"
              disabled={ticked.length === 0 || tooMany}
              aria-describedby={tooMany ? 'demand-too-many' : undefined}
              onClick={() => setDemandLines(demandPrefill(ticked, new Set(ticked.map(row => row.item_id))))}
            >
              Demand banao
            </Button>
          ) : null}
        </div>
      </div>
      <section aria-label="Filter" className="grid gap-3.5 rounded-card border border-line bg-canvas px-4 py-4 shadow-card sm:grid-cols-2 xl:grid-cols-4">
        <Select
          label="Supplier"
          value={supplierId}
          options={[
            { value: '', label: 'Sab suppliers' },
            ...suppliers.map(supplier => ({ value: supplier.id, label: supplier.name })),
            { value: NO_SUPPLIER, label: 'No previous supplier' },
          ]}
          onChange={event => setSupplierId(event.target.value)}
        />
        <Select
          label="Category"
          value={categoryId}
          options={[{ value: '', label: 'Sab' }, ...categories.map(category => ({ value: category.id, label: category.name }))]}
          onChange={event => setCategoryId(event.target.value)}
        />
        <Select label="Miqdar" value={miqdar} options={MIQDAR} onChange={event => setMiqdar(event.target.value as Miqdar)} />
        <Input label="Item" placeholder="Naam ya code" value={search} maxLength={100} onChange={event => setSearch(event.target.value)} />
      </section>
      {canDemand && tooMany ? (
        <p id="demand-too-many" role="status" className="text-[13px] font-medium text-warning-700">
          Ek demand mein zyada se zyada {MAX_PURCHASE_DEMAND_LINES} items: abhi {ticked.length} tick hain. Kuch tick hatayein ya supplier chunein.
        </p>
      ) : null}
      {body}
      {sheet ? (
        <p className="text-[12.5px] text-ink-muted">
          {formatDateTime(sheet.as_at)} ka stock{rows.length > 0 ? `, ${ticked.length} / ${rows.length} items tick hain` : ''}.{' '}
          <button type="button" className="font-semibold text-info-700 underline-offset-2 hover:underline" onClick={reload}>
            Dobara load
          </button>
        </p>
      ) : null}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        Mangwana hai = max (max na ho to reorder) − store mein, poore packs tak barhaya hua. “Aana hai” wala maal pehle se order mein hai aur ghataya
        nahi gaya: us line ko dekh kar tick rakhein ya hatayein. Kaghaz aur demand mein sirf tick wale items jate hain.
      </p>
      {demandLines ? (
        <NewPurchaseDemandDialog
          prefill={demandLines}
          onCreated={demand => {
            // As on the Reorder list: what is on a demand now is no longer ticked.
            tick(rows.filter(row => demandLines.some(line => line.item.id === row.item_id)), false);
            setDemandLines(null);
            toast.success({ title: `Demand ${demand.demand_number} saved`, detail: 'It is listed under Purchase demands.' });
          }}
          onClose={() => setDemandLines(null)}
        />
      ) : null}
    </div>
  );
}

const HEAD = 'border-b border-line-strong bg-canvas-sunken px-3 py-2 align-bottom text-[12px] font-bold text-ink-muted';
const CELL = 'border-b border-line px-3 py-2.5';
const BOX = 'h-[18px] w-[18px] cursor-pointer rounded accent-action';

interface SheetTableProps {
  rows: SheetRow[];
  unticked: ReadonlySet<string>;
  miqdar: Miqdar;
  onTick: (rows: SheetRow[], on: boolean) => void;
}

function SheetTable({ rows, unticked, miqdar, onTick }: SheetTableProps) {
  const groups = useMemo(() => groupBySupplier(rows), [rows]);
  const columns = 6 + (miqdar === 'BOTH' ? 2 : 1);
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-canvas shadow-card">
      <table aria-label="Purchase demand sheet" className="w-full min-w-[900px] border-separate border-spacing-0 text-left text-[13px] tabular-nums">
        <thead>
          <tr>
            <th scope="col" className={`${HEAD} w-10`}><span className="sr-only">Tick</span></th>
            <th scope="col" className={HEAD}>Item</th>
            {['Store mein', 'Reorder', 'Max', 'Order mein'].map(label => <th key={label} scope="col" className={`${HEAD} text-right`}>{label}</th>)}
            {miqdar === 'PACK' ? null : <th scope="col" className={`${HEAD} text-right`}>Mangwana hai</th>}
            {miqdar === 'UNIT' ? null : <th scope="col" className={`${HEAD} text-right`}>Packs</th>}
          </tr>
        </thead>
        {groups.map(group => (
          <tbody key={group.supplierId || 'none'} aria-label={group.name}>
            <tr>
              <td className={CELL}>
                <input
                  type="checkbox"
                  aria-label={`${group.name}: sab items`}
                  checked={group.rows.every(row => !unticked.has(row.item_id))}
                  onChange={event => onTick(group.rows, event.target.checked)}
                  className={BOX}
                />
              </td>
              <th scope="rowgroup" colSpan={columns - 1} className={`${CELL} text-[13.5px] font-extrabold text-ink`}>
                <span className="mr-2">{group.name}</span>
                {group.active ? null : <Badge>Inactive supplier</Badge>}
              </th>
            </tr>
            {group.rows.map(row => (
              <tr key={row.item_id} data-testid={`sheet-${row.item_code}`}>
                <td className={CELL}>
                  <input
                    type="checkbox"
                    aria-label={row.item_name}
                    checked={!unticked.has(row.item_id)}
                    onChange={event => onTick([row], event.target.checked)}
                    className={BOX}
                  />
                </td>
                <th scope="row" className={`${CELL} font-bold text-ink`}>
                  {row.item_name}
                  <span className="block text-[12px] font-medium text-ink-muted">
                    {unitLabel(row.base_uom)} · {row.item_code}
                  </span>
                </th>
                <td className={`${CELL} text-right`}>{bare(row.store_stock)}</td>
                <td className={`${CELL} text-right`}>{bare(row.reorder_qty)}</td>
                <td className={`${CELL} text-right`}>{bare(row.max_qty)}</td>
                <td className={`${CELL} text-right`}>{hasOrder(row) ? <Badge tone="warning">{inUnit(row.on_order, row)} aana hai</Badge> : '–'}</td>
                {miqdar === 'PACK' ? null : <td className={`${CELL} whitespace-nowrap text-right font-extrabold`}>{toBuy(row) || '–'}</td>}
                {miqdar === 'UNIT' ? null : (
                  <td className={`${CELL} whitespace-nowrap text-right ${miqdar === 'PACK' ? 'font-extrabold' : ''}`}>{packsText(row) || '–'}</td>
                )}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/** The A4 paper (PKQ-218): one list in the server's order, an empty column to write in, and two signature lines kept on one page. */
function Paper({ rows, miqdar, printedAt, madeBy }: { rows: SheetRow[]; miqdar: Miqdar; printedAt: string; madeBy: string }) {
  const columns: PrintColumn<{ row: SheetRow; no: number }>[] = [
    { label: '#', numeric: true, width: '28px', text: ({ no }) => String(no) },
    { label: 'Item', text: ({ row }) => row.item_name },
    { label: 'Supplier', text: ({ row }) => row.supplier?.name ?? '–' },
    { label: 'Store mein', numeric: true, text: ({ row }) => inUnit(row.store_stock, row) },
    { label: 'Order mein', numeric: true, text: ({ row }) => (hasOrder(row) ? inUnit(row.on_order, row) : '–') },
    ...(miqdar === 'PACK' ? [] : [{ label: 'Mangwana hai', numeric: true, text: ({ row }: { row: SheetRow }) => toBuy(row) }]),
    ...(miqdar === 'UNIT' ? [] : [{ label: 'Packs', numeric: true, text: ({ row }: { row: SheetRow }) => packsText(row) }]),
    { label: 'Aaya (haath se)', numeric: true, width: '140px', text: () => '' },
  ];
  return (
    <>
      {/* A4Print takes every background off; the heading row of this paper stays grey. */}
      <style>{'@media print { @page { size: A4 landscape; margin: 12mm; } #pos-a4-print thead th { background: #f0f0f0 !important; print-color-adjust: exact; } }'}</style>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: '14px' }}>
        <div>
          <div style={{ fontSize: '13px', fontWeight: 700 }}>Ideal Tasty Point</div>
          <h1 style={{ fontSize: '22px', fontWeight: 800 }}>Purchase demand sheet</h1>
        </div>
        <div style={{ fontSize: '12px', textAlign: 'right' }}>
          {formatDateTime(printedAt)}
          <br />
          Banaya: {madeBy}
        </div>
      </header>
      <PrintTable label="Purchase demand sheet print" grid columns={columns} rows={rows.map((row, index) => ({ row, no: index + 1 }))} />
      <div
        data-testid="sheet-signatures"
        style={{ breakInside: 'avoid', display: 'flex', justifyContent: 'space-between', gap: '24px', paddingTop: '48px', fontSize: '13px' }}
      >
        <span>Tayyar kiya (Store Keeper): ______________________</span>
        <span>Manzoori (Owner): ______________________</span>
      </div>
    </>
  );
}
