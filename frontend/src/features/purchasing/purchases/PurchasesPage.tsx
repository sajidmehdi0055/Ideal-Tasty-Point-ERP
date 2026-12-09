import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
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
import { describeStockError } from '../../stock/format';
import { listPurchases } from '../api';
import { formatBusinessDate, formatRate } from '../format';
import { useItemsById, usePackCatalog, useSuppliers } from '../lookups';
import type { PurchaseRecord } from '../types';
import { PurchaseRecordsView, type RecordsState } from './PurchaseRecordsView';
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
 * `purchase.view`; Record purchase needs `purchase.record`. Brand/pack names
 * and choices come from the pack-variant catalog (`pack_variant.view`).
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

/** Tiles use only the loaded purchase list — no figure the API does not give. */
function buildTiles(state: RecordsState): SummaryTile[] {
  const records = state.status === 'live' ? state.records : null;
  const latest = records?.[0];
  return [
    {
      id: 'records',
      label: 'Purchase records',
      value: records ? records.length : '—',
      note: records ? 'whole history of this branch' : '',
    },
    {
      id: 'items',
      label: 'Items purchased',
      value: records ? new Set(records.map(record => record.item_id)).size : '—',
      note: records ? plural(new Set(records.map(record => record.pack_variant_id)).size, 'brand / pack', 'brands / packs') : '',
    },
    {
      id: 'suppliers',
      label: 'Suppliers used',
      value: records ? new Set(records.map(record => record.supplier_id)).size : '—',
      note: records ? 'in the purchase history' : '',
    },
    {
      id: 'latest',
      label: 'Latest purchase',
      value: latest ? formatBusinessDate(latest.purchase_date) : '—',
      tone: 'neutral',
      note: latest ? `rate ${formatRate(latest.rate).text} per pack` : records ? 'none yet' : '',
    },
  ];
}

function PurchasesContent({ now, canRecord, canCatalog }: { now: Date | undefined; canRecord: boolean; canCatalog: boolean }) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const toast = useToast();
  const tabsId = useId();
  const [tab, setTab] = useState<Tab>('records');
  const [state, setState] = useState<RecordsState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [target, setTarget] = useState<RateTarget>(EMPTY_TARGET);
  const [recording, setRecording] = useState(false);

  const suppliers = useSuppliers();
  const catalog = usePackCatalog(canCatalog);

  useEffect(() => {
    let ignore = false;
    async function load() {
      // A reload keeps the current rows on screen until the new ones arrive.
      setState(current => (current.status === 'live' ? current : { status: 'loading' }));
      try {
        const records = await listPurchases();
        if (!ignore) setState({ status: 'live', records });
      } catch (error) {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  const itemIds = useMemo(() => (state.status === 'live' ? state.records.map(record => record.item_id) : []), [state]);
  const { items } = useItemsById(itemIds);

  function compare(record: PurchaseRecord) {
    const item = items.get(record.item_id) ?? null;
    setTarget({ item, brandId: record.brand_id, packId: record.pack_variant_id });
    setTab('rates');
  }

  function handleSaved({ record, item, supplierName, packLabel }: PurchaseSaved) {
    setRecording(false);
    setReloadToken(token => token + 1);
    toast.success({
      title: 'Purchase recorded',
      detail: `${item.item_name} · ${packLabel} · ${supplierName} · rate ${formatRate(record.rate).text} · ${formatBusinessDate(record.purchase_date)}`,
    });
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: Tab = tab === 'records' ? 'rates' : 'records';
    setTab(next);
    document.getElementById(`${tabsId}-${next}-tab`)?.focus();
  }

  const intro = INTRO[tab];
  const recordButton = canRecord ? (
    <Button onClick={() => setRecording(true)} className="font-semibold">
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
            onClick={() => setTab(entry.key)}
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
      <SummaryTiles ariaLabel="Purchases summary" tiles={buildTiles(state)} />
      <section
        aria-label="Purchases and rates"
        className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}
      >
        {tabList}
        <div id={`${tabsId}-${tab}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}-tab`}>
          {tab === 'records' ? (
            <PurchaseRecordsView
              isWide={isWide}
              state={state}
              onRetry={() => setReloadToken(token => token + 1)}
              suppliers={supplierList}
              catalog={catalog.state}
              items={items}
              search={search}
              onSearchChange={setSearch}
              supplierId={supplierId}
              onSupplierChange={setSupplierId}
              onCompare={compare}
              onRecord={canRecord ? () => setRecording(true) : undefined}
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
