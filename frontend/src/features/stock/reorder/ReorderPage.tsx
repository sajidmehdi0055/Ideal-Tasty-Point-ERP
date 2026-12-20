import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  SearchField,
  useToast,
} from '../../../design-system/components';
import { DataTableToolbar, ResultCount, useSlashFocus } from '../../../design-system/data-table';
import { InfoIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listItemCategories } from '../../catalog-settings/categories/api';
import type { ItemCategory } from '../../catalog-settings/categories/types';
import { byName } from '../../catalog-settings/shared';
import { useItemLevelsRefresh } from '../../items/api';
import { StockStatusBadge } from '../../items/components/PricesLevelsTab';
import { NEEDS_REORDER } from '../../items/types';
import { packSizeLabel } from '../../purchasing/format';
import { usePackCatalog, useSuppliers } from '../../purchasing/lookups';
import { PurchaseOrderFormDialog, type PurchaseOrderDraft } from '../../purchasing/purchase-orders/PurchaseOrderFormDialog';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeStockError } from '../format';
import { formatQuantityValue, packsNeeded, parseQuantity, toDecimalString } from '../quantity';
import { multiplyQuantities } from '../receiving/helpers';
import { NewPurchaseDemandDialog, type DemandPrefillLine } from '../purchase-demands/NewPurchaseDemandDialog';
import { getReorderList } from './api';
import type { ReorderRow } from './types';

const SEARCH_DEBOUNCE_MS = 300;
const SCALE = 1_000_000n;

type LoadState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: ReorderRow[] };

interface SupplierGroup {
  /** '' = no previous supplier (listed last). */
  supplierId: string;
  name: string;
  active: boolean;
  rows: ReorderRow[];
}

