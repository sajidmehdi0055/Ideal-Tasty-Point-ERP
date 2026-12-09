import { useEffect, useState, type ReactNode } from 'react';
import { EmptyState, ErrorState, LoadingState, Select } from '../../../design-system/components';
import {
  DataCell,
  DataRow,
  DataTable,
  useTableSettings,
  type ColumnDef,
} from '../../../design-system/data-table';
import { InfoIcon, ReceiptTextIcon, TrendingDownIcon, TrendingUpIcon } from '../../../design-system/icons';
import { unitLabel } from '../../../lib/format';
import type { Item } from '../../items/types';
import { ItemPicker } from '../../stock/ledger/ItemPicker';
import { describeStockError } from '../../stock/format';
import { getRateComparison } from '../api';
import { RateText } from '../cells';
import { formatPercentChange } from '../format';
import { describePackVariant, packOptionsFor, type CatalogState } from '../lookups';
import type { RateComparisonResult } from '../types';

/** What the comparison is for: an item plus one of its brand/pack variants. */
export interface RateTarget {
  item: Item | null;
  brandId: string;
  packId: string;
}

export const EMPTY_TARGET: RateTarget = { item: null, brandId: '', packId: '' };

type ComparisonState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; result: RateComparisonResult };

interface RateComparisonViewProps {
  isWide: boolean;
  catalog: CatalogState;
  target: RateTarget;
  onTargetChange: (target: RateTarget) => void;
}

const COLUMNS: ColumnDef[] = [
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 200 },
  { id: 'count', label: 'Purchases', required: true, minWidth: 96, defaultWidth: 130, align: 'right' },
  { id: 'latest', label: 'Latest rate', required: true, minWidth: 110, defaultWidth: 170, align: 'right' },
  { id: 'average', label: 'Average rate', required: true, minWidth: 110, defaultWidth: 170, align: 'right' },
];

export const RATE_SUPPLIERS_SCREEN_ID = 'purchases-rate-suppliers';

/**
 * Rate comparison (S-03, `GET /purchases/rate-comparison`). Shows exactly the
 * figures the server computes — current, previous, average of the last 3,
 * rate per base unit, percentage change and the per-supplier breakdown. A rate
 * increase is highlighted by its sign only (no threshold). The screen never
 * picks, ranks or recommends a supplier.
 */
export function RateComparisonView({ isWide, catalog, target, onTargetChange }: RateComparisonViewProps) {
  const [answer, setAnswer] = useState<{ key: string; state: ComparisonState } | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const settings = useTableSettings(RATE_SUPPLIERS_SCREEN_ID, COLUMNS);

  const ready = Boolean(target.item && target.brandId && target.packId);
  const key = ready ? `${retryToken}:${target.item?.id}:${target.brandId}:${target.packId}` : '';
  const state: ComparisonState = !ready
    ? { status: 'idle' }
    : answer?.key === key
      ? answer.state
      : { status: 'loading' };

  useEffect(() => {
    if (!key || !target.item) return;
    let ignore = false;
    const query = { item_id: target.item.id, brand_id: target.brandId, pack_variant_id: target.packId };
    getRateComparison(query)
      .then(result => {
        if (!ignore) setAnswer({ key, state: { status: 'live', result } });
      })
      .catch((error: unknown) => {
        if (!ignore) setAnswer({ key, state: { status: 'error', message: describeStockError(error) } });
      });
    return () => {
      ignore = true;
    };
  }, [key, target.item, target.brandId, target.packId]);

  const catalogData = catalog.status === 'live' ? catalog.data : null;
  // Rate history may exist for a pack variant that is now inactive, so every variant is offered (inactive marked).
  const options = catalogData && target.item ? packOptionsFor(catalogData, target.item.id, target.item.base_uom, false) : [];
  const chosenPack = catalogData?.packsById.get(target.packId);
  const chosen = chosenPack && catalogData ? describePackVariant(catalogData, chosenPack, target.item?.base_uom) : null;
  const packUnit = chosenPack ? catalogData?.uomsById.get(chosenPack.pack_uom_id)?.name : undefined;

  let packPlaceholder = 'Choose an item first';
  let packHint: string | undefined;
  if (catalog.status === 'not-allowed') {
    packPlaceholder = target.packId ? 'Pack of the chosen purchase' : 'Not available';
    packHint = 'Choosing a brand and pack here needs the “List pack variants” permission. Use “Compare rates” on a purchase row instead.';
  } else if (catalog.status === 'loading') packPlaceholder = 'Loading packs…';
  else if (catalog.status === 'error') {
    packPlaceholder = 'Packs could not be loaded';
    packHint = catalog.message;
  } else if (target.item) {
    packPlaceholder = options.length > 0 ? 'Choose brand and pack' : 'No pack variants for this item';
  }

  const selectors = (
    <div className={`flex flex-wrap items-start gap-3 ${isWide ? 'border-b border-line px-4 py-3.5' : ''}`}>
      <div className={isWide ? 'w-[320px]' : 'w-full'}>
        <ItemPicker value={target.item} onChange={item => onTargetChange({ item, brandId: '', packId: '' })} />
      </div>
      <div className={isWide ? 'w-[320px]' : 'w-full'}>
        <Select
          label="Brand and pack"
          placeholder={packPlaceholder}
          options={
            catalog.status === 'not-allowed' && target.packId
              ? [{ value: target.packId, label: 'Pack of the chosen purchase' }]
              : options.map(option => ({
                  value: option.pack.id,
                  label: option.pack.active ? option.label : `${option.label} (inactive)`,
                }))
          }
          value={target.packId}
          onChange={event => {
            const pack = catalogData?.packsById.get(event.target.value);
            if (pack) onTargetChange({ item: target.item, brandId: pack.brand_id, packId: pack.id });
          }}
          hint={packHint}
          disabled={!target.item || catalog.status !== 'live'}
        />
      </div>
    </div>
  );

  let body: ReactNode;
  if (state.status === 'idle') {
    body = (
      <EmptyState
        icon={<ReceiptTextIcon />}
        title="Choose an item and pack"
        message="See the current and previous rate, the average of the last 3 purchases and each supplier's rates for one brand and pack."
      />
    );
  } else if (state.status === 'loading') {
    body = <LoadingState label="Loading rate comparison…" rows={4} />;
  } else if (state.status === 'error') {
    body = <ErrorState message={state.message} onRetry={() => setRetryToken(token => token + 1)} />;
  } else if (state.result.records_considered === 0) {
    body = (
      <EmptyState
        icon={<ReceiptTextIcon />}
        title="No purchases yet"
        message="Nothing has been purchased for this brand and pack yet, so there is no rate to compare."
      />
    );
  } else {
    const result = state.result;
    body = (
      <div className="flex flex-col gap-4 px-4 py-4">
        <p className="text-[13px] text-ink-secondary">
          <span className="font-semibold text-ink">{target.item?.item_name}</span>
          {chosen ? ` · ${chosen.label}` : ''} — rates are per {packUnit ?? 'pack'}.
        </p>
        <RateStats result={result} baseUom={target.item?.base_uom} packUnit={packUnit} />
        <section aria-label="Rates by supplier" className="flex flex-col gap-2">
          <h3 className="text-sm font-bold text-ink">By supplier</h3>
          <div className="overflow-hidden rounded-card border border-line">
            <DataTable settings={settings} ariaLabel="Rates by supplier">
              {result.supplier_breakdown.map(entry => (
                <DataRow key={entry.supplier_id}>
                  <DataCell className="font-semibold">{entry.supplier_name}</DataCell>
                  <DataCell numeric>{entry.purchase_count}</DataCell>
                  <DataCell numeric>
                    <RateText value={entry.latest_rate} />
                  </DataCell>
                  <DataCell numeric>
                    <RateText value={entry.average_rate} />
                  </DataCell>
                </DataRow>
              ))}
            </DataTable>
          </div>
        </section>
        <p className="flex gap-1.5 text-xs text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            For comparison only — the system does not choose or recommend a supplier. The figures above use the last{' '}
            {result.records_considered === 1 ? 'purchase' : `${result.records_considered} purchases`} (by purchase date);
            the supplier table covers the whole purchase history of this brand and pack, listed by supplier name.
          </span>
        </p>
      </div>
    );
  }

  return (
    <div className={isWide ? '' : 'flex flex-col gap-3'}>
      {selectors}
      {body}
    </div>
  );
}

