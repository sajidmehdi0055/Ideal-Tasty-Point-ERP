import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Checkbox,
  SearchField,
  LoadingState,
  ErrorState,
  EmptyState,
  NoAccessState,
  PageIntro,
  SummaryTiles,
  getButtonClassName,
  type SummaryTile,
} from '../../design-system/components';
import {
  ColumnsMenu,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  TruncationBanner,
  useSlashFocus,
  useTableSettings,
} from '../../design-system/data-table';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { ApiError } from '../../lib/api-client';
import { ToolbarSelect } from '../stock/components/ToolbarSelect';
import { formatQuantity } from '../../lib/format';
import { listItemCategories } from '../catalog-settings/categories/api';
import type { ItemCategory } from '../catalog-settings/categories/types';
import { byName } from '../catalog-settings/shared';
import { listItems, useItemLevelsRefresh } from './api';
import { forgetItemList, heldItemList, holdItemList } from './list-store';
import { itemColumns, ItemTable, type ItemColumnAccess } from './components/ItemTable';
import { hasNoPrice } from './components/PricesLevelsTab';
import { NEEDS_REORDER, type Item, type ItemValueSummary, type PrimaryItemType } from './types';

/** Mahir 4.1 filter pills (client-side on the loaded list). */
type LevelFilter = 'all' | 'reorder' | 'no_price';

type Status = 'loading' | 'live' | 'error' | 'forbidden';

/** Wait this long after the last keystroke before asking the backend to search. */
export const ITEM_SEARCH_DEBOUNCE_MS = 300;
/** Backend limit for `search` (INV-ITEM-LIST-001). */
const ITEM_SEARCH_MAX_LENGTH = 100;

/**
 * Short lowercase type names for the "Primary types in use" tile note, in the
 * order the approved frame shows them (Figma 132:13622: "raw · direct ·
 * finished"). Display only — the stored types and badge labels are unchanged.
 */
const TILE_TYPE_NOTE: Record<PrimaryItemType, string> = {
  RAW_MATERIAL: 'raw',
  WIP_SEMI_FINISHED: 'semi-finished',
  DIRECT_PURCHASE_SALE: 'direct',
  FINISHED_SELLING_PRODUCT: 'finished',
};
const TILE_TYPE_ORDER: readonly PrimaryItemType[] = [
  'RAW_MATERIAL',
  'WIP_SEMI_FINISHED',
  'DIRECT_PURCHASE_SALE',
  'FINISHED_SELLING_PRODUCT',
];

/**
 * Summary tiles are counted from the branch's full item list, so they are only
 * shown when the last unsearched load was complete (not X-Result-Truncated).
 * A capped list would make every count wrong, so no tiles beat misleading ones.
 */
function buildTiles(items: Item[]): SummaryTile[] {
  const active = items.filter(item => item.active).length;
  const typesInUse = TILE_TYPE_ORDER.filter(type => items.some(item => item.primary_item_type === type));
  return [
    { id: 'total', label: 'Total items', value: items.length, note: 'in this branch' },
    { id: 'active', label: 'Active', value: active, note: 'can be bought and moved' },
    { id: 'inactive', label: 'Inactive', value: items.length - active, note: 'hidden from pickers', tone: 'neutral' },
    {
      id: 'types',
      label: 'Primary types in use',
      value: typesInUse.length,
      note: typesInUse.length ? typesInUse.map(type => TILE_TYPE_NOTE[type]).join(' · ') : 'none yet',
    },
  ];
}

/**
 * Mahir 4.1 KPI cards (owner-approved Phase 4 design): stock value and items
 * without a price come from `X-Item-Value-Summary` (item.cost.view only);
 * "Below reorder" counts the complete branch list's OUT / LOW / REORDER items.
 */