function groupBySupplier(rows: ReorderRow[]): SupplierGroup[] {
  const groups = new Map<string, SupplierGroup>();
  for (const row of rows) {
    const last = row.last_purchase;
    const key = last?.supplier_id ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { supplierId: key, name: last?.supplier_name ?? 'No previous supplier', active: last?.supplier_active ?? true, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()].sort((a, b) => {
    if (!a.supplierId) return 1;
    if (!b.supplierId) return -1;
    return byName(a, b);
  });
}

/** The prefilled PO of one supplier (contract D-7, 7.4): last brand and pack, quantity rounded up to whole packs. */
function draftFor(group: SupplierGroup, ticked: Set<string>): PurchaseOrderDraft {
  return {
    supplier_id: group.supplierId,
    lines: group.rows
      .filter(row => ticked.has(row.item_id) && row.last_purchase)
      .map(row => {
        const last = row.last_purchase!;
        const packs = packsNeeded(row.suggested_qty, last.conversion_factor);
        return {
          item_id: row.item_id,
          item_name: row.item_name,
          item_code: row.item_code,
          brand_id: last.brand_id,
          pack_variant_id: last.pack_active ? last.pack_variant_id : null,
          pack_label: `${last.brand_name} · ${packSizeLabel(last.pack_uom_name, last.conversion_factor, row.base_uom)}`,
          pack_uom_name: last.pack_uom_name,
          ordered_quantity: packs === null ? '' : toDecimalString(packs * SCALE),
        };
      }),
  };
}

/**
 * Mahir 4.3 "Make demand": the same selection and suggested quantity as Make
 * PO — the last pack (when still active) in whole packs, otherwise the
 * suggested quantity in the base unit. No rate and no supplier on a demand.
 */
function demandPrefill(rows: ReorderRow[], ticked: Set<string>): DemandPrefillLine[] {
  return rows
    .filter(row => ticked.has(row.item_id))
    .map(row => {
      const last = row.last_purchase;
      const pack = last?.pack_active ? last : null;
      const packs = pack ? packsNeeded(row.suggested_qty, pack.conversion_factor) : null;
      const suggested = row.suggested_qty === null ? null : parseQuantity(row.suggested_qty);
      return {
        item: { id: row.item_id, item_code: row.item_code, item_name: row.item_name, base_uom: row.base_uom },
        pack_variant_id: pack && packs !== null ? pack.pack_variant_id : null,
        quantity: pack && packs !== null ? toDecimalString(packs * SCALE) : suggested !== null && suggested > 0n ? toDecimalString(suggested) : '',
        levels: { store_stock: row.store_stock, reorder_qty: row.reorder_qty, suggested_qty: row.suggested_qty },
      };
    });
}

/**
 * Reorder list (Mahir 4.1 F-6, contract 5.4). Needs stock.view and po.view;
 * "Make PO" needs po.manage; "Make demand" (Mahir 4.3) needs purchase.demand.create.
 */
export function ReorderPage() {
  const can = useCan();
  if (!can('stock.view') || !can('po.view')) {
    return <NoAccessState title="You don't have access to the Reorder list" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return (
    <ReorderContent
      canMakePo={can('po.manage')}
      canMakeDemand={can('purchase.demand.create')}
      canSeeRates={can('purchase.view')}
      canCatalog={can('pack_variant.view')}
    />
  );
}

interface ReorderContentProps {
  canMakePo: boolean;
  canMakeDemand: boolean;
  canSeeRates: boolean;
  canCatalog: boolean;
}

function ReorderContent({ canMakePo, canMakeDemand, canSeeRates, canCatalog }: ReorderContentProps) {
  const toast = useToast();
  const searchRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [categories, setCategories] = useState<ItemCategory[]>([]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  /** Make PO: the supplier groups still to open, in turn; the first is open. */
  const [queue, setQueue] = useState<PurchaseOrderDraft[]>([]);
  const [issued, setIssued] = useState<string[]>([]);
  const [demandLines, setDemandLines] = useState<DemandPrefillLine[] | null>(null);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });
  const appliedSearch = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);

  const suppliers = useSuppliers(queue.length > 0);
  const catalog = usePackCatalog(canCatalog && queue.length > 0);

  useEffect(() => {
    let ignore = false;
    listItemCategories()
      .then(list => {
        if (!ignore) setCategories(list);
      })
      .catch(() => {
        // Without the list the filter is simply not offered.
        if (!ignore) setCategories([]);
      });
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    getReorderList({ ...(categoryId ? { category_id: categoryId } : {}), ...(appliedSearch ? { search: appliedSearch } : {}) })
      .then(rows => {
        if (ignore) return;
        setState({ status: 'live', rows });
        // Ticks stay only on rows still listed.
        setTicked(current => new Set([...current].filter(id => rows.some(row => row.item_id === id))));
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [categoryId, appliedSearch, reloadToken]);

  const rows = useMemo(() => (state.status === 'live' ? state.rows : []), [state]);

  // Contract 7.1: a stock change of a listed item reads it again; a row whose item no longer needs ordering leaves.
  useItemLevelsRefresh({
    enabled: state.status === 'live',
    isShown: itemId => rows.some(row => row.item_id === itemId),
    onItem: item => {
      const levels = item.levels;
      if (!levels) return;
      setState(current => {
        if (current.status !== 'live') return current;
        const next = NEEDS_REORDER.includes(levels.status)
          ? current.rows.map(row =>
              row.item_id === item.id
                ? { ...row, store_stock: levels.store_stock, status: levels.status, suggested_qty: levels.suggested_qty }
                : row,
            )
          : current.rows.filter(row => row.item_id !== item.id);
        return { status: 'live', rows: next };
      });
    },
    onReset: () => setReloadToken(token => token + 1),
  });

  const groups = useMemo(() => groupBySupplier(rows), [rows]);
  const tickedGroups = groups.filter(group => group.supplierId && group.rows.some(row => ticked.has(row.item_id)));

  function toggle(itemId: string, on: boolean) {
    setTicked(current => {
      const next = new Set(current);
      if (on) next.add(itemId);
      else next.delete(itemId);
      return next;
    });
  }

  function toggleGroup(group: SupplierGroup, on: boolean) {
    setTicked(current => {
      const next = new Set(current);
      for (const row of group.rows) {
        if (on) next.add(row.item_id);
        else next.delete(row.item_id);
      }
      return next;
    });
  }

  function makePo() {
    setIssued([]);
    setQueue(tickedGroups.map(group => draftFor(group, ticked)));
  }

  function finishQueue(issuedNumbers: string[]) {
    setQueue([]);
    if (issuedNumbers.length > 0) {
      toast.success({
        title: issuedNumbers.length === 1 ? 'Purchase order issued' : `${issuedNumbers.length} purchase orders issued`,
        detail: `${issuedNumbers.join(', ')} — open for receiving.`,
      });
      setTicked(new Set());
    }
  }

  const tickedCount = [...ticked].filter(id => rows.some(row => row.item_id === id)).length;

  const intro = (
    <PageIntro
      title="Reorder list"
      description="Items at or below their reorder level in the stores, grouped by the supplier they were last bought from."
      actions={
        canMakePo || canMakeDemand ? (
          <>
            {canMakeDemand ? (
              <Button variant={canMakePo ? 'secondary' : 'primary'} onClick={() => setDemandLines(demandPrefill(rows, ticked))} disabled={tickedCount === 0}>
                Make demand{tickedCount > 0 ? ` (${tickedCount} ${tickedCount === 1 ? 'item' : 'items'})` : ''}
              </Button>
            ) : null}
            {canMakePo ? (
              <Button onClick={makePo} disabled={tickedGroups.length === 0}>
                Make PO{tickedGroups.length > 1 ? ` (${tickedGroups.length} suppliers)` : ''}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    />
  );

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading the reorder list…" />;
  else if (state.status === 'error') body = <ErrorState message={state.message} onRetry={() => setReloadToken(token => token + 1)} />;
  else if (rows.length === 0) {
    body = (
      <EmptyState
        title={appliedSearch || categoryId ? 'No items match your search' : 'Nothing to reorder'}
        message={
          appliedSearch || categoryId
            ? 'Check the spelling or choose another category.'
            : 'Every item with levels is above its reorder quantity. Levels are set on the item, tab “Qeemat aur levels”.'
        }
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-4 px-4 pb-4">
        {groups.map(group => (
          <SupplierSection
            key={group.supplierId || 'none'}
            group={group}
            ticked={ticked}
            canTick={canMakePo || canMakeDemand}
            canTickUnsupplied={canMakeDemand}
            canSeeRates={canSeeRates}
            onToggle={toggle}
            onToggleGroup={toggleGroup}
          />
        ))}
      </div>
    );
  }

  const current = queue[0];
  return (
    <div className="flex flex-col gap-5">
      {intro}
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
                maxLength={100}
                className="w-full max-w-[280px] [&_input]:h-9"
              />
              {categories.length > 0 ? (
                <ToolbarSelect
                  label="Filter by category"
                  options={[
                    { value: '', label: 'All categories' },
                    ...[...categories].sort(byName).map(category => ({ value: category.id, label: category.name })),
                  ]}
                  value={categoryId}
                  onChange={setCategoryId}
                  className="w-[180px]"
                />
              ) : null}
            </>
          }
          end={
            state.status === 'live' ? (
              <ResultCount>
                {rows.length} {rows.length === 1 ? 'item' : 'items'}
                {(canMakePo || canMakeDemand) && tickedCount > 0 ? ` · ${tickedCount} ticked` : ''}
              </ResultCount>
            ) : null
          }
        />
        {body}
        {state.status === 'live' && rows.length > 0 ? (
          <p className="flex gap-1.5 border-t border-line px-4 py-3 text-xs text-ink-muted">
            <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>
              Suggested = max (or reorder) quantity − store stock, in the base unit; packs are rounded up. Make PO opens one
              order per supplier with the last brand and pack; you check and save each. A saved order is issued at once.
            </span>
          </p>
        ) : null}
      </div>

      {current ? (
        <PurchaseOrderFormDialog
          key={current.supplier_id}
          draft={current}
          suppliers={suppliers.state}
          onRetrySuppliers={suppliers.retry}
          catalog={catalog.state}
          onRetryCatalog={catalog.retry}
          onSaved={order => {
            const done = [...issued, order.po_number];
            setIssued(done);
            if (queue.length > 1) setQueue(queue.slice(1));
            else finishQueue(done);
          }}
          onClose={() => finishQueue(issued)}
        />
      ) : null}
      {demandLines ? (
        <NewPurchaseDemandDialog
          prefill={demandLines}
          onCreated={demand => {
            setDemandLines(null);
            setTicked(new Set());
            toast.success({ title: `Demand ${demand.demand_number} saved`, detail: 'It is listed under Purchase demands.' });
          }}
          onClose={() => setDemandLines(null)}
        />
      ) : null}
    </div>
  );
}

interface SupplierSectionProps {
  group: SupplierGroup;
  ticked: Set<string>;
  canTick: boolean;
  /** Mahir 4.3: rows without a previous supplier can be ticked for a demand. */
  canTickUnsupplied: boolean;
  canSeeRates: boolean;
  onToggle: (itemId: string, on: boolean) => void;
  onToggleGroup: (group: SupplierGroup, on: boolean) => void;
}

function SupplierSection({ group, ticked, canTick, canTickUnsupplied, canSeeRates, onToggle, onToggleGroup }: SupplierSectionProps) {
  const orderable = canTick && (Boolean(group.supplierId) || canTickUnsupplied);
  const allTicked = group.rows.every(row => ticked.has(row.item_id));
  let total = 0n;
  let totalKnown = canSeeRates;
  for (const row of group.rows) {
    if (!ticked.has(row.item_id)) continue;
    const amount = estimate(row);
    if (amount === null) totalKnown = false;
    else total += amount;
  }
  const anyTicked = group.rows.some(row => ticked.has(row.item_id));

  return (
    <section aria-label={`Supplier ${group.name}`} className="overflow-hidden rounded-control border border-line">
      <header className="flex flex-wrap items-center justify-between gap-2 bg-canvas-sunken px-3 py-2">
        <div className="flex items-center gap-2">
          {orderable ? (
            <input
              type="checkbox"
              aria-label={`Tick every item of ${group.name}`}
              checked={allTicked}
              onChange={event => onToggleGroup(group, event.target.checked)}
              className="h-4 w-4 cursor-pointer rounded accent-action"
            />
          ) : null}
          <h3 className="text-[13.5px] font-semibold text-ink">{group.name}</h3>
          {group.supplierId && !group.active ? <Badge tone="neutral">Inactive supplier</Badge> : null}
          <span className="text-xs text-ink-muted">
            {group.rows.length} {group.rows.length === 1 ? 'item' : 'items'}
          </span>
        </div>
        {canSeeRates && anyTicked ? (
          <span className="text-xs text-ink-secondary">
            Est. amount{' '}
            <span className="font-semibold tabular-nums text-ink">
              {totalKnown ? `Rs ${formatQuantityValue(total)}` : `Rs ${formatQuantityValue(total)}+`}
            </span>
          </span>
        ) : null}
      </header>
      {!group.supplierId ? (
        <p className="border-t border-line px-3 py-2 text-xs text-ink-muted">
          Never bought before — order these from Purchase Orders → New purchase order.
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-left text-[13px]">
          <caption className="sr-only">Items to reorder from {group.name}</caption>
          <thead className="border-t border-line text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
            <tr>
              {orderable ? (
                <th scope="col" className="w-9 px-3 py-2">
                  <span className="sr-only">Tick</span>
                </th>
              ) : null}
              <th scope="col" className="px-3 py-2">Item</th>
              <th scope="col" className="px-3 py-2">Category</th>
              <th scope="col" className="px-3 py-2 text-right">Store stock</th>
              <th scope="col" className="px-3 py-2 text-right">Alert / reorder / max</th>
              <th scope="col" className="px-3 py-2">Status</th>
              <th scope="col" className="px-3 py-2 text-right">Suggested</th>
              <th scope="col" className="px-3 py-2">Last pack</th>
              {canSeeRates ? (
                <>
                  <th scope="col" className="px-3 py-2 text-right">Last price</th>
                  <th scope="col" className="px-3 py-2 text-right">Est. amount</th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-line border-t border-line">
            {group.rows.map(row => {
              const unit = unitLabel(row.base_uom);
              const last = row.last_purchase;
              const packs = packsNeeded(row.suggested_qty, last?.conversion_factor);
              const amount = estimate(row);
              return (
                <tr key={row.item_id} className="align-middle">
                  {orderable ? (
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        aria-label={`Tick ${row.item_name}`}
                        checked={ticked.has(row.item_id)}
                        onChange={event => onToggle(row.item_id, event.target.checked)}
                        className="h-4 w-4 cursor-pointer rounded accent-action"
                      />
                    </td>
                  ) : null}
                  <td className="max-w-0 px-3 py-2">
                    <span className="block truncate font-semibold text-ink">{row.item_name}</span>
                    <span className="block truncate text-xs text-ink-muted">{row.item_code}</span>
                  </td>
                  <td className="px-3 py-2 text-ink-secondary">{row.category_name ?? '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums font-semibold">
                    {formatQuantity(row.store_stock).text} <span className="font-normal text-ink-muted">{unit}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-secondary">
                    {[row.alert_qty, row.reorder_qty, row.max_qty].map(value => (value === null ? '—' : formatQuantity(value).text)).join(' / ')}
                  </td>
                  <td className="px-3 py-2">
                    <StockStatusBadge status={row.status} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    {row.suggested_qty === null ? '—' : `${formatQuantity(row.suggested_qty).text} ${unit}`}
                    {packs !== null ? (
                      <span className="block text-xs text-ink-muted" data-testid={`packs-${row.item_id}`}>
                        = {packs.toString()} {last?.pack_uom_name ?? 'packs'}
                      </span>
                    ) : null}
                  </td>
                  <td className="max-w-0 px-3 py-2">
                    {last ? (
                      <>
                        <span className="block truncate text-ink-secondary">
                          {last.brand_name} · {packSizeLabel(last.pack_uom_name, last.conversion_factor, row.base_uom)}
                        </span>
                        {!last.pack_active ? <Badge tone="neutral">Inactive pack</Badge> : null}
                      </>
                    ) : (
                      <span className="text-ink-muted">—</span>
                    )}
                  </td>
                  {canSeeRates ? (
                    <>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                        {last?.rate ? `Rs ${formatQuantity(last.rate).text}` : '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                        {amount === null ? '—' : `Rs ${formatQuantityValue(amount)}`}
                      </td>
                    </>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Packs × last rate per pack (an estimate; the PO rate stays empty). */
function estimate(row: ReorderRow): bigint | null {
  const last = row.last_purchase;
  if (!last?.rate) return null;
  const packs = packsNeeded(row.suggested_qty, last.conversion_factor);
  const rate = parseQuantity(last.rate);
  if (packs === null || rate === null) return null;
  return multiplyQuantities(packs * SCALE, rate);
}
