import { Link } from 'react-router-dom';
import { COUNT_REASON_PATTERN } from '../counts/types';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, EmptyState, ErrorState, LoadingState, LoadMore, SearchField } from '../../../design-system/components';
import {
  ColumnsMenu,
  DataCell,
  DataGroupRow,
  DataRow,
  DataTable,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  useSlashFocus,
  useTableSettings,
  type ColumnDef,
} from '../../../design-system/data-table';
import { XIcon } from '../../../design-system/icons';
import { formatDateTime, formatDayGroupLabel, formatQuantity, formatTime, groupByKarachiDay, karachiDayKey, unitLabel } from '../../../lib/format';
import { isNewer, useLiveRows } from '../../../lib/live';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { positionOf } from '../live-positions';
import { listBalances, listMovementPage, type MovementQuery, type StockMovementRow } from '../api';
import { MovementTypeTag } from '../components/Tags';
import { describeStockError } from '../format';
import { locationPath } from '../locations-tree';
import { parseQuantity, toDecimalString } from '../quantity';
import type { MovementType, StockBalance, StockLocation } from '../types';
import { ItemNameCode, SignedQuantity } from './cells';
import { LocationFilter } from './LocationFilter';
import { MovementTypeFilter } from './MovementTypeFilter';

export interface ItemFilter {
  id: string;
  label: string;
}

interface MovementsViewProps {
  isWide: boolean;
  locations: StockLocation[];
  locationId: string;
  onLocationChange: (locationId: string) => void;
  item: ItemFilter | null;
  onClearItem: () => void;
  /** Item name / code search — a server filter, sent once typing pauses. */
  search: string;
  onSearchChange: (search: string) => void;
  /** '' = all types — a server filter. */
  movementType: MovementType | '';
  onMovementTypeChange: (type: MovementType | '') => void;
  /** "Now" for the Today / Yesterday day labels (tests pass a fixed time). */
  now?: Date | undefined;
}

/** Typing pause before the search is sent to the server. */
export const MOVEMENT_SEARCH_DEBOUNCE_MS = 300;

type BalanceState = { key: string; balances: StockBalance[] } | null;

export const MOVEMENTS_SCREEN_ID = 'stock-movements';

// Two stable column sets for one screen: with the History item chip the Item
// column is left out (G2), as before. Item and Quantity are required.
const TIME: ColumnDef = { id: 'time', label: 'Time', minWidth: 72, defaultWidth: 90 };
const ITEM: ColumnDef = { id: 'item', label: 'Item', required: true, minWidth: 180 };
const LOCATION: ColumnDef = { id: 'location', label: 'Location', minWidth: 140, defaultWidth: 200 };
const TYPE: ColumnDef = { id: 'type', label: 'Type', minWidth: 120, defaultWidth: 170 };
const QUANTITY: ColumnDef = { id: 'quantity', label: 'Quantity', required: true, minWidth: 110, defaultWidth: 150, align: 'right' };
const COLUMNS_WITH_ITEM: ColumnDef[] = [
  TIME,
  ITEM,
  LOCATION,
  TYPE,
  QUANTITY,
  { id: 'reason', label: 'Reason', minWidth: 160, defaultWidth: 300 },
];
const COLUMNS_FOR_ONE_ITEM: ColumnDef[] = [
  TIME,
  LOCATION,
  TYPE,
  QUANTITY,
  // No Item column: Reason takes the spare width.
  { id: 'reason', label: 'Reason', minWidth: 160 },
];

/** "Today · Wed 07 Oct 2026", "Yesterday · Tue 06 Oct 2026", "Mon 05 Oct 2026" (Figma R6). */
function dayLabel(key: string, label: string): string {
  if (label !== 'Today' && label !== 'Yesterday') return label;
  // A "now" far from the day always yields the weekday + date form.
  return `${label} · ${formatDayGroupLabel(key, new Date(0))}`;
}

