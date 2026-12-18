import { useLayoutEffect, useRef, useState } from 'react';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  LoadMore,
  LoadingState,
  Modal,
  PageIntro,
  SearchField,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '../../../design-system/components';
import { HistoryIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { ApiError } from '../../../lib/api-client';
import { formatDateTime } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { listPriceHistory, listPrices, savePrices } from '../api';
import { describePosError } from '../messages';
import { extraInputError, formatMoney, moneyInputError, normalizeMoney, sameMoney } from '../money';
import type { Kind, PriceChangedTarget, PriceHistoryRow, PriceRow, PriceTarget } from '../types';
import { activeQuery, SEARCH_DEBOUNCE_MS } from './PlacesPages';
import { ErrorBanner, PosSetupScreen, UrduText } from './shared';
import { useMenuVersion } from './use-menu-version';

/**
 * Prices (`/pos-setup/prices`, docs/engineering/pos-1-contract.md 5.6, 8.2):
 * one grid per tab; `menu.price` holders type into the price cells, changed
 * cells are marked, and "Save changes (n)" sends ONE `PUT /prices` with the
 * shown price as `expected_price`. The answer's rows replace exactly those
 * rows. `409 PRICE_CHANGED` puts the current price into those cells, marks
 * them and keeps the other edits. Money is never shown as saved before the
 * server answers (ADR-0021 D-01.5).
 */
export const PRICES_PAGE_SIZE = 100;
export const HISTORY_PAGE_SIZE = 50;

type ActiveFilter = 'all' | 'active' | 'off';
const ACTIVE_OPTIONS = [
  { value: 'all', label: 'On and off' },
  { value: 'active', label: 'Active only' },
  { value: 'off', label: 'Switched off only' },
];
const KIND_OPTIONS = [
  { value: '', label: 'Items and deals' },
  { value: 'ITEM', label: 'Items only' },
  { value: 'DEAL', label: 'Deals only' },
];

interface Draft {
  target: PriceTarget;
  id: string;
  input: string;
  /** The price the screen showed when the edit started. */
  expected: string;
}

const keyOf = (target: PriceTarget, id: string) => `${target}:${id}`;

/** A typed price's problem; a deal option's extra amount (Mahir 3.2, D-3) is 0 … 999,999 and cannot be left empty here. */
function inputProblem(target: PriceTarget, input: string): string | null {
  if (target !== 'DEAL_OPTION') return moneyInputError(input);
  return input.trim() === '' ? 'Enter an amount (0 for none).' : extraInputError(input);
}

/** Column texts per tab. */
const TAB_TEXT: Record<PriceTarget, { parent: string; name: string; price: string; search: string; empty: string; emptyHint: string }> = {
  SIZE: {
    parent: 'Item or deal', name: 'Size', price: 'Price', search: 'Search item, deal, size or code',
    empty: 'No items or deals yet', emptyHint: 'Prices appear here once items and deals are added on the Menu and Deals tabs.',
  },
  ADDON: { parent: 'Group', name: 'Add-on', price: 'Price', search: 'Search group or add-on', empty: 'No add-ons yet', emptyHint: 'Add add-ons on the Add-ons tab.' },
  DEAL_OPTION: {
    parent: 'Deal', name: 'Choice option', price: 'Extra (Rs)', search: 'Search deal, part or item',
    empty: 'No deal choice options yet', emptyHint: 'The options of choice parts appear here once a deal with a choice part is added on the Deals tab.',
  },
};

export function PosPricesPage() {
  return (
    <PosSetupScreen permissions={['menu.view']} title="prices">
      <PricesScreen />
    </PosSetupScreen>
  );
}

function PricesScreen() {
  const can = useCan();
  const toast = useToast();
  const canPrice = can('menu.price');
  const [tab, setTab] = useState<PriceTarget>('SIZE');
  const [search, setSearch] = useState('');
  const [itemKind, setItemKind] = useState<'' | Kind>('');
  const [active, setActive] = useState<ActiveFilter>('all');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [conflicts, setConflicts] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [history, setHistory] = useState<PriceRow | null>(null);
  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const reload = useRef<() => void>(() => undefined);
  const version = useMenuVersion(() => reload.current());

  const query = {
    target: tab,
    ...(tab === 'SIZE' && itemKind ? { item_kind: itemKind } : {}),
    active: activeQuery(active),
    search: applied,
  };
  const list = usePagedList<PriceRow>(
    JSON.stringify(query),
    async cursor => {
      const result = await listPrices({ ...query, limit: PRICES_PAGE_SIZE, cursor });
      version.note(result.menuVersion);
      return result;
    },
    describePosError,
  );
  useLayoutEffect(() => {
    reload.current = list.retry;
  });
  const state = list.state;
  const rows = state.status === 'live' ? state.rows : [];
  const pending = Object.values(drafts);
  const invalid = pending.some(draft => inputProblem(draft.target, draft.input) !== null);

  function edit(row: PriceRow, input: string) {
    const key = keyOf(row.target, row.id);
    setDrafts(current => {
      const next = { ...current };
      const expected = current[key]?.expected ?? row.price;
      if (sameMoney(input, expected) && inputProblem(row.target, input) === null) delete next[key];
      else next[key] = { target: row.target, id: row.id, input, expected };
      return next;
    });
  }

  async function save() {
    if (pending.length === 0 || invalid) return;
    setSaving(true);
    setSaveError(undefined);
    const sent = pending.map(draft => ({ target: draft.target, id: draft.id, price: normalizeMoney(draft.input)!, expected_price: draft.expected }));
    try {
      const { data, menuVersion } = await savePrices(sent);
      version.note(data.menu_version ?? menuVersion);
      // The answer's rows replace exactly those rows — the list is not read again (8.4).
      const answered = new Map(data.rows.map(row => [keyOf(row.target, row.id), row]));
      list.patch(current => current.map(row => answered.get(keyOf(row.target, row.id)) ?? row));
      const sentKeys = new Set(sent.map(change => keyOf(change.target, change.id)));
      setDrafts(current => Object.fromEntries(Object.entries(current).filter(([key]) => !sentKeys.has(key))));
      setConflicts(current => new Set([...current].filter(key => !sentKeys.has(key))));
      const count = data.changed.length;
      toast.success({ title: count === 1 ? '1 price saved' : `${count} prices saved` });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PRICE_CHANGED' && Array.isArray(error.details?.targets)) {
        const targets = error.details.targets as PriceChangedTarget[];
        const now = new Map(targets.map(entry => [keyOf(entry.target, entry.id), entry.current_price]));
        // Nothing was saved. Those cells show the price stored now; the other edits stay.
        list.patch(current => current.map(row => (now.has(keyOf(row.target, row.id)) ? { ...row, price: now.get(keyOf(row.target, row.id))! } : row)));
        setDrafts(current => Object.fromEntries(Object.entries(current).filter(([key]) => !now.has(key))));
        setConflicts(current => new Set([...current, ...now.keys()]));
        setSaveError(
          `Someone else changed ${targets.length === 1 ? 'a price' : `${targets.length} prices`} while you were editing. Nothing was saved. The new ${
            targets.length === 1 ? 'price is' : 'prices are'
          } shown in the marked ${targets.length === 1 ? 'row' : 'rows'} — check, then save again. (409 · PRICE_CHANGED)`,
        );
      } else {
        setSaveError(describePosError(error));
      }
    } finally {
      setSaving(false);
    }
  }

  const filtered = applied !== '' || active !== 'all' || itemKind !== '';
  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading prices…" />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the prices" message={state.message} onRetry={list.retry} />;
  else if (rows.length === 0 && !filtered) {
    body = (
      <EmptyState title={TAB_TEXT[tab].empty} message={TAB_TEXT[tab].emptyHint} />
    );
  } else if (rows.length === 0) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Nothing matches your search or filter.</p>;
  else {
    body = (
      <Table>
        <TableHead>
          <TableRow>
            <TableHeaderCell>{TAB_TEXT[tab].parent}</TableHeaderCell>
            {tab === 'SIZE' ? <TableHeaderCell>Category</TableHeaderCell> : null}
            <TableHeaderCell>{TAB_TEXT[tab].name}</TableHeaderCell>
            <TableHeaderCell className="w-44 text-right">{TAB_TEXT[tab].price}</TableHeaderCell>
            {/* Who changed a price and when: menu.price holders only (O-4); the server sends null to others. */}
            {canPrice ? <TableHeaderCell>Last changed</TableHeaderCell> : null}
            {canPrice ? (
              <TableHeaderCell className="w-16">
                <span className="sr-only">History</span>
              </TableHeaderCell>
            ) : null}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map(row => {
            const key = keyOf(row.target, row.id);
            const draft = drafts[key];
            const problem = draft ? inputProblem(draft.target, draft.input) : null;
            const conflict = conflicts.has(key);
            const label = `${row.parent_name} ${row.name} ${row.target === 'DEAL_OPTION' ? 'extra' : 'price'}`;
            return (
              <tr key={key} data-testid={`price-row-${row.id}`} className={draft ? 'bg-warning-50' : ''}>
                <TableCell>
                  <span className="font-semibold">{row.parent_name}</span>
                  {row.item_kind === 'DEAL' && row.target === 'SIZE' ? <Badge className="ml-2">Deal</Badge> : null}
                  {!row.parent_active ? <Badge className="ml-2">Off</Badge> : null}
                  <UrduText>{row.parent_name_ur}</UrduText>
                </TableCell>
                {tab === 'SIZE' ? <TableCell>{row.category_name ?? '—'}</TableCell> : null}
                <TableCell>
                  {row.name}
                  {!row.active ? <Badge className="ml-2">Off</Badge> : null}
                  <UrduText>{row.name_ur}</UrduText>
                </TableCell>
                <TableCell className="text-right">
                  {canPrice ? (
                    <div className="flex flex-col items-end gap-1">
                      <input
                        aria-label={label}
                        inputMode="decimal"
                        value={draft?.input ?? row.price}
                        onChange={event => edit(row, event.target.value)}
                        aria-invalid={problem ? true : undefined}
                        className={`h-9 w-32 rounded-control border px-2 text-right text-[13px] tabular-nums outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                          problem ? 'border-danger-600' : draft ? 'border-warning-600 font-semibold' : 'border-line-strong'
                        }`}
                      />
                      {draft && !problem ? <span className="text-[11px] font-semibold text-warning-700">Changed — not saved yet</span> : null}
                      {problem ? (
                        <span role="alert" className="text-[11px] font-medium text-danger-600">
                          {problem}
                        </span>
                      ) : null}
                      {conflict && !draft ? (
                        <span role="status" className="text-[11px] font-semibold text-warning-700">
                          Changed by someone else — this is the price now
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <span className="tabular-nums">{formatMoney(row.price)}</span>
                  )}
                </TableCell>
                {canPrice ? (
                  <TableCell className="text-[12.5px] text-ink-secondary">
                    {row.last_changed_at ? formatDateTime(row.last_changed_at) : null}
                    {row.last_changed_by_name ? <span className="block">{row.last_changed_by_name}</span> : null}
                  </TableCell>
                ) : null}
                {canPrice ? (
                  <TableCell>
                    <IconButton label={`Price history of ${row.parent_name} ${row.name}`} icon={<HistoryIcon />} onClick={() => setHistory(row)} />
                  </TableCell>
                ) : null}
              </tr>
            );
          })}
        </TableBody>
      </Table>
    );
  }

  const tabButton = (target: PriceTarget, text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === target}
      onClick={() => setTab(target)}
      className={`-mb-px border-b-2 pb-2 pt-2 text-[13.5px] ${tab === target ? 'border-action font-bold text-ink' : 'border-transparent font-medium text-ink-muted hover:text-ink'}`}
    >
      {text}
    </button>
  );

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Prices"
        description={
          canPrice
            ? 'Change prices in the grid, then save them together. Every change is recorded (who, when, old and new price).'
            : 'Prices are read-only for you: changing them needs the price permission.'
        }
        actions={
          canPrice ? (
            <Button onClick={() => void save()} loading={saving} disabled={pending.length === 0 || invalid}>
              Save changes ({pending.length})
            </Button>
          ) : undefined
        }
      />
      <div role="tablist" aria-label="Prices" className="flex gap-6 border-b border-line">
        {tabButton('SIZE', 'Items & deals')}
        {tabButton('ADDON', 'Add-ons')}
        {tabButton('DEAL_OPTION', 'Deal options')}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <SearchField
          label="Search prices"
          placeholder={TAB_TEXT[tab].search}
          value={search}
          onChange={event => setSearch(event.target.value)}
          onClear={() => setSearch('')}
          className="w-[280px]"
        />
        {tab === 'SIZE' ? (
          <div className="w-[180px]">
            <Select label="Kind" options={KIND_OPTIONS} value={itemKind} onChange={event => setItemKind(event.target.value as '' | Kind)} />
          </div>
        ) : null}
        <div className="w-[180px]">
          <Select label="Show" options={ACTIVE_OPTIONS} value={active} onChange={event => setActive(event.target.value as ActiveFilter)} />
        </div>
      </div>
      <ErrorBanner>{saveError}</ErrorBanner>
      {body}
      {more && rows.length > 0 ? <LoadMore noun="prices" state={more} onLoadMore={list.loadMore} /> : null}
      {history ? <PriceHistoryDialog row={history} onClose={() => setHistory(null)} /> : null}
    </div>
  );
}

