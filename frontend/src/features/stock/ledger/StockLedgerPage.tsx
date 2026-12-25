import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  SummaryTiles,
  useToast,
  type SummaryTile,
} from '../../../design-system/components';
import { formatQuantity, formatSignedQuantity, plural, unitLabel } from '../../../lib/format';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { isNewer, useLiveRows, VersionMemo } from '../../../lib/live';
import { useMediaQuery } from '../../../lib/use-media-query';
import { pairKey, positionOf, type StockPosition } from '../live-positions';
import { countTransfersInTransit, listBalances, listLocations } from '../api';
import { describeStockError } from '../format';
import { locationPath } from '../locations-tree';
import { isPositiveQuantity, isZeroQuantity } from '../quantity';
import {
  LOCATION_TYPES,
  LOCATION_TYPE_LABELS,
  type MovementType,
  type StockBalance,
  type StockLocation,
} from '../types';
import { DIRECTION_TEXT, quantityText } from '../adjustments/messages';
import type { AdjustmentDocument } from '../adjustments/types';
import { AdjustStockDialog } from './AdjustStockDialog';
import { BalancesView, type BalancesState } from './BalancesView';
import { MovementsView, type ItemFilter } from './MovementsView';
import { OpeningStockDialog, type OpeningSaved } from './OpeningStockDialog';

type Tab = 'balances' | 'movements';

const TABS: { key: Tab; label: string }[] = [
  { key: 'balances', label: 'Balances' },
  { key: 'movements', label: 'Movements' },
];

const INTRO: Record<Tab, { title: string; description: string }> = {
  balances: {
    title: 'Balances by location',
    description: 'Current quantity of every item at every store, kitchen and freezer. Quantity only — no value or cost.',
  },
  movements: {
    title: 'Stock movements',
    description:
      'Every opening, receipt, transfer and adjustment, newest first. Entries are permanent — a mistake is corrected with a new adjustment.',
  },
};

type LocationsState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; locations: StockLocation[] };
type TransfersState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'live'; count: number }
  /** No transfer.view: the tile is left out and nothing is requested. */
  | { status: 'not-allowed' };

interface StockLedgerPageProps {
  /** "Now" for the Movements day labels (Today / Yesterday); tests pass a fixed time. */
  now?: Date | undefined;
}

/**
 * Stock Ledger screen (UI-STOCK-001 G1–G7, Direction A refresh UI-REFRESH-001). ADR-0015: needs `stock.view`;
 * Opening stock needs `stock.opening`, Adjust needs `stock.adjust`.
 */