/**
 * Figma R6 (UI-REFRESH-001) over G2 — movements, newest first (server order),
 * grouped by Asia/Karachi day. ADR-0021 (audit slice A1): the server pages the
 * ledger (100 rows a page, "Load more" appends the next page) and applies every
 * filter — location, History item, type and item search — so the whole ledger
 * is never loaded. Each row carries its item name, code and base unit and its
 * location name. "Balance now" (History of one item) reads that item's
 * balances only.
 */
export function MovementsView(props: MovementsViewProps) {
  const { isWide, locations, locationId, onLocationChange, item, onClearItem, search, movementType, now } = props;
  const itemId = item?.id ?? '';
  const appliedSearch = useDebouncedValue(search.trim(), MOVEMENT_SEARCH_DEBOUNCE_MS);
  const query: MovementQuery = {
    ...(itemId ? { item_id: itemId } : {}),
    ...(locationId ? { location_id: locationId } : {}),
    ...(movementType ? { movement_type: movementType } : {}),
    ...(appliedSearch ? { search: appliedSearch } : {}),
  };
  const key = JSON.stringify(query);
  const { state, loadMore, retry } = usePagedList<StockMovementRow>(
    key,
    cursor => listMovementPage(cursor ? { ...query, cursor } : query),
    describeStockError,
  );
  const settings = useTableSettings(MOVEMENTS_SCREEN_ID, item ? COLUMNS_FOR_ONE_ITEM : COLUMNS_WITH_ITEM);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef, { onClear: () => props.onSearchChange('') });

  // "Balance now" for the History item: its balances with the same location filter (one small read).
  const balanceKey = `${itemId}|${locationId}`;
  const [balanceState, setBalanceState] = useState<BalanceState>(null);
  useEffect(() => {
    if (!itemId) return;
    let ignore = false;
    listBalances({ item_id: itemId, ...(locationId ? { location_id: locationId } : {}) })
      .then(balances => {
        if (!ignore) setBalanceState({ key: `${itemId}|${locationId}`, balances });
      })
      .catch(() => {
        // Only the "Balance now" note is left out; the movements still show.
        if (!ignore) setBalanceState({ key: `${itemId}|${locationId}`, balances: [] });
      });
    return () => {
      ignore = true;
    };
  }, [itemId, locationId]);

  const byId = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);

  const balanceNow = useMemo(() => {
    if (!item || balanceState?.key !== balanceKey) return null;
    const rows = balanceState.balances;
    if (rows.length === 0) return null;
    let total = 0n;
    let places = 0;
    for (const row of rows) {
      const value = parseQuantity(row.quantity);
      if (value === null) return null;
      total += value;
      if (value !== 0n) places += 1;
    }
    return { text: `${formatQuantity(toDecimalString(total)).text} ${rows[0] ? unitLabel(rows[0].base_uom) : ''}`, places };
  }, [balanceState, balanceKey, item]);

  const locationName = (movement: StockMovementRow) => {
    const location = byId.get(movement.location_id);
    return location ? locationPath(location, byId) : movement.location_name;
  };

  const live = state.status === 'live' ? state : null;
  const shown = useMemo(() => (state.status === 'live' ? state.rows : []), [state]);

  /**
   * Live data (design 9, Stock ledger movements): rows are never pushed in
   * while the person reads (the list would jump). A change of a pair inside
   * the item / location filter with a ledger number above the newest row
   * shown counts as new; a bar "N new changes — Show" loads the newest page
   * head (one request). N counts changed item + location pairs, which is why
   * it says "changes", not "movements" (one save may write several movements
   * on a pair). A data_reset shows "New movements — Show".
   */
  const newest = useMemo(
    () => shown.reduce<string | undefined>((max, row) => (row.ledger_seq && isNewer(row.ledger_seq, max) ? row.ledger_seq : max), undefined),
    [shown],
  );
  const [fresh, setFresh] = useState<{ key: string; newest: string | undefined; seen: string[]; reset: boolean }>({ key: '', newest: undefined, seen: [], reset: false });
  const watch = useRef({ key, newest, itemId, locationId, live: live !== null });
  useLayoutEffect(() => {
    watch.current = { key, newest, itemId, locationId, live: live !== null };
  });
  const sameView = (current: typeof fresh) => current.key === watch.current.key && current.newest === watch.current.newest;
  useLiveRows('STOCK_POSITION', {
    onData: event => {
      const position = positionOf(event);
      const view = watch.current;
      if (!position || !view.live) return;
      if ((view.itemId && position.item_id !== view.itemId) || (view.locationId && position.location_id !== view.locationId)) return;
      if (!isNewer(position.ledger_seq, view.newest)) return;
      const change = `${position.item_id}:${position.location_id}`;
      setFresh(current => {
        const base = sameView(current) ? current : { key: view.key, newest: view.newest, seen: [], reset: false };
        return base.seen.includes(change) ? base : { ...base, seen: [...base.seen, change] };
      });
    },
    onReset: () => setFresh(current => ({ ...(sameView(current) ? current : { key: watch.current.key, newest: watch.current.newest, seen: [] }), reset: true })),
  });
  const freshCount = fresh.key === key && fresh.newest === newest ? fresh.seen.length : 0;
  const freshShown = live !== null && fresh.key === key && fresh.newest === newest && (freshCount > 0 || fresh.reset);
  const showFresh = () => {
    setFresh({ key: '', newest: undefined, seen: [], reset: false });
    retry();
  };
  const freshBar = freshShown ? (
    <div
      role="status"
      className={`flex items-center justify-between gap-3 border-b border-info-50 bg-info-50 px-4 py-2 text-[13px] font-medium text-info-700 ${isWide ? '' : 'rounded-control border'}`}
    >
      <span>{freshCount > 0 ? `${freshCount} new ${freshCount === 1 ? 'change' : 'changes'}` : 'New movements'}</span>
      <Button size="sm" variant="secondary" onClick={showFresh}>
        Show
      </Button>
    </div>
  ) : null;
  const filtered = appliedSearch !== '' || movementType !== '';
  const more = live?.nextCursor ? live.more : null;

  // "9 movements" (toolbar) — the footer uses the same number; "+" while more pages exist.
  const total = shown.length;
  const countText = `${total}${more ? '+' : ''} ${total === 1 && !more ? 'movement' : 'movements'}`;

  const filters = (
    <>
      <LocationFilter
        locations={locations}
        value={locationId}
        onChange={onLocationChange}
        className={isWide ? 'h-9 w-[220px]' : 'h-11 w-full'}
      />
      <SearchField
        ref={searchRef}
        label="Search item name or code"
        placeholder="Search item name or code"
        value={search}
        onChange={event => props.onSearchChange(event.target.value)}
        onClear={() => props.onSearchChange('')}
        {...(isWide ? { shortcutHint: '/' } : {})}
        className={isWide ? 'w-[280px] [&_input]:h-9' : 'min-w-0 flex-1'}
      />
      <MovementTypeFilter
        value={movementType}
        onChange={props.onMovementTypeChange}
        className={isWide ? 'h-9 w-[220px]' : 'h-11 w-full'}
      />
      {item ? (
        <span className="inline-flex h-9 max-w-full items-center gap-2 rounded-control border border-line-strong bg-canvas-sunken pl-2.5 pr-1.5 text-[13px]">
          <span className="text-ink-muted">Item:</span>
          <span className="truncate font-semibold text-ink">{item.label}</span>
          <button
            type="button"
            onClick={onClearItem}
            aria-label="Clear item filter"
            className="rounded-sm p-0.5 text-ink-secondary hover:bg-canvas-hover hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        </span>
      ) : null}
    </>
  );
  const balanceNowText = balanceNow ? (
    <p className="text-xs text-ink-secondary">
      Balance now: {balanceNow.text} ({balanceNow.places} {balanceNow.places === 1 ? 'location' : 'locations'})
    </p>
  ) : null;

  const toolbar = isWide ? (
    <DataTableToolbar
      // Figma R1 / R6: the ledger toolbar is 64px (14px padding); other screens use 60px.
      className="py-3.5!"
      start={filters}
      end={
        <>
          {balanceNowText}
          {live ? <ResultCount>{countText}</ResultCount> : null}
          <ColumnsMenu settings={settings} />
          <DensityToggle settings={settings} />
        </>
      }
    />
  ) : (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {filters}
      {balanceNowText}
    </div>
  );

  let body: ReactNode;
  if (state.status === 'error') {
    body = <ErrorState message={state.message} onRetry={retry} />;
  } else if (!live) {
    body = <LoadingState label="Loading movements…" />;
  } else if (shown.length === 0 && !filtered) {
    body = <EmptyState title="No movements yet" message="No stock movements for this filter yet." />;
  } else if (shown.length === 0) {
    body = (
      <p className="px-4 py-10 text-center text-[13px] text-ink-muted">
        {appliedSearch ? 'No movements match your search.' : 'No movements of this type.'}
      </p>
    );
  } else if (isWide) {
    const groups = groupByKarachiDay(shown, movement => movement.created_at, now);
    body = (
      <DataTable settings={settings} ariaLabel="Stock movements" maxHeight="calc(100vh - 360px)">
        {groups.map(group => (
          <MovementGroup
            key={group.key}
            label={dayLabel(group.key, group.label)}
            movements={group.rows}
            locationName={locationName}
            isVisible={settings.isVisible}
            density={settings.density}
          />
        ))}
      </DataTable>
    );
  } else {
    body = <MovementCards movements={shown} showItem={!item} locationName={locationName} />;
  }

  return (
    <div className={isWide ? '' : 'flex flex-col gap-3'}>
      {toolbar}
      {freshBar}
      {body}
      {more && shown.length > 0 ? <LoadMore noun="movements" state={more} onLoadMore={loadMore} /> : null}
      {live ? (
        // Figma R6 footer: one plain line, no icon. The G-2 API gap (no user /
        // GRN / TRF number) is recorded in CURRENT-HANDOFF instead.
        <p className={`text-xs text-ink-muted ${isWide ? 'border-t border-line px-4 py-3' : 'px-1'}`}>
          Showing {more ? `the newest ${total} movements` : countText}, newest first · quantities in each item’s base unit · times in
          Pakistan time (PKT)
        </p>
      ) : null}
    </div>
  );
}

