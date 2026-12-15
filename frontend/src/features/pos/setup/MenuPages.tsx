import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  getButtonClassName,
  LoadMore,
  LoadingState,
  PageIntro,
  SearchField,
  Select,
  Tooltip,
  useToast,
} from '../../../design-system/components';
import {
  DataCell,
  DataRow,
  DataTable,
  DataTableToolbar,
  ResultCount,
  useTableSettings,
  type ColumnDef,
} from '../../../design-system/data-table';
import { PlusIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { upsertRow, useDebouncedValue, usePagedList } from '../../../lib/paging';
import { createCategory, listCategories, listItems, listPlaces, updateCategory } from '../api';
import { describePosError } from '../messages';
import { formatMoney, formatPriceRange } from '../money';
import type { CategoryRow, DepartmentRow, Kind, MenuItemRow } from '../types';
import { ConfirmSwitchOffDialog, NameFormDialog, type NameFormValues } from './dialogs';
import { activeQuery, SEARCH_DEBOUNCE_MS } from './PlacesPages';
import { plural } from '../../../lib/format';
import { ErrorBanner, MenuStatusBadge, PosSetupScreen, UrduText } from './shared';
import { useMenuVersion } from './use-menu-version';

export { PosSetupHome } from './shared';

/**
 * Menu (`/pos-setup/menu`) and Deals (`/pos-setup/deals`) lists
 * (docs/engineering/pos-1-contract.md 8.2): server paging and search; the
 * category panel on the Menu screen; a save updates only its row; a newer
 * MENU event reloads the visible page once.
 */
export const ITEMS_PAGE_SIZE = 50;
const ALL_PAGE = 500;

type ActiveFilter = 'all' | 'active' | 'off';
const ACTIVE_OPTIONS = [
  { value: 'all', label: 'On and off' },
  { value: 'active', label: 'Active only' },
  { value: 'off', label: 'Switched off only' },
];

export function PosMenuPage() {
  return (
    <PosSetupScreen permissions={['menu.view']} title="the menu">
      <MenuScreen />
    </PosSetupScreen>
  );
}

export function PosDealsPage() {
  return (
    <PosSetupScreen permissions={['menu.view']} title="deals">
      <DealsScreen />
    </PosSetupScreen>
  );
}

/** "New item" / "New deal": needs menu.manage and menu.price (12 O-3); without the price permission it is disabled with a reason. */
function NewButton({ kind }: { kind: Kind }) {
  const can = useCan();
  if (!can('menu.manage')) return null;
  const label = kind === 'ITEM' ? 'New item' : 'New deal';
  if (!can('menu.price')) {
    return (
      <Tooltip content="Needs the price permission">
        <span tabIndex={0} className="inline-flex rounded-control">
          <Button disabled>
            <PlusIcon className="h-4 w-4" />
            {label}
          </Button>
        </span>
      </Tooltip>
    );
  }
  return (
    <Link to={kind === 'ITEM' ? '/pos-setup/menu/new' : '/pos-setup/deals/new'} className={getButtonClassName()}>
      <PlusIcon className="h-4 w-4" />
      {label}
    </Link>
  );
}

// --- Category panel ------------------------------------------------------
type CategoryDialog = { kind: 'create' } | { kind: 'edit'; row: CategoryRow } | { kind: 'off'; row: CategoryRow };

function CategoryPanel({
  list,
  selected,
  onSelect,
  onSaved,
}: {
  list: ReturnType<typeof usePagedList<CategoryRow>>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onSaved: (row: CategoryRow, menuVersion: string | null) => void;
}) {
  const can = useCan();
  const toast = useToast();
  const canManage = can('menu.manage');
  const [dialog, setDialog] = useState<CategoryDialog | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const [error, setError] = useState<string>();
  const state = list.state;
  const rows = state.status === 'live' ? state.rows : [];

  async function save(values: NameFormValues) {
    if (dialog?.kind === 'create') {
      const { data, menuVersion } = await createCategory(values);
      onSaved(data, menuVersion);
      toast.success({ title: `${data.name} added` });
    } else if (dialog?.kind === 'edit') {
      const row = dialog.row;
      const patch = {
        ...(values.name !== row.name ? { name: values.name } : {}),
        ...(values.name_ur !== row.name_ur ? { name_ur: values.name_ur } : {}),
        ...(values.sort_order !== row.sort_order ? { sort_order: values.sort_order } : {}),
      };
      if (Object.keys(patch).length > 0) {
        const { data, menuVersion } = await updateCategory(row.id, patch);
        onSaved(data, menuVersion);
        toast.success({ title: `${data.name} saved` });
      }
    }
    setDialog(null);
  }

  async function switchOn(row: CategoryRow) {
    setBusyId(row.id);
    setError(undefined);
    try {
      const { data, menuVersion } = await updateCategory(row.id, { active: true });
      onSaved(data, menuVersion);
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setBusyId(undefined);
    }
  }

  async function switchOff(row: CategoryRow) {
    const { data, menuVersion } = await updateCategory(row.id, { active: false });
    onSaved(data, menuVersion);
    setDialog(null);
    toast.success({ title: `${data.name} switched off` });
  }

  const entryClass = (isSelected: boolean) =>
    `flex w-full items-start justify-between gap-2 rounded-control px-3 py-2 text-left text-[13px] transition-colors ${
      isSelected ? 'bg-canvas-hover font-bold text-ink' : 'text-ink-secondary hover:bg-canvas-hover hover:text-ink'
    }`;

  return (
    <aside aria-label="Categories" className="flex flex-col gap-2 rounded-card border border-line bg-canvas p-3 shadow-card">
      <div className="flex items-center justify-between gap-2 px-1">
        <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-muted">Categories</h3>
        {canManage ? (
          <Button size="xs" variant="secondary" onClick={() => setDialog({ kind: 'create' })}>
            Add
          </Button>
        ) : null}
      </div>
      <ErrorBanner>{error}</ErrorBanner>
      {state.status === 'loading' ? <LoadingState label="Loading categories…" rows={3} /> : null}
      {state.status === 'error' ? (
        <div className="flex flex-col gap-2 px-1 text-[13px] text-danger-700" role="alert">
          {state.message}
          <Button size="xs" variant="secondary" onClick={list.retry}>
            Try again
          </Button>
        </div>
      ) : null}
      {state.status === 'live' ? (
        <ul className="flex flex-col gap-0.5">
          <li>
            <button type="button" aria-pressed={selected === null} className={entryClass(selected === null)} onClick={() => onSelect(null)}>
              All categories
            </button>
          </li>
          {rows.map(row => (
            <li key={row.id} data-testid={`category-${row.id}`} className="group flex items-start gap-1">
              {/* min-w-0 + flex-1: a long name (often Urdu) truncates instead of pushing Edit / Off out of the panel. */}
              <button
                type="button"
                aria-pressed={selected === row.id}
                title={row.name_ur ? `${row.name} — ${row.name_ur}` : row.name}
                className={`${entryClass(selected === row.id)} min-w-0 flex-1`}
                onClick={() => onSelect(row.id)}
              >
                <span className="min-w-0">
                  <span className="block truncate">{row.name}</span>
                  <UrduText className="truncate">{row.name_ur}</UrduText>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {row.active ? <span className="text-[12px] tabular-nums text-ink-muted">{row.active_item_count}</span> : <Badge>Off</Badge>}
                </span>
              </button>
              {canManage ? (
                <div className="flex shrink-0 gap-0.5 pt-1">
                  <Button size="xs" variant="ghost" aria-label={`Edit ${row.name}`} onClick={() => setDialog({ kind: 'edit', row })}>
                    Edit
                  </Button>
                  {row.active ? (
                    <Button
                      size="xs"
                      variant="danger-text"
                      aria-label={`Switch off ${row.name}`}
                      onClick={() => setDialog({ kind: 'off', row })}
                    >
                      Off
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant="ghost"
                      loading={busyId === row.id}
                      aria-label={`Switch on ${row.name}`}
                      onClick={() => void switchOn(row)}
                    >
                      On
                    </Button>
                  )}
                </div>
              ) : null}
            </li>
          ))}
          {rows.length === 0 ? (
            <li className="px-3 py-2 text-[13px] text-ink-muted">No categories yet{canManage ? ' — add Pizza, Burgers, Deals …' : '.'}</li>
          ) : null}
        </ul>
      ) : null}
      {state.status === 'live' && state.nextCursor ? <LoadMore noun="categories" state={state.more} onLoadMore={list.loadMore} /> : null}

      {dialog?.kind === 'create' || dialog?.kind === 'edit' ? (
        <NameFormDialog
          title={dialog.kind === 'create' ? 'New category' : `Edit ${dialog.row.name}`}
          maxName={80}
          withUrdu
          initial={dialog.kind === 'edit' ? dialog.row : undefined}
          submitLabel={dialog.kind === 'create' ? 'Add category' : 'Save'}
          onSubmit={save}
          onOpenExisting={existingId => {
            setDialog(null);
            onSelect(existingId);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'off' ? (
        <ConfirmSwitchOffDialog
          title={`Switch off ${dialog.row.name}?`}
          message={
            dialog.row.active_item_count > 0 ? (
              <p>
                {plural(dialog.row.active_item_count, 'item or deal', 'items and deals')} in it (and deals that use them) will not be offered on the
                POS until you switch it on again.
              </p>
            ) : (
              <p>It has no active items. It will not be offered for new items while it is off.</p>
            )
          }
          confirmLabel="Switch off"
          onConfirm={() => switchOff(dialog.row)}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </aside>
  );
}

// --- Items / deals table ---------------------------------------------------
const ITEM_COLUMNS: ColumnDef[] = [
  { id: 'name', label: 'Name', required: true, minWidth: 200 },
  { id: 'code', label: 'Code', minWidth: 80, defaultWidth: 100 },
  { id: 'category', label: 'Category', minWidth: 110, defaultWidth: 150 },
  { id: 'department', label: 'Department', minWidth: 110, defaultWidth: 150 },
  { id: 'sizes', label: 'Sizes and prices', required: true, minWidth: 150, defaultWidth: 200, align: 'right' },
  { id: 'addons', label: 'Add-on groups', minWidth: 90, defaultWidth: 120, align: 'right' },
  { id: 'status', label: 'Status', required: true, minWidth: 110, defaultWidth: 130 },
];
const DEAL_COLUMNS: ColumnDef[] = [
  { id: 'name', label: 'Name', required: true, minWidth: 200 },
  { id: 'code', label: 'Code', minWidth: 80, defaultWidth: 100 },
  { id: 'category', label: 'Category', minWidth: 110, defaultWidth: 150 },
  { id: 'price', label: 'Price', required: true, minWidth: 100, defaultWidth: 130, align: 'right' },
  { id: 'status', label: 'Status', required: true, minWidth: 110, defaultWidth: 130 },
];

function sizesText(row: MenuItemRow): string {
  if (row.size_count === 0) return '—';
  if (row.size_count === 1) return formatMoney(row.price_from);
  return `${row.size_count} sizes · ${formatPriceRange(row.price_from, row.price_to)}`;
}

function ItemsTable({ kind, rows }: { kind: Kind; rows: MenuItemRow[] }) {
  const settings = useTableSettings(kind === 'ITEM' ? 'pos-menu-items' : 'pos-menu-deals', kind === 'ITEM' ? ITEM_COLUMNS : DEAL_COLUMNS);
  const base = kind === 'ITEM' ? '/pos-setup/menu' : '/pos-setup/deals';
  const show = settings.isVisible;
  return (
    <DataTable settings={settings} ariaLabel={kind === 'ITEM' ? 'Menu items' : 'Deals'}>
      {rows.map(row => (
        <DataRow key={row.id} data-testid={`item-row-${row.id}`}>
          {show('name') ? (
            <DataCell wrap className="py-2">
              <Link to={`${base}/${row.id}`} className="font-semibold text-ink hover:underline">
                {row.name}
              </Link>
              <UrduText>{row.name_ur}</UrduText>
            </DataCell>
          ) : null}
          {show('code') ? <DataCell>{row.code ?? '—'}</DataCell> : null}
          {show('category') ? <DataCell>{row.category_name}</DataCell> : null}
          {kind === 'ITEM' && show('department') ? <DataCell>{row.department_name ?? '—'}</DataCell> : null}
          {kind === 'ITEM' && show('sizes') ? <DataCell numeric>{sizesText(row)}</DataCell> : null}
          {kind === 'ITEM' && show('addons') ? <DataCell numeric>{row.addon_group_count}</DataCell> : null}
          {kind === 'DEAL' && show('price') ? <DataCell numeric>{formatMoney(row.price_from)}</DataCell> : null}
          {show('status') ? (
            <DataCell>
              <MenuStatusBadge active={row.active} sellable={row.sellable} reason={row.not_sellable_reason} />
            </DataCell>
          ) : null}
        </DataRow>
      ))}
    </DataTable>
  );
}

function useItemList(kind: Kind, filters: { category: string | null; department: string; active: ActiveFilter; search: string }, note: (v: string | null) => void) {
  const query = {
    kind,
    ...(filters.category ? { category_id: filters.category } : {}),
    ...(filters.department ? { department_id: filters.department } : {}),
    active: activeQuery(filters.active),
    search: filters.search,
  };
  return usePagedList<MenuItemRow>(
    JSON.stringify(query),
    async cursor => {
      const result = await listItems({ ...query, limit: ITEMS_PAGE_SIZE, cursor });
      note(result.menuVersion);
      return result;
    },
    describePosError,
  );
}

function ItemsSection({
  kind,
  list,
  filtered,
  toolbar,
  count,
}: {
  kind: Kind;
  list: ReturnType<typeof usePagedList<MenuItemRow>>;
  filtered: boolean;
  toolbar: ReactNode;
  count: string | null;
}) {
  const state = list.state;
  const rows = state.status === 'live' ? state.rows : [];
  const noun = kind === 'ITEM' ? 'items' : 'deals';
  let body;
  if (state.status === 'loading') body = <LoadingState label={`Loading ${noun}…`} />;
  else if (state.status === 'error') body = <ErrorState title={`Couldn't load the ${noun}`} message={state.message} onRetry={list.retry} />;
  else if (rows.length === 0 && !filtered) {
    body = (
      <EmptyState
        title={kind === 'ITEM' ? 'No menu items yet' : 'No deals yet'}
        message={
          kind === 'ITEM'
            ? 'Add the dishes and drinks you sell, with their sizes and prices.'
            : 'A deal has one price and parts — fixed (always the same) or a choice (e.g. any drink).'
        }
        action={<NewButton kind={kind} />}
      />
    );
  } else if (rows.length === 0) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Nothing matches your search or filter.</p>;
  else body = <ItemsTable kind={kind} rows={rows} />;
  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  return (
    <section aria-label={kind === 'ITEM' ? 'Menu items' : 'Deals'} className="min-w-0 flex-1 rounded-card border border-line bg-canvas shadow-card">
      <DataTableToolbar start={toolbar} end={count ? <ResultCount>{count}</ResultCount> : null} />
      {body}
      {more && rows.length > 0 ? <LoadMore noun={noun} state={more} onLoadMore={list.loadMore} /> : null}
    </section>
  );
}

function countText(list: ReturnType<typeof usePagedList<MenuItemRow>>, one: string, many: string): string | null {
  const state = list.state;
  if (state.status !== 'live') return null;
  const more = state.nextCursor !== null;
  return `${state.rows.length}${more ? '+' : ''} ${state.rows.length === 1 && !more ? one : many}`;
}

function useAllDepartments() {
  const [departments, setDepartments] = useState<DepartmentRow[]>([]);
  useEffect(() => {
    let ignore = false;
    listPlaces('departments', { limit: ALL_PAGE })
      .then(result => {
        if (!ignore) setDepartments(result.rows);
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, []);
  return departments;
}

function MenuScreen() {
  const [category, setCategory] = useState<string | null>(null);
  const [department, setDepartment] = useState('');
  const [active, setActive] = useState<ActiveFilter>('all');
  const [search, setSearch] = useState('');
  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const departments = useAllDepartments();
  const reload = useRef<() => void>(() => undefined);
  const version = useMenuVersion(() => reload.current());
  const categories = usePagedList<CategoryRow>(
    'categories',
    async cursor => {
      const result = await listCategories({ limit: ALL_PAGE, cursor });
      version.note(result.menuVersion);
      return result;
    },
    describePosError,
  );
  const items = useItemList('ITEM', { category, department, active, search: applied }, version.note);
  useLayoutEffect(() => {
    reload.current = () => {
      categories.retry();
      items.retry();
    };
  });

  const toolbar = (
    <>
      <SearchField
        label="Search items"
        placeholder="Search name or code"
        value={search}
        onChange={event => setSearch(event.target.value)}
        onClear={() => setSearch('')}
        className="w-[260px] [&_input]:h-9"
      />
      <div className="w-[180px]">
        <Select
          label="Department"
          options={[{ value: '', label: 'All departments' }, ...departments.map(row => ({ value: row.id, label: row.active ? row.name : `${row.name} (off)` }))]}
          value={department}
          onChange={event => setDepartment(event.target.value)}
        />
      </div>
      <div className="w-[170px]">
        <Select label="Show" options={ACTIVE_OPTIONS} value={active} onChange={event => setActive(event.target.value as ActiveFilter)} />
      </div>
    </>
  );

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Menu"
        description="Categories and the items sold on the POS, each with its sizes, prices, add-ons and department."
        actions={<NewButton kind="ITEM" />}
      />
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="lg:w-[260px] lg:shrink-0">
          <CategoryPanel
            list={categories}
            selected={category}
            onSelect={setCategory}
            onSaved={(row, menuVersion) => {
              version.note(menuVersion);
              categories.patch(rows => upsertRow(rows, row));
            }}
          />
        </div>
        <ItemsSection
          kind="ITEM"
          list={items}
          filtered={category !== null || department !== '' || active !== 'all' || applied !== ''}
          toolbar={toolbar}
          count={countText(items, 'item', 'items')}
        />
      </div>
    </div>
  );
}

function DealsScreen() {
  const [category, setCategory] = useState('');
  const [active, setActive] = useState<ActiveFilter>('all');
  const [search, setSearch] = useState('');
  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [categoryError, setCategoryError] = useState<string>();
  const reload = useRef<() => void>(() => undefined);
  const version = useMenuVersion(() => reload.current());
  const deals = useItemList('DEAL', { category: category || null, department: '', active, search: applied }, version.note);
  useLayoutEffect(() => {
    reload.current = deals.retry;
  });

  useEffect(() => {
    let ignore = false;
    listCategories({ limit: ALL_PAGE })
      .then(result => {
        if (!ignore) setCategories(result.rows);
      })
      .catch((error: unknown) => {
        if (!ignore) setCategoryError(describePosError(error));
      });
    return () => {
      ignore = true;
    };
  }, []);

  const toolbar = (
    <>
      <SearchField
        label="Search deals"
        placeholder="Search name or code"
        value={search}
        onChange={event => setSearch(event.target.value)}
        onClear={() => setSearch('')}
        className="w-[260px] [&_input]:h-9"
      />
      <div className="w-[180px]">
        <Select
          label="Category"
          options={[{ value: '', label: 'All categories' }, ...categories.map(row => ({ value: row.id, label: row.active ? row.name : `${row.name} (off)` }))]}
          value={category}
          onChange={event => setCategory(event.target.value)}
        />
      </div>
      <div className="w-[170px]">
        <Select label="Show" options={ACTIVE_OPTIONS} value={active} onChange={event => setActive(event.target.value as ActiveFilter)} />
      </div>
    </>
  );

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Deals"
        description="Deals have one fixed price and parts: fixed (always the same item) or a choice between items."
        actions={<NewButton kind="DEAL" />}
      />
      <ErrorBanner>{categoryError ? `Couldn't load the categories: ${categoryError}` : null}</ErrorBanner>
      <ItemsSection
        kind="DEAL"
        list={deals}
        filtered={category !== '' || active !== 'all' || applied !== ''}
        toolbar={toolbar}
        count={countText(deals, 'deal', 'deals')}
      />
    </div>
  );
}