export function StockLedgerPage({ now }: StockLedgerPageProps = {}) {
  const can = useCan();
  if (!can('stock.view')) {
    return <NoAccessState title="You don't have access to the Stock Ledger" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return (
    <StockLedgerContent
      now={now}
      canOpening={can('stock.opening')}
      canAdjust={can('stock.adjust')}
      canViewTransfers={can('transfer.view')}
    />
  );
}

/** "1 store · 1 kitchen · 2 freezers" — active locations by type; types with none are left out. */
function locationTypesNote(active: StockLocation[]): string {
  const parts = LOCATION_TYPES.map(type => {
    const count = active.filter(location => location.location_type === type).length;
    const label = LOCATION_TYPE_LABELS[type].toLowerCase();
    return count > 0 ? plural(count, label, `${label}s`) : null;
  }).filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'none active yet';
}

/**
 * Summary tiles — only numbers the existing APIs give:
 * - Items in stock: distinct items with at least one balance above zero in the
 *   loaded balances (the Balances location filter applies; search does not).
 * - Locations: active locations of the branch, by type.
 * - Zero balances: balance rows equal to zero in the loaded balances.
 * - Transfers in transit: transfers with status SENT (`GET /transfers?status=SENT`).
 */
function buildTiles(balances: BalancesState, locations: StockLocation[], hideZero: boolean, transfers: TransfersState): SummaryTile[] {
  const live = balances.status === 'live' ? balances.balances : null;
  const positive = live ? live.filter(balance => isPositiveQuantity(balance.quantity)) : [];
  const itemCount = new Set(positive.map(balance => balance.item_id)).size;
  const placeCount = new Set(positive.map(balance => balance.location_id)).size;
  const zeroCount = live ? live.filter(balance => isZeroQuantity(balance.quantity)).length : 0;
  const active = locations.filter(location => location.active);

  let itemsNote = '';
  if (live) {
    if (itemCount > 0) itemsNote = `across ${plural(placeCount, 'location', 'locations')}`;
    else itemsNote = live.length === 0 ? 'no opening stock yet' : 'every balance is zero';
  }

  const tiles: SummaryTile[] = [
    { id: 'items', label: 'Items in stock', value: live ? itemCount : '—', note: itemsNote },
    { id: 'locations', label: 'Locations', value: active.length, note: locationTypesNote(active) },
    {
      id: 'zero',
      label: 'Zero balances',
      value: live ? zeroCount : '—',
      tone: 'neutral',
      note: live ? (hideZero ? 'hidden by filter' : 'shown in the list') : '',
    },
    {
      id: 'transit',
      label: 'Transfers in transit',
      // Phase 2F: the count opens the Stock Transfers screen (only shown with transfer.view).
      value:
        transfers.status === 'live' ? (
          <Link
            to="/transfers"
            title="Open Stock Transfers"
            className="rounded-control hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          >
            {transfers.count}
          </Link>
        ) : (
          '—'
        ),
      tone: transfers.status === 'live' ? 'info' : 'neutral',
      note: transfers.status === 'error' ? 'Could not load transfers' : 'not counted until received',
    },
  ];
  return transfers.status === 'not-allowed' ? tiles.filter(tile => tile.id !== 'transit') : tiles;
}

function StockLedgerContent({
  now,
  canOpening,
  canAdjust,
  canViewTransfers,
}: {
  now: Date | undefined;
  canOpening: boolean;
  canAdjust: boolean;
  canViewTransfers: boolean;
}) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const toast = useToast();
  const tabsId = useId();
  const [locationsState, setLocationsState] = useState<LocationsState>({ status: 'loading' });
  const [locationsToken, setLocationsToken] = useState(0);
  const [balancesState, setBalancesState] = useState<BalancesState>({ status: 'loading' });
  const [balancesRetry, setBalancesRetry] = useState(0);
  const [transfers, setTransfers] = useState<TransfersState>(
    canViewTransfers ? { status: 'loading' } : { status: 'not-allowed' },
  );
  const [tab, setTab] = useState<Tab>('balances');
  const [balanceLocation, setBalanceLocation] = useState('');
  const [search, setSearch] = useState('');
  const [hideZero, setHideZero] = useState(true);
  const [movementLocation, setMovementLocation] = useState('');
  const [movementItem, setMovementItem] = useState<ItemFilter | null>(null);
  // Movements tab: item search + type filter (browser-side, Figma R6).
  const [movementSearch, setMovementSearch] = useState('');
  const [movementType, setMovementType] = useState<MovementType | ''>('');
  const [adjusting, setAdjusting] = useState<StockBalance | null>(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    let ignore = false;
    async function load() {
      setLocationsState({ status: 'loading' });
      try {
        const locations = await listLocations();
        if (!ignore) setLocationsState({ status: 'live', locations });
      } catch (error) {
        if (!ignore) setLocationsState({ status: 'error', message: describeStockError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [locationsToken]);

  // Balances are read here (not in the Balances tab) because the summary tiles use them on both tabs.
  useEffect(() => {
    let ignore = false;
    async function load() {
      // A reload of the same filter keeps the current rows on screen until the
      // new ones arrive; a different location filter shows the loading state.
      setBalancesState(current =>
        current.status === 'live' && current.locationId === balanceLocation ? current : { status: 'loading' },
      );
      try {
        const balances = await listBalances(balanceLocation ? { location_id: balanceLocation } : {});
        if (!ignore) setBalancesState({ status: 'live', balances: sortBalances(balances), locationId: balanceLocation });
      } catch (error) {
        if (!ignore) setBalancesState({ status: 'error', message: describeStockError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [balanceLocation, balancesRetry]);

  // Transfers in transit (tile only). A failure shows "—" and never blocks the page.
  // Only requested with transfer.view (ADR-0015); otherwise the tile is left out.
  useEffect(() => {
    if (!canViewTransfers) return;
    let ignore = false;
    async function load() {
      try {
        const count = await countTransfersInTransit();
        if (!ignore) setTransfers({ status: 'live', count });
      } catch {
        if (!ignore) setTransfers({ status: 'error' });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [canViewTransfers]);

  const locations = useMemo(() => (locationsState.status === 'live' ? locationsState.locations : []), [locationsState]);
  const byId = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);
  const labelFor = (balance: StockBalance) => {
    const location = byId.get(balance.location_id);
    return location ? locationPath(location, byId) : balance.location_name;
  };

  // The approved G2 frame (115:11417) shows History as the item across all
  // locations ("All locations", "Balance now … (2 locations)"); the location
  // select stays available to narrow it to one location.
  // Stable (only state setters): the memoised balance rows keep it between renders.
  const openHistory = useCallback((balance: StockBalance) => {
    setMovementItem({ id: balance.item_id, label: `${balance.item_name} (${balance.item_code})` });
    setMovementLocation('');
    setMovementSearch('');
    setMovementType('');
    setTab('movements');
  }, []);

  /**
   * ADR-0021 D-01.1: a save changes only its own balance row — to the balance
   * the server read right after the save (`balance_after`, which includes
   * movements by other users meanwhile), never "old + delta" and never by
   * reading the balances list again. (The Movements tab reads its first page
   * again whenever it is opened.)
   */
  function patchBalance(itemId: string, locationId: string, balanceAfter: string, create: () => StockBalance) {
    setBalancesState(current => {
      if (current.status !== 'live') return current;
      if (current.locationId && current.locationId !== locationId) return current;
      const index = current.balances.findIndex(row => row.item_id === itemId && row.location_id === locationId);
      if (index === -1) return { ...current, balances: sortBalances([...current.balances, { ...create(), quantity: balanceAfter }]) };
      const balances = current.balances.slice();
      balances[index] = { ...current.balances[index]!, quantity: balanceAfter };
      return { ...current, balances };
    });
  }

  /**
   * Live data (design 9, L2): another person's change of a pair patches its
   * balance row in place (quantity and version). A pair the screen does not
   * show yet, inside the location filter, is read on its own (one row) and put
   * at its place. Not newer than what is shown: dropped. data_reset: the
   * balances are read again with the current filter.
   */
  const [positions] = useState(() => new VersionMemo());
  const balancesRef = useRef(balancesState);
  useLayoutEffect(() => {
    balancesRef.current = balancesState;
  });
  function applyPosition(position: StockPosition) {
    const current = balancesRef.current;
    if (current.status !== 'live' || (current.locationId && current.locationId !== position.location_id)) return;
    const key = pairKey(position.item_id, position.location_id);
    const shown = current.balances.find(row => row.item_id === position.item_id && row.location_id === position.location_id);
    if (!positions.accept(key, position.live_version, shown?.live_version)) return;
    if (shown) {
      setBalancesState(state => {
        if (state.status !== 'live') return state;
        const balances = state.balances.map(row =>
          row.item_id === position.item_id && row.location_id === position.location_id && isNewer(position.live_version, row.live_version)
            ? { ...row, quantity: position.quantity, live_version: position.live_version }
            : row,
        );
        return { ...state, balances };
      });
      return;
    }
    listBalances({ item_id: position.item_id, location_id: position.location_id })
      .then(([row]) => {
        if (!row) return;
        setBalancesState(state => {
          if (state.status !== 'live' || (state.locationId && state.locationId !== row.location_id)) return state;
          const index = state.balances.findIndex(entry => entry.item_id === row.item_id && entry.location_id === row.location_id);
          if (index >= 0) {
            if (!isNewer(row.live_version, state.balances[index]!.live_version)) return state;
            const balances = state.balances.slice();
            balances[index] = row;
            return { ...state, balances };
          }
          return { ...state, balances: sortBalances([...state.balances, row]) };
        });
      })
      .catch(() => undefined);
  }
  useLiveRows('STOCK_POSITION', {
    onData: event => {
      const position = positionOf(event);
      if (position) applyPosition(position);
    },
    onReset: () => setBalancesRetry(token => token + 1),
  });

  /** Mahir 4.6: the dialog's save made a one-line document; only a POSTED one changed the stock (D-4: another login's waits). */
  function handleSaved(balance: StockBalance, document: AdjustmentDocument) {
    setAdjusting(null);
    if (document.status !== 'POSTED') {
      toast.success({ title: `${document.number} likh diya`, detail: `${balance.item_name} · ${labelFor(balance)} · Owner ya Manager ki OK ke baad stock badlega.` });
      return;
    }
    const line = document.lines[0];
    const unit = unitLabel(balance.base_uom);
    // The new balance is the server's (balance_after), so a change by someone else meanwhile is included.
    const after = line?.balance_after ?? null;
    if (after !== null) patchBalance(balance.item_id, balance.location_id, after, () => balance);
    const change = after !== null ? `${formatQuantity(balance.quantity).text} → ${formatQuantity(after).text} ${unit}` : line ? `${DIRECTION_TEXT[line.direction]} ${quantityText(line)}` : '';
    toast.success({ title: 'Adjustment saved', detail: `${document.number} · ${balance.item_name} · ${labelFor(balance)}${change ? ` · ${change}` : ''}` });
  }

  function handleOpeningSaved({ movement, item, locationLabel }: OpeningSaved) {
    setOpening(false);
    patchBalance(item.id, movement.location_id, movement.balance_after, () => ({
      item_id: item.id,
      item_code: item.item_code,
      item_name: item.item_name,
      base_uom: item.base_uom,
      location_id: movement.location_id,
      location_name: byId.get(movement.location_id)?.name ?? locationLabel,
      quantity: movement.quantity_delta,
    }));
    toast.success({
      title: 'Opening stock saved',
      detail: `${item.item_name} · ${locationLabel} · ${formatSignedQuantity(movement.quantity_delta).text} ${unitLabel(item.base_uom)}`,
    });
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: Tab = tab === 'balances' ? 'movements' : 'balances';
    setTab(next);
    document.getElementById(`${tabsId}-${next}-tab`)?.focus();
  }

  const intro = INTRO[tab];
  const ready = locationsState.status === 'live';

  // G4: Opening stock uses the item list/search endpoint (D-1); not shown on mobile (G7).
  const openingStock =
    isWide && ready && canOpening ? (
      <Button onClick={() => setOpening(true)} className="font-semibold">
        Opening stock
      </Button>
    ) : null;

  const header = <PageIntro title={intro.title} description={intro.description} actions={openingStock} />;

  if (locationsState.status === 'loading') {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <div className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : ''}>
          <LoadingState label="Loading stock ledger…" />
        </div>
      </div>
    );
  }
  if (locationsState.status === 'error') {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <div className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : ''}>
          <ErrorState message={locationsState.message} onRetry={() => setLocationsToken(token => token + 1)} />
        </div>
      </div>
    );
  }

  const tabList = (
    <div
      role="tablist"
      aria-label="Stock ledger"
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

  const panel =
    tab === 'balances' ? (
      <BalancesView
        isWide={isWide}
        locations={locations}
        locationId={balanceLocation}
        onLocationChange={setBalanceLocation}
        search={search}
        onSearchChange={setSearch}
        hideZero={hideZero}
        onHideZeroChange={setHideZero}
        state={balancesState}
        onRetry={() => setBalancesRetry(token => token + 1)}
        onAddOpening={isWide && canOpening ? () => setOpening(true) : undefined}
        onHistory={openHistory}
        onAdjust={canAdjust ? setAdjusting : undefined}
      />
    ) : (
      <MovementsView
        isWide={isWide}
        locations={locations}
        locationId={movementLocation}
        onLocationChange={setMovementLocation}
        item={movementItem}
        onClearItem={() => setMovementItem(null)}
        search={movementSearch}
        onSearchChange={setMovementSearch}
        movementType={movementType}
        onMovementTypeChange={setMovementType}
        now={now}
      />
    );

  return (
    <div className="flex flex-col gap-5">
      {header}
      <SummaryTiles ariaLabel="Stock summary" tiles={buildTiles(balancesState, locations, hideZero, transfers)} />
      <section
        aria-label="Stock ledger"
        className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}
      >
        {tabList}
        <div id={`${tabsId}-${tab}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}-tab`}>
          {panel}
        </div>
      </section>
      {adjusting ? (
        <AdjustStockDialog
          balance={adjusting}
          locationLabel={labelFor(adjusting)}
          onSaved={document => handleSaved(adjusting, document)}
          onClose={() => setAdjusting(null)}
        />
      ) : null}
      {opening ? (
        <OpeningStockDialog locations={locations} onSaved={handleOpeningSaved} onClose={() => setOpening(false)} />
      ) : null}
    </div>
  );
}

/**
 * One order for loaded and locally added balance rows: location name, then
 * item name, with the same comparator as the location and catalogue lists
 * (`byName`), so a saved row lands where a reload would put it.
 */
function sortBalances(balances: StockBalance[]): StockBalance[] {
  const compare = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });
  return [...balances].sort((a, b) => compare(a.location_name, b.location_name) || compare(a.item_name, b.item_name));
}