function itemLabel(movement: StockMovementRow) {
  return `${movement.item_name} (${movement.item_code})`;
}

/**
 * RCP-1 / PRD-0 12.7, contract 20: the batch list opened at the batch's
 * kitchen and day (a batch's business_date is the Karachi date of its
 * movement, migration 202612160030), the batch marked.
 */
function batchLink(movement: Pick<StockMovementRow, 'location_id' | 'created_at'>, batchNumber: string): string {
  const day = karachiDayKey(movement.created_at);
  const params = new URLSearchParams({ kitchen: movement.location_id, date: day, batch: batchNumber });
  return `/stock/production?${params.toString()}`;
}

function Reason({ movement }: { movement: StockMovementRow }) {
  const { reason, batch_number: batchNumber, wastage_number: wastageNumber, return_number: returnNumber } = movement;
  // RCP-1 / PRD-0 12.7: a batch movement names its batch ("PB-000123").
  if (batchNumber) {
    return (
      <Link to={batchLink(movement, batchNumber)} title="Open the batch" className="font-medium text-ink underline-offset-2 hover:underline">
        {batchNumber}
      </Link>
    );
  }
  // Mahir 5.5: a wastage movement names its entry ("WST-000001").
  if (wastageNumber) return <span className="font-medium text-ink">{wastageNumber}</span>;
  // Mahir 4.3: a purchase return movement names its return ("RT-000001").
  if (returnNumber) return <span className="font-medium text-ink">{returnNumber}</span>;
  // Mahir 4.6: an adjustment row names its document ("ADJ-000031") beside the reason.
  const { adjustment } = movement;
  if (adjustment) {
    const text = reason ?? (adjustment.note ? `${adjustment.reason_name}: ${adjustment.note}` : adjustment.reason_name);
    return (
      <span title={`${adjustment.number} · ${text}`}>
        <span className="font-medium text-ink">{adjustment.number}</span> <span className="text-ink-muted">{text}</span>
      </span>
    );
  }
  if (!reason) return <span className="text-ink-muted">—</span>;
  // ADR-0019 D-04 (design 4, Stock ledger): a count adjustment links to its count.
  const count = COUNT_REASON_PATTERN.exec(reason);
  if (count) {
    return (
      <Link to={`/stock/counts?q=${encodeURIComponent(count[1]!)}`} title="Open the stock count" className="font-medium text-ink underline-offset-2 hover:underline">
        {reason}
      </Link>
    );
  }
  return <span title={reason} className="text-ink-muted">{reason}</span>;
}