function buildStockTiles(items: Item[] | null, summary: ItemValueSummary | null): SummaryTile[] {
  const tiles: SummaryTile[] = [];
  if (summary) {
    const value = formatQuantity(summary.total_stock_value);
    tiles.push({ id: 'stock_value', label: 'Stock value', value: `Rs ${value.text}`, note: 'store and kitchens · items below zero left out' });
  }
  if (items) {
    const below = items.filter(item => item.levels && NEEDS_REORDER.includes(item.levels.status)).length;
    tiles.push({ id: 'below_reorder', label: 'Below reorder', value: below, note: 'on the Reorder list' });
  }
  if (summary) {
    tiles.push({ id: 'no_price', label: 'No price', value: summary.items_without_price, note: 'only active items', tone: 'neutral' });
  }
  return tiles;
}

/** Item Master list. Needs `item.view`; New item needs `item.create`, row Edit needs `item.edit` (ADR-0015). */
export function ItemListPage() {
  const can = useCan();
  if (!can('item.view')) {
    return <NoAccessState title="You don't have access to Item Master" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  // Mahir 4.1 (D-8 / D-9): stock columns need stock.view, prices purchase.view, cost item.cost.view.
  const access: ItemColumnAccess = {
    levels: can('stock.view'),
    rates: can('stock.view') && can('purchase.view'),
    cost: can('stock.view') && can('item.cost.view'),
  };
  return <ItemListContent canCreate={can('item.create')} canEdit={can('item.edit')} access={access} />;
}

function ItemListContent({ canCreate, canEdit, access }: { canCreate: boolean; canEdit: boolean; access: ItemColumnAccess }) {
  // ADR-0021 (E): the session's last list (with a save patched in) is shown at once and read again behind it.
  const [held] = useState(() => heldItemList());
  const [items, setItems] = useState<Item[]>(held?.items ?? []);
  const [status, setStatus] = useState<Status>(held ? 'live' : 'loading');
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  // Figma 132:13622: "Show inactive" starts unticked. Applied in the browser to
  // the loaded list, so the summary tiles keep counting every item.
  const [showInactive, setShowInactive] = useState(false);
  // The search runs on the backend (name or code, branch-scoped), so items
  // beyond the list cap are still findable; this is the debounced term sent.
  const [appliedSearch, setAppliedSearch] = useState('');
  const [truncated, setTruncated] = useState(held?.truncated ?? false);
  const [reloadToken, setReloadToken] = useState(0);
  // Last complete, unsearched list — the only source the summary tiles use.
  const [branchItems, setBranchItems] = useState<Item[] | null>(held && !held.truncated ? held.items : null);
  const shownHeld = useRef(held !== null);
  // Mahir 4.1: category filter (server), level pills (on the loaded list), value summary header.
  const [categoryId, setCategoryId] = useState('');
  const [categories, setCategories] = useState<ItemCategory[]>([]);
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all');
  const [valueSummary, setValueSummary] = useState<ItemValueSummary | null>(null);
  const withLevels = access.levels;

  const { levels: seeLevels, rates: seeRates, cost: seeCost } = access;
  const columns = useMemo(() => itemColumns({ levels: seeLevels, rates: seeRates, cost: seeCost }), [seeLevels, seeRates, seeCost]);
  const settings = useTableSettings('items', columns);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    const term = search.trim();
    if (term === appliedSearch) return;
    const timer = window.setTimeout(() => setAppliedSearch(term), ITEM_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search, appliedSearch]);

  useEffect(() => {
    let ignore = false;
    listItemCategories()
      .then(list => {
        if (!ignore) setCategories(list);
      })
      .catch(() => {
        // Without the list the filter is simply not offered; the items still load.
        if (!ignore) setCategories([]);
      });
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    let ignore = false;

    async function load() {
      // The held list stays on screen while the first read runs behind it.
      const behindHeld = shownHeld.current && !appliedSearch && !categoryId;
      shownHeld.current = false;
      if (!behindHeld) setStatus('loading');
      setError('');
      try {
        const result = await listItems({
          ...(appliedSearch ? { search: appliedSearch } : {}),
          ...(categoryId ? { category_id: categoryId } : {}),
          ...(withLevels ? { levels: true } : {}),
        });
        if (ignore) return;
        setItems(result.items);
        setTruncated(result.truncated);
        setValueSummary(result.valueSummary ?? null);
        if (!appliedSearch && !categoryId) {
          setBranchItems(result.truncated ? null : result.items);
          holdItemList(result.items, result.truncated);
        }
        setStatus('live');
      } catch (err) {
        if (ignore) return;
        // No local fallback: a failed read is shown as an error with Try again,
        // never replaced by cached or partial data. The rows read before are
        // dropped from the screen; on 401 / 403 (signed out, or the permission
        // was taken away) the session copy is dropped too, so it is never shown
        // again before a successful read (security review 2026-12-10).
        setItems([]);
        setTruncated(false);
        setValueSummary(null);
        if (!appliedSearch && !categoryId) setBranchItems(null);
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) forgetItemList();
        if (err instanceof ApiError && err.status === 403) {
          // The list endpoint is OWNER/MANAGER only (INV-11); retrying cannot help.
          setStatus('forbidden');
          return;
        }
        setError(err instanceof ApiError ? err.message : 'Something went wrong.');
        setStatus('error');
      }
    }

    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken, appliedSearch, categoryId, withLevels]);

  // Contract 7.1: a stock change of an item on screen reads that item again (levels, avg cost).
  useItemLevelsRefresh({
    enabled: withLevels && status === 'live',
    isShown: itemId => items.some(item => item.id === itemId),
    onItem: fresh => {
      const patch = (list: Item[]) => list.map(item => (item.id === fresh.id ? fresh : item));
      setItems(patch);
      setBranchItems(current => (current ? patch(current) : current));
    },
    onReset: () => setReloadToken(token => token + 1),
  });

  const tiles = useMemo(() => (branchItems ? buildTiles(branchItems) : null), [branchItems]);
  const stockTiles = useMemo(
    () => (withLevels ? buildStockTiles(categoryId || appliedSearch ? null : branchItems, valueSummary) : []),
    [withLevels, branchItems, valueSummary, categoryId, appliedSearch],
  );
  const shownItems = useMemo(() => {
    let list = showInactive ? items : items.filter(item => item.active);
    if (levelFilter === 'reorder') list = list.filter(item => item.levels && NEEDS_REORDER.includes(item.levels.status));
    if (levelFilter === 'no_price') list = list.filter(item => item.levels && hasNoPrice(item.levels));
    return list;
  }, [items, showInactive, levelFilter]);

  const newItemLink = (size: 'sm' | 'md') => (
    <Link to="/items/new" className={getButtonClassName({ variant: 'primary', size })}>
      New item
    </Link>
  );

  const intro = (
    <PageIntro
      title="All items"
      description="Every item the restaurant buys, makes or sells. Item code is given by the system and never changes."
      actions={canCreate && status !== 'forbidden' ? newItemLink('md') : undefined}
    />
  );

  if (status === 'forbidden') {
    return (
      <div className="flex flex-col gap-5">
        {intro}
        <NoAccessState who="" message={NO_PERMISSION_MESSAGE} />
      </div>
    );
  }

  const plural = (count: number) => `${count} ${count === 1 ? 'item' : 'items'}`;
  let countText = plural(shownItems.length);
  if (truncated) {
    countText =
      shownItems.length === items.length
        ? `First ${items.length} items`
        : `${shownItems.length} of the first ${items.length} items`;
  }
  // Figma footer: "Showing 8 of 124 · sorted by name · …". X = rows listed, Y =
  // items loaded for this search (inactive ones included). The API orders by
  // item name, then code (pg-item-repository).
  const footerText = [
    `Showing ${shownItems.length} of ${truncated ? 'the first ' : ''}${items.length}`,
    'sorted by name',
    'base unit is set once and used for every stock quantity',
  ].join(' · ');

  return (
    <div className="flex flex-col gap-5">
      {intro}

      {tiles ? <SummaryTiles tiles={tiles} ariaLabel="Item summary" /> : null}
      {stockTiles.length > 0 && status === 'live' ? <SummaryTiles tiles={stockTiles} ariaLabel="Stock summary" /> : null}

      <div className="rounded-card border border-line bg-canvas shadow-card">
        <DataTableToolbar
          start={
            <>
              <SearchField
                ref={searchRef}
                shortcutHint="/"
                label="Search items by name or code"
                placeholder="Search item name or code"
                value={search}
                onChange={event => setSearch(event.target.value)}
                onClear={() => setSearch('')}
                maxLength={ITEM_SEARCH_MAX_LENGTH}
                className="w-full max-w-[280px] [&_input]:h-9"
              />
              {categories.length > 0 ? (
                <ToolbarSelect
                  label="Filter by category"
                  options={[
                    { value: '', label: 'All categories' },
                    ...[...categories]
                      .sort(byName)
                      .map(category => ({ value: category.id, label: category.active ? category.name : `${category.name} (inactive)` })),
                  ]}
                  value={categoryId}
                  onChange={setCategoryId}
                  className="w-[180px]"
                />
              ) : null}
              {withLevels ? (
                <div role="group" aria-label="Show items" className="flex gap-1.5">
                  {(
                    [
                      ['all', 'All'],
                      ['reorder', 'Below reorder'],
                      ...(access.cost ? ([['no_price', 'No price']] as const) : []),
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={levelFilter === key}
                      onClick={() => setLevelFilter(key)}
                      className={`h-8 rounded-full border px-3 text-[12.5px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                        levelFilter === key
                          ? 'border-action bg-primary-50 text-action'
                          : 'border-line-strong text-ink-secondary hover:bg-canvas-hover'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
              <Checkbox label="Show inactive" checked={showInactive} onChange={setShowInactive} />
            </>
          }
          end={
            <>
              {status === 'live' ? <ResultCount>{countText}</ResultCount> : null}
              <ColumnsMenu settings={settings} />
              <DensityToggle settings={settings} />
            </>
          }
        />

        {status === 'live' && levelFilter === 'no_price' && shownItems.some(item => !item.active) ? (
          <p role="status" className="px-4 pb-3 text-xs text-ink-secondary">
            Inactive items are included in this list; the “No price” card counts active items only.
          </p>
        ) : null}

        {status === 'live' && truncated ? <TruncationBanner className="mx-4 mb-3" /> : null}

        {status === 'loading' ? <LoadingState label="Loading items…" /> : null}

        {status === 'error' ? <ErrorState message={error} onRetry={() => setReloadToken(token => token + 1)} /> : null}

        {status === 'live' ? (
          shownItems.length === 0 && items.length > 0 && levelFilter !== 'all' ? (
            <EmptyState
              title={levelFilter === 'reorder' ? 'No items below their reorder level' : 'Every item has a price'}
              message="Choose “All” to see every item."
            />
          ) : shownItems.length === 0 && items.length > 0 ? (
            <EmptyState
              title={appliedSearch ? 'No active items match your search' : 'No active items'}
              message="Tick “Show inactive” to see the inactive items."
            />
          ) : items.length === 0 ? (
            <EmptyState
              title={appliedSearch || categoryId ? 'No items match your search' : 'No items yet'}
              message={
                appliedSearch
                  ? 'Check the spelling, or search by item code instead.'
                  : canCreate
                    ? 'Create your first item to get started. Its item code is given automatically.'
                    : 'Items appear here once someone with permission to create items adds them.'
              }
              action={!appliedSearch && canCreate ? newItemLink('sm') : undefined}
            />
          ) : (
            <ItemTable items={shownItems} canEdit={canEdit} settings={settings} />
          )
        ) : null}

        {status === 'live' && items.length > 0 ? (
          <p className="border-t border-line px-4 py-3 text-xs text-ink-muted">{footerText}</p>
        ) : null}
      </div>
    </div>
  );
}
