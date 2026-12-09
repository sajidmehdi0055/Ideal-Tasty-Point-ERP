import { useId, useState, type KeyboardEvent } from 'react';
import {
  Button,
  NoAccessState,
  PageIntro,
  SummaryTiles,
  useToast,
  type SummaryTile,
} from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { useMediaQuery } from '../../../lib/use-media-query';
import { upsertRow, useDebouncedValue, usePagedList } from '../../../lib/paging';
import { getItem } from '../../items/api';
import { describeStockError } from '../../stock/format';
import { listPurchasePage } from '../api';
import { formatBusinessDate, formatRate } from '../format';
import { usePackCatalog, useSuppliers } from '../lookups';
import type { PurchaseListQuery, PurchaseRecordView, PurchaseSummary } from '../types';
import { PurchaseRecordsView } from './PurchaseRecordsView';
import { EMPTY_TARGET, RateComparisonView, type RateTarget } from './RateComparisonView';
import { RecordPurchaseDialog, type PurchaseSaved } from './RecordPurchaseDialog';

type Tab = 'records' | 'rates';

const TABS: { key: Tab; label: string }[] = [
  { key: 'records', label: 'Purchase records' },
  { key: 'rates', label: 'Rate comparison' },
];

const INTRO: Record<Tab, { title: string; description: string }> = {
  records: {
    title: 'Purchase records',
    description: 'Every purchase with its supplier, brand, pack, quantity and rate, newest first. Records are permanent.',
  },
  rates: {
    title: 'Rate comparison',
    description: 'Current and previous rate, the average of the last 3 purchases and each supplier’s rates for one brand and pack.',
  },
};

interface PurchasesPageProps {
  /** "Now" for the purchase date default; tests pass a fixed time. */
  now?: Date | undefined;
}

/**
 * Purchases & Rates (Phase 2C, S-03). ADR-0015: the screen needs
 * `purchase.view`; Record purchase needs `purchase.record`. ADR-0021: the list
 * is one server page with names on every row (search and supplier filter run
 * on the server); the tiles come with the first page. The pack-variant
 * catalog (`pack_variant.view`) is read only when Rate comparison or Record
 * purchase is opened.
 */