const SOURCE_LABEL: Record<PriceHistoryRow['source'], string> = { SCREEN: 'Screen', IMPORT: 'Import' };

/**
 * Price history of one size or add-on, newest first, paged (`menu.price`, 12 O-4). A deal option's extra amount
 * (Mahir 3.2) has no history of its own on the API: its deal's history is shown (deal price and option extras, named).
 */
export function PriceHistoryDialog({ row, onClose }: { row: PriceRow; onClose: () => void }) {
  const ofDeal = row.target === 'DEAL_OPTION';
  const of = row.target === 'SIZE' ? { size_id: row.id } : row.target === 'ADDON' ? { addon_id: row.id } : { item_id: row.parent_id };
  const list = usePagedList<PriceHistoryRow>(
    JSON.stringify(of),
    cursor => listPriceHistory(of, { limit: HISTORY_PAGE_SIZE, cursor }),
    describePosError,
  );
  const state = list.state;
  return (
    <Modal
      open
      size="medium"
      title={ofDeal ? `Price history — ${row.parent_name} (deal price and option extras)` : `Price history — ${row.parent_name}, ${row.name}`}
      onClose={onClose}
    >
      {state.status === 'loading' ? <LoadingState label="Loading price history…" rows={3} /> : null}
      {state.status === 'error' ? <ErrorState title="Couldn't load the price history" message={state.message} onRetry={list.retry} /> : null}
      {state.status === 'live' ? (
        state.rows.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-ink-muted">No price changes recorded yet.</p>
        ) : (
          <ul aria-label="Price changes" className="flex flex-col divide-y divide-line">
            {state.rows.map(entry => (
              <li key={entry.id} data-testid={`history-${entry.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]">
                <span className="text-ink-secondary">{formatDateTime(entry.changed_at)}</span>
                {ofDeal ? <span className="font-semibold text-ink">{entry.target === 'DEAL_OPTION' ? `${entry.name} (extra)` : `Deal price (${entry.name})`}</span> : null}
                <span className="tabular-nums text-ink">
                  {entry.old_price === null ? 'First price' : formatMoney(entry.old_price)} → <b>{formatMoney(entry.new_price)}</b>
                </span>
                <span className="text-ink-secondary">
                  {entry.changed_by_name ?? entry.changed_by} · {SOURCE_LABEL[entry.source]}
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {state.status === 'live' && state.nextCursor ? <LoadMore noun="changes" state={state.more} onLoadMore={list.loadMore} /> : null}
    </Modal>
  );
}