function Stat({ label, value, note, valueClass = 'text-ink' }: { label: string; value: ReactNode; note: ReactNode; valueClass?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
      <dt className="truncate text-[12.5px] leading-[normal] font-semibold text-ink-muted">{label}</dt>
      <dd className={`text-[22px] leading-[normal] font-extrabold tabular-nums ${valueClass}`}>{value}</dd>
      <dd className="truncate text-xs leading-[normal] text-ink-muted">{note}</dd>
    </div>
  );
}

function rateValue(value: string | null): ReactNode {
  if (value === null) return '—';
  return <RateText value={value} />;
}

/** The five server figures; `null` (not enough purchases yet) shows "—" with the reason. */
export function RateStats({
  result,
  baseUom,
  packUnit,
}: {
  result: RateComparisonResult;
  baseUom: string | undefined;
  packUnit: string | undefined;
}) {
  const per = packUnit ? `per ${packUnit}` : 'per pack';
  const baseLabel = baseUom ? unitLabel(baseUom) : 'base unit';
  const change = result.percentage_change !== null ? formatPercentChange(result.percentage_change) : null;

  let changeValue: ReactNode = '—';
  let changeClass = 'text-ink';
  let changeNote = 'needs 2 purchases';
  if (change) {
    changeNote = 'latest vs previous rate';
    if (change.direction === 'up') {
      changeClass = 'text-warning-700';
      changeValue = (
        <span className="inline-flex items-center gap-1.5" title={change.full}>
          <TrendingUpIcon className="h-5 w-5" />
          {change.text}
          <span className="sr-only"> (rate increased)</span>
        </span>
      );
    } else if (change.direction === 'down') {
      changeValue = (
        <span className="inline-flex items-center gap-1.5" title={change.full}>
          <TrendingDownIcon className="h-5 w-5 text-ink-secondary" />
          {change.text}
          <span className="sr-only"> (rate decreased)</span>
        </span>
      );
    } else {
      changeValue = <span title={change.full}>{change.text}</span>;
      changeNote = 'no change from the previous rate';
    }
  }

  const averageCount = result.records_considered;
  return (
    <dl aria-label="Rate figures" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <Stat label="Current rate" value={rateValue(result.current_rate)} note={`${per} · latest purchase`} />
      <Stat
        label="Previous rate"
        value={rateValue(result.previous_rate)}
        note={result.previous_rate === null ? 'needs 2 purchases' : `${per} · purchase before`}
      />
      <Stat
        label="Average of last 3"
        value={rateValue(result.average_rate_last_3)}
        note={`${per} · over ${averageCount} ${averageCount === 1 ? 'purchase' : 'purchases'}`}
      />
      <Stat
        label={`Rate per ${baseLabel}`}
        value={rateValue(result.current_rate_per_base_uom)}
        note={`current rate per 1 ${baseLabel}`}
      />
      <Stat label="Change" value={changeValue} note={changeNote} valueClass={changeClass} />
    </dl>
  );
}