export function PurchasesPage({ now }: PurchasesPageProps = {}) {
  const can = useCan();
  if (!can('purchase.view')) {
    return <NoAccessState title="You don't have access to Purchases & Rates" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PurchasesContent now={now} canRecord={can('purchase.record')} canCatalog={can('pack_variant.view')} />;
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Tiles use only the server's whole-history figures (X-Purchase-Summary) — no figure the API does not give. */
function buildTiles(summary: PurchaseSummary | null): SummaryTile[] {
  const latest = summary?.latest;
  return [
    {
      id: 'records',
      label: 'Purchase records',
      value: summary ? summary.record_count : '—',
      note: summary ? 'whole history of this branch' : '',
    },
    {
      id: 'items',
      label: 'Items purchased',
      value: summary ? summary.item_count : '—',
      note: summary ? plural(summary.pack_variant_count, 'brand / pack', 'brands / packs') : '',
    },
    {
      id: 'suppliers',
      label: 'Suppliers used',
      value: summary ? summary.supplier_count : '—',
      note: summary ? 'in the purchase history' : '',
    },
    {
      id: 'latest',
      label: 'Latest purchase',
      value: latest ? formatBusinessDate(latest.purchase_date) : '—',
      tone: 'neutral',
      note: latest ? `rate ${formatRate(latest.rate).text} per pack` : summary ? 'none yet' : '',
    },
  ];
}

/** Rows per page of the purchases list. */
export const PURCHASES_PAGE_SIZE = 100;
/** Typing pause before the search is sent to the server. */
export const PURCHASES_SEARCH_DEBOUNCE_MS = 300;

function PurchasesContent({ now, canRecord, canCatalog }: { now: Date | undefined; canRecord: boolean; canCatalog: boolean }) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const toast = useToast();
  const tabsId = useId();
  const [tab, setTab] = useState<Tab>('records');
  const [search, setSearch] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [target, setTarget] = useState<RateTarget>(EMPTY_TARGET);
  const [recording, setRecording] = useState(false);
  const [summary, setSummary] = useState<PurchaseSummary | null>(null);
  // The catalog is read once Rate comparison or Record purchase is first opened, then kept.
  const [catalogWanted, setCatalogWanted] = useState(false);

  const suppliers = useSuppliers();
  const catalog = usePackCatalog(canCatalog && catalogWanted);

  const appliedSearch = useDebouncedValue(search.trim(), PURCHASES_SEARCH_DEBOUNCE_MS);
  const query: PurchaseListQuery = {
    ...(supplierId ? { supplier_id: supplierId } : {}),
    ...(appliedSearch ? { search: appliedSearch } : {}),
  };
  const key = JSON.stringify(query);
  const records = usePagedList<PurchaseRecordView>(
    key,
    async cursor => {
      const page = await listPurchasePage(
        cursor ? { ...query, limit: PURCHASES_PAGE_SIZE, cursor } : { ...query, limit: PURCHASES_PAGE_SIZE, summary: true },
      );
      if (page.summary) setSummary(page.summary);
      return page;
    },
    describeStockError,
  );

  function openRates() {
    setCatalogWanted(true);
    setTab('rates');
  }

  function openRecord() {
    setCatalogWanted(true);
    setRecording(true);
  }

  function compare(record: PurchaseRecordView) {
    setTarget({ item: null, brandId: record.brand_id, packId: record.pack_variant_id });
    openRates();
    // The comparison needs the item itself (its base unit and packs): one read, on demand.
    getItem(record.item_id)
      .then(item => setTarget(current => (current.packId === record.pack_variant_id ? { ...current, item } : current)))
      .catch((error: unknown) => toast.error({ title: 'Could not open the rate comparison', detail: describeStockError(error) }));
  }

  function handleSaved({ record, item, supplierName, packLabel }: PurchaseSaved) {
    setRecording(false);
    // ADR-0021 D-01.1: the saved record (with its names) goes into the list; no reload.
    const matches =
      (!supplierId || record.supplier_id === supplierId) && (!appliedSearch || recordMatches(record, appliedSearch));
    if (matches) records.patch(rows => sortRecords(upsertRow(rows, record)));
    setSummary(current => (current ? addToSummary(current, record) : current));
    toast.success({
      title: 'Purchase recorded',
      detail: `${item.item_name} · ${packLabel} · ${supplierName} · rate ${formatRate(record.rate).text} · ${formatBusinessDate(record.purchase_date)}`,
    });
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: Tab = tab === 'records' ? 'rates' : 'records';
    if (next === 'rates') setCatalogWanted(true);
    setTab(next);
    document.getElementById(`${tabsId}-${next}-tab`)?.focus();
  }

  const intro = INTRO[tab];
  const recordButton = canRecord ? (
    <Button onClick={openRecord} className="font-semibold">
      Record purchase
    </Button>
  ) : null;

  const tabList = (
    <div
      role="tablist"
      aria-label="Purchases and rates"
      onKeyDown={handleTabKeyDown}
      className={isWide ? 'flex gap-6 border-b border-line px-4' : 'flex rounded-card border border-line bg-canvas-sunken p-1'}
    >
      {TABS.map(entry => {
        const selected = tab === entry.key;
        return (
          <button
            key={entry.key}
            id={`${tabsId}-${entry.key}-tab`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={selected ? `${tabsId}-${entry.key}-panel` : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={() => (entry.key === 'rates' ? openRates() : setTab(entry.key))}
            className={
              isWide
                ? `-mb-px border-b-2 pb-2.5 pt-3 text-[13px] leading-[normal] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                    selected ? 'border-action font-semibold text-ink' : 'border-transparent font-medium text-ink-muted hover:text-ink'
                  }`
                : `h-9 flex-1 rounded-control text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                    selected ? 'bg-canvas font-semibold text-ink shadow-card' : 'font-medium text-ink-secondary'
                  }`
            }
          >
            {entry.label}
          </button>
        );
      })}
    </div>
  );

  const supplierList = suppliers.state.status === 'live' ? suppliers.state.data : [];

  return (
    <div className="flex flex-col gap-5">
      <PageIntro title={intro.title} description={intro.description} actions={recordButton} />
      <SummaryTiles ariaLabel="Purchases summary" tiles={buildTiles(summary)} />
      <section
        aria-label="Purchases and rates"
        className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}
      >
        {tabList}
        <div id={`${tabsId}-${tab}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}-tab`}>
          {tab === 'records' ? (
            <PurchaseRecordsView
              isWide={isWide}
              state={records.state}
              onRetry={records.retry}
              onLoadMore={records.loadMore}
              filtered={Boolean(supplierId || appliedSearch)}
              suppliers={supplierList}
              search={search}
              onSearchChange={setSearch}
              supplierId={supplierId}
              onSupplierChange={setSupplierId}
              onCompare={compare}
              onRecord={canRecord ? openRecord : undefined}
            />
          ) : (
            <RateComparisonView isWide={isWide} catalog={catalog.state} target={target} onTargetChange={setTarget} />
          )}
        </div>
      </section>
      {recording ? (
        <RecordPurchaseDialog
          suppliers={suppliers.state}
          onRetrySuppliers={suppliers.retry}
          catalog={catalog.state}
          onRetryCatalog={catalog.retry}
          onSaved={handleSaved}
          onClose={() => setRecording(false)}
          now={now}
        />
      ) : null}
    </div>
  );
}

/** The server's search, for a record saved here: item name or code, supplier, brand or pack unit. */
function recordMatches(record: PurchaseRecordView, term: string): boolean {
  const needle = term.toLowerCase();
  return [record.item_name, record.item_code, record.supplier_name, record.brand_name, record.pack_uom_name].some(text =>
    text.toLowerCase().includes(needle),
  );
}

/**
 * The server's sort key exactly (purchase_date, created_at, id, newest first).
 * Dates, ISO times and ids compare the same in any collation, so a saved
 * record lands where a reload would put it.
 */
function sortRecords(rows: PurchaseRecordView[]): PurchaseRecordView[] {
  const desc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
  return [...rows].sort(
    (a, b) => desc(a.purchase_date, b.purchase_date) || desc(a.created_at, b.created_at) || desc(a.id, b.id),
  );
}

/** The tiles after one more record: only the counts that surely change are moved (the rest is read again on the next visit). */
function addToSummary(summary: PurchaseSummary, record: PurchaseRecordView): PurchaseSummary {
  const latest =
    !summary.latest || record.purchase_date >= summary.latest.purchase_date
      ? { purchase_date: record.purchase_date, rate: record.rate }
      : summary.latest;
  return { ...summary, record_count: summary.record_count + 1, latest };
}
