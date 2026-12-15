import { useEffect, useRef, useState, type ReactNode } from 'react';
import { EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro } from '../../../design-system/components';
import { InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { karachiDayKey } from '../../../lib/format';
import { useLiveRows } from '../../../lib/live';
import { getSalesUsage, listLocations } from '../api';
import { describeStockError } from '../format';
import { QuantityText } from '../ledger/cells';
import { LocationFilter } from '../ledger/LocationFilter';
import { positionOf } from '../live-positions';
import type { SalesUsage, SalesUsageLocation, StockLocation } from '../types';
import { presetRange, RangePicker, rangeQuery, type RangeChoice } from './range';

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; value: SalesUsage };

/** A burst of STOCK_POSITION changes (one Ready moves many pairs) gives one re-read, this long after the first. */
export const SALES_USAGE_REFRESH_MS = 300;

/**
 * Sales usage `/stock/sales-usage` (docs/engineering/pos-6-contract.md 7.2,
 * 11; rule 10): what sales took from each department location — per location
 * the count of Ready lines by kind and an item table (sold, taken back, net,
 * base unit). Grouped by the location stored on each sale, never by today's
 * department link. `stock.view`; a Kitchen login sees only his kitchen (the
 * server limits the rows). Range "Today" by default (00:00 Asia/Karachi →
 * now), 7 days, or custom ≤ 31 days; location filter.
 *
 * Live (ADR-0021): while the range runs to "now", a STOCK_POSITION change of a
 * shown location (or any, with "All locations") re-reads the report after
 * SALES_USAGE_REFRESH_MS, keeping the rows on screen meanwhile.
 */
export function SalesUsagePage() {
  const can = useCan();
  if (!can('stock.view')) {
    return <NoAccessState title="You don't have access to Sales usage" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <SalesUsageScreen />;
}

function describeUsageError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'LOCATION_NOT_FOUND') return 'This location is not one you can see. Choose another location.';
  if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') return error.issues?.[0]?.message ?? error.message;
  return describeStockError(error);
}

function SalesUsageScreen() {
  const [range, setRange] = useState<RangeChoice>(() => presetRange('TODAY'));
  const [locationId, setLocationId] = useState('');
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const query = rangeQuery(range);
  const rangeError = 'error' in query ? query.error : undefined;
  const key = JSON.stringify({ range, locationId });

  useEffect(() => {
    let ignore = false;
    // Department locations are Kitchen locations (RCP-1 6.1); a switched-off one may still hold sales.
    listLocations().then(
      rows => {
        if (!ignore) setLocations(rows.filter(row => row.location_type === 'KITCHEN'));
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    const { range: chosen, locationId: location } = JSON.parse(key) as { range: RangeChoice; locationId: string };
    const span = rangeQuery(chosen);
    if ('error' in span) return undefined;
    let ignore = false;
    getSalesUsage({ ...span, location_id: location || undefined }).then(
      value => {
        if (!ignore) setLoad({ status: 'live', value });
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeUsageError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, token]);

  // Live: only while the range ends "now" (a past range never changes).
  const runsToNow = range.preset !== 'CUSTOM' || range.toDay >= karachiDayKey(new Date());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const refreshSoon = () => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setToken(value => value + 1);
    }, SALES_USAGE_REFRESH_MS);
  };
  useLiveRows('STOCK_POSITION', {
    onData: event => {
      if (!runsToNow || rangeError) return;
      const position = positionOf(event);
      if (!position) return;
      if (locationId ? position.location_id !== locationId : !locations.some(location => location.id === position.location_id)) return;
      refreshSoon();
    },
    onReset: () => {
      if (runsToNow && !rangeError) setToken(value => value + 1);
    },
  });

  let body: ReactNode;
  if (rangeError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading sales usage…" rows={4} />;
  else if (load.status === 'error') body = <ErrorState title="Couldn't load sales usage" message={load.message} onRetry={() => setToken(value => value + 1)} />;
  else if (load.value.locations.length === 0) {
    body = <EmptyState title="No sales in this range" message="Sales appear here when a department marks a line Ready and its department is linked to a stock location." />;
  } else {
    body = (
      <div className="flex flex-col gap-4">
        {load.value.locations.map(location => (
          <LocationUsage key={location.location_id} location={location} />
        ))}
        <p className="flex gap-1.5 text-xs text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>Each sale counts at the location it was deducted from, even if the department’s link changed later. Quantities in each item’s base unit.</span>
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro title="Sales usage" description="What sales took from each department location: Ready lines by kind and the stock items used." />
      <div className="flex flex-wrap items-end gap-3">
        <RangePicker value={range} onChange={setRange} error={rangeError} />
        <LocationFilter locations={locations} value={locationId} onChange={setLocationId} className="h-10 w-[240px]" />
      </div>
      {body}
    </div>
  );
}

const COUNT_LABELS: { key: keyof SalesUsageLocation['counts']; label: string }[] = [
  { key: 'deducted', label: 'Deducted' },
  { key: 'from_spare', label: 'From spare' },
  { key: 'no_recipe', label: 'No recipe' },
  { key: 'reversed', label: 'Taken back' },
];

function LocationUsage({ location }: { location: SalesUsageLocation }) {
  return (
    <section aria-label={location.location_name} className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-4 shadow-card" data-testid={`usage-${location.location_id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[16px] font-extrabold text-ink">{location.location_name}</h2>
        <p className="text-[13px] text-ink-secondary" data-testid={`usage-counts-${location.location_id}`}>
          {COUNT_LABELS.map((entry, index) => (
            <span key={entry.key}>
              {index > 0 ? ' · ' : ''}
              {entry.label} <strong className="tabular-nums text-ink">{location.counts[entry.key]}</strong>
            </span>
          ))}
        </p>
      </div>
      {location.items.length === 0 ? (
        <p className="text-[13px] text-ink-muted">No stock item was used.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[13px]" aria-label={`Items used at ${location.location_name}`}>
            <thead>
              <tr className="border-b border-line bg-canvas-sunken text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">
                <th className="px-3 py-2">Item</th>
                <th className="px-3 py-2 text-right">Sold</th>
                <th className="px-3 py-2 text-right">Taken back</th>
                <th className="px-3 py-2 text-right">Net</th>
              </tr>
            </thead>
            <tbody>
              {location.items.map(item => (
                <tr key={item.item_id} className="border-b border-line" data-testid={`usage-item-${location.location_id}-${item.item_id}`}>
                  <td className="px-3 py-2">
                    <span className="font-semibold text-ink">{item.item_name}</span>
                    <span className="ml-2 text-xs text-ink-muted">{item.item_code}</span>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <QuantityText value={item.sold} unit={item.base_uom} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <QuantityText value={item.reversed} unit={item.base_uom} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <QuantityText value={item.net} unit={item.base_uom} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