interface MovementGroupProps {
  label: string;
  movements: StockMovementRow[];
  locationName: (movement: StockMovementRow) => string;
  isVisible: (id: string) => boolean;
  density: 'comfortable' | 'compact';
}

function MovementGroup({ label, movements, locationName, isVisible, density }: MovementGroupProps) {
  return (
    <>
      <DataGroupRow data-testid="movement-day">
        <span className="text-[12.5px] font-bold text-ink-secondary">{label}</span>
      </DataGroupRow>
      {movements.map(movement => {
        return (
          <DataRow key={movement.id}>
            {isVisible('time') ? (
              <DataCell className="font-medium text-ink-muted tabular-nums" title={formatDateTime(movement.created_at)}>
                {formatTime(movement.created_at)}
              </DataCell>
            ) : null}
            {isVisible('item') ? (
              <DataCell>
                <ItemNameCode name={movement.item_name} code={movement.item_code} density={density} large />
              </DataCell>
            ) : null}
            {isVisible('location') ? (
              <DataCell className="text-[13.5px]! font-medium text-ink-secondary">{locationName(movement)}</DataCell>
            ) : null}
            {isVisible('type') ? (
              <DataCell>
                <MovementTypeTag type={movement.movement_type} />
              </DataCell>
            ) : null}
            {isVisible('quantity') ? (
              <DataCell numeric>
                <SignedQuantity value={movement.quantity_delta} unit={movement.base_uom} />
              </DataCell>
            ) : null}
            {isVisible('reason') ? (
              <DataCell>
                <Reason movement={movement} />
              </DataCell>
            ) : null}
          </DataRow>
        );
      })}
    </>
  );
}

interface CardsProps {
  movements: StockMovementRow[];
  showItem: boolean;
  locationName: (movement: StockMovementRow) => string;
}

/** Mobile (< 768 px): cards as before (G7), restyled with tokens. */
function MovementCards({ movements, showItem, locationName }: CardsProps) {
  return (
    <ul className="flex flex-col gap-2">
      {movements.map(movement => {
        return (
          <li key={movement.id} className="flex flex-col gap-1.5 rounded-card border border-line bg-canvas px-4 py-3 shadow-card">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-ink-secondary">{formatDateTime(movement.created_at)}</span>
              <MovementTypeTag type={movement.movement_type} />
            </div>
            {showItem ? <span className="text-[15px] font-semibold text-ink">{itemLabel(movement)}</span> : null}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] text-ink">{locationName(movement)}</span>
              <SignedQuantity value={movement.quantity_delta} unit={movement.base_uom} />
            </div>
            {movement.reason || movement.batch_number || movement.wastage_number || movement.return_number ? (
              <p className="break-words text-[13px] text-ink-secondary">
                <Reason movement={movement} />
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

