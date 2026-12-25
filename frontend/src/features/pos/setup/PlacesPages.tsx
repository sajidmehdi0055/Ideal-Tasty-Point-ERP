import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  LoadMore,
  LoadingState,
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
import { useCan } from '../../../lib/auth';
import { upsertRow, useDebouncedValue, usePagedList } from '../../../lib/paging';
import { PlusIcon } from '../../../design-system/icons';
import { createPlace, getPosStart, listPlaces, updatePlace, updatePosSettings, type PlaceKind } from '../api';
import { describePosError } from '../messages';
import type { DepartmentRow, ReadyNoteRow, SetupRow, TableRow as DiningTable, VariantRow } from '../types';
import { ConfirmSwitchOffDialog, NameFormDialog, type NameFormValues } from './dialogs';
import { HALL_ALL, HallChips, HallsCard, TableFormDialog, TablesSetupDialogs, TablesTable, useTablesSetup, type TablePlace, type TablesSetup } from './HallsTables';
import { LinkSizesByNameButton } from './LinkSizesByName';
import { LinkLocationDialog, StockLocationCell, useStockLocations } from './DepartmentLocation';
import { StationCategoriesDialog } from './StationCategories';
import { plural } from '../../../lib/format';
import { ErrorBanner, OnOffBadge, PosSetupScreen, UrduText } from './shared';
import { useMenuVersion } from './use-menu-version';
import { Panel } from '../bookings/parts';

/**
 * Departments, POS counters, tables (docs/engineering/pos-1-contract.md 8.2) and
 * waiters (Mahir 1.4), ready notes (Mahir 1.5, with an Urdu text) and variants (Mahir 3.1, Urdu name, letter, items using):
 * one shared list — name, order, active badge (departments also "n items");
 * create / rename / order / switch on-off in a dialog. Nothing is deleted.
 */
export const PLACES_PAGE_SIZE = 100;
export const SEARCH_DEBOUNCE_MS = 300;

interface PlaceConfig {
  title: string;
  one: string;
  description: string;
  emptyTitle: string;
  emptyMessage: string;
  maxName: number;
  view: readonly string[];
  /** Who may add / edit / switch on-off (default `pos.setup`; variants: `menu.manage`, contract D-2). */
  manage?: string;
  /** Mahir 1.5 (F-1): the list keeps an optional Urdu text (ready notes, variants). */
  withUrdu?: boolean;
  /** Mahir 3.1 (D-1, D-5): variants: a letter, the "Items using" count and the design's columns (Order · Name · Urdu · Letter · Items using · Status). */
  variant?: boolean;
  /** The create button's text (default "Add {one}"). */
  addLabel?: string;
  /** A short line under the toolbar (variants: "never deleted"). */
  note?: string;
}

/** The kinds with a list screen here; halls live beside the tables (HallsTables.tsx, Mahir 9.2). */
type ListKind = Exclude<PlaceKind, 'halls'>;

const CONFIG: Record<ListKind, PlaceConfig> = {
  departments: {
    title: 'Departments',
    one: 'department',
    description: 'Kitchen sections that make the food (Pizza, Biryani, Cold drinks …). Every menu item belongs to one.',
    emptyTitle: 'No departments yet',
    emptyMessage: 'No departments yet — add Pizza, Biryani … Every menu item needs one.',
    maxName: 60,
    view: ['menu.view', 'pos.setup'],
  },
  counters: {
    title: 'POS counters',
    one: 'counter',
    description: 'The tills where orders are taken and paid (POS 1, POS 2 …).',
    emptyTitle: 'No POS counters yet',
    emptyMessage: 'No POS counters yet — add POS 1, POS 2 …',
    maxName: 40,
    view: ['pos.setup'],
  },
  tables: {
    title: 'Tables',
    one: 'table',
    description: 'Dine-in tables, by name or number.',
    emptyTitle: 'No tables yet',
    emptyMessage: 'No tables yet — add T1, T2 …',
    maxName: 40,
    view: ['pos.setup'],
  },
  // Mahir 1.4 (contract 3, 7.1): a POS setup list like tables (names only, no login; pos.setup).
  waiters: {
    title: 'Waiters',
    one: 'waiter',
    description: 'Waiters who serve dine-in tables (names only, no login).',
    emptyTitle: 'No waiters yet',
    emptyMessage: 'No waiters yet — add names to pick them on Dine-in.',
    maxName: 40,
    view: ['pos.setup'],
  },
  // Mahir 1.5 (contract D-2, D-3, F-1): a POS setup list like tables and waiters (pos.setup), with an Urdu text.
  'ready-notes': {
    title: 'Ready notes',
    one: 'note',
    description: 'Short kitchen notes offered as buttons at the Counter (Kam mirch, No onion …). Free: anything with a price is an add-on.',
    emptyTitle: 'No ready notes yet',
    emptyMessage: 'No ready notes yet — add Kam mirch, No onion …',
    maxName: 40,
    view: ['pos.setup'],
    withUrdu: true,
  },
  // Mahir 3.1 (contract D-1, D-2, D-5): size names of the menu; view menu.view, changes menu.manage.
  variants: {
    title: 'Variants',
    one: 'variant',
    description: 'Size names for menu items (Small, Medium, Large …). In an item, “Add size from variants” copies the name and the Urdu name into a new size.',
    emptyTitle: 'No variants yet',
    emptyMessage: 'No variants yet — add Small, Medium, Large …',
    maxName: 40,
    view: ['menu.view'],
    manage: 'menu.manage',
    withUrdu: true,
    variant: true,
    addLabel: 'New variant',
    note: 'Variants are never deleted — switch one off instead. Renaming a variant does not rename the sizes made from it.',
  },
};

type ActiveFilter = 'all' | 'active' | 'off';
const ACTIVE_OPTIONS = [
  { value: 'all', label: 'On and off' },
  { value: 'active', label: 'Active only' },
  { value: 'off', label: 'Switched off only' },
];

export function activeQuery(filter: ActiveFilter): boolean | undefined {
  return filter === 'all' ? undefined : filter === 'active';
}

type Row = SetupRow | DepartmentRow | ReadyNoteRow | VariantRow | DiningTable;

/** Mahir 1.5: the Urdu text of a ready-note row (other rows have none). */
function urduOf(row: Row): string | null {
  return 'name_ur' in row ? row.name_ur : null;
}
/** Mahir 3.1: the letter of a variant row (other rows have none). */
function letterOf(row: Row): string | null {
  return 'letter' in row ? row.letter : null;
}
type Dialog = { kind: 'create' } | { kind: 'edit'; row: Row } | { kind: 'off'; row: DepartmentRow } | { kind: 'location'; row: DepartmentRow } | { kind: 'categories'; row: DepartmentRow };

export function PosDepartmentsPage() {
  return <PlacesScreen kind="departments" />;
}
export function PosCountersPage() {
  return <PlacesScreen kind="counters" />;
}
/** Mahir 9.2 (approved design TableSetup): the tables with their halls, seats and the waiters' halls. */
export function PosTablesPage() {
  return (
    <PosSetupScreen permissions={CONFIG.tables.view} title={CONFIG.tables.title}>
      <TablesList />
    </PosSetupScreen>
  );
}
function TablesList() {
  return <PlacesList kind="tables" tables={useTablesSetup()} />;
}
export function PosWaitersPage() {
  return <PlacesScreen kind="waiters" />;
}
export function PosReadyNotesPage() {
  return <PlacesScreen kind="ready-notes" />;
}
export function PosVariantsPage() {
  return <PlacesScreen kind="variants" />;
}

function PlacesScreen({ kind }: { kind: ListKind }) {
  const config = CONFIG[kind];
  return (
    <PosSetupScreen permissions={config.view} title={config.title}>
      <PlacesList key={kind} kind={kind} />
      {/* Mahir 1.3 (8.5): the order types switch sits with the counters (the Counter's own setup). */}
      {kind === 'counters' ? <OrderTypesCard /> : null}
    </PosSetupScreen>
  );
}

type SwitchState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; enabled: boolean } | { status: 'no-read' };

/**
 * Mahir 1.3 (contract 6.3, 8.5; D-8, PKQ-99): "Car Service" on / off for this branch — off by default; a holder
 * of `pos.setup` (Owner, Manager) changes it with `PATCH /api/pos/settings`. The current value comes with the
 * Counter's start data (`GET /api/pos/start`, `pos.order.view`): there is no other read of the setting.
 */
export function OrderTypesCard() {
  const can = useCan();
  const toast = useToast();
  const canRead = can('pos.order.view');
  const canChange = can('pos.setup');
  const [state, setState] = useState<SwitchState>(canRead ? { status: 'loading' } : { status: 'no-read' });
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [token, setToken] = useState(0);
  useEffect(() => {
    if (!canRead) return undefined;
    let ignore = false;
    getPosStart().then(
      start => {
        if (!ignore) setState({ status: 'live', enabled: start.car_service_enabled === true });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [canRead, token]);

  async function change(next: boolean) {
    setSaving(true);
    setProblem(undefined);
    try {
      const saved = await updatePosSettings({ car_service_enabled: next });
      setState({ status: 'live', enabled: saved.car_service_enabled });
      toast.success({ title: `Car Service switched ${saved.car_service_enabled ? 'on' : 'off'}` });
    } catch (error) {
      setProblem(`Couldn't switch Car Service ${next ? 'on' : 'off'}: ${describePosError(error)}`);
    } finally {
      setSaving(false);
    }
  }

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading the order types…" rows={1} />;
  else if (state.status === 'error')
    body = (
      <ErrorState
        title="Couldn't load the order types"
        message={state.message}
        onRetry={() => {
          setState({ status: 'loading' });
          setToken(value => value + 1);
        }}
      />
    );
  else if (state.status === 'no-read') body = <p className="text-[13px] text-ink-muted">You need access to the Counter (POS orders) to see this setting.</p>;
  else
    body = (
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-ink">Car Service</span>
          <span className="block text-[12.5px] text-ink-secondary">Offered at the Counter as an order type; the car number is required on each order. Off by default.</span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={state.enabled}
          aria-label="Car Service"
          disabled={!canChange || saving}
          onClick={() => void change(!state.enabled)}
          className={`relative h-8 w-14 shrink-0 rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50 ${
            state.enabled ? 'bg-success-600' : 'bg-line-strong'
          }`}
        >
          <span aria-hidden="true" className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${state.enabled ? 'left-7' : 'left-1'}`} />
        </button>
      </div>
    );
  return (
    <Card title="Order types" data-testid="order-types-card">
      <div className="flex flex-col gap-2">
        {body}
        <ErrorBanner>{problem}</ErrorBanner>
      </div>
    </Card>
  );
}

function PlacesList({ kind, tables }: { kind: ListKind; tables?: TablesSetup }) {
  const config = CONFIG[kind];
  const can = useCan();
  const toast = useToast();
  const canManage = can(config.manage ?? 'pos.setup');
  const [search, setSearch] = useState('');
  const [active, setActive] = useState<ActiveFilter>('all');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const [rowError, setRowError] = useState<string>();
  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  // RCP-1 12.5: departments show their stock location (`location.view`; hidden without it).
  const showLocation = kind === 'departments' && can('location.view');
  const [locations, addLocation] = useStockLocations(showLocation);

  // Departments are part of the selling menu: their answers carry X-Menu-Version (6.3).
  const reload = useRef<() => void>(() => undefined);
  const version = useMenuVersion(() => {
    if (kind === 'departments' || kind === 'variants') reload.current();
  });
  const query = { search: applied, active: activeQuery(active), ...(tables && tables.hallId !== HALL_ALL ? { hall_id: tables.hallId } : {}) };
  const list = usePagedList<Row>(
    JSON.stringify({ kind, ...query }),
    async cursor => {
      const result = await listPlaces(kind, { ...query, limit: PLACES_PAGE_SIZE, cursor });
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
  const filtered = applied !== '' || active !== 'all' || 'hall_id' in query;
  // Mahir 9.2: "Sab 60" stays while a hall is chosen.
  const [tableCount, setTableCount] = useState<number | null>(null);
  const countNow = tables && !filtered && state.status === 'live' && !state.nextCursor ? rows.length : tableCount;
  if (countNow !== tableCount) setTableCount(countNow);

  /** A save answers its row: it replaces (or is put first) — the list is not read again (8.4). */
  function applySaved(saved: Row, menuVersion: string | null) {
    version.note(menuVersion);
    list.patch(current => upsertRow(current, saved));
  }

  async function save(values: NameFormValues, place?: TablePlace) {
    if (dialog?.kind === 'create') {
      const { data, menuVersion } = await createPlace<Row>(kind, {
        name: values.name,
        ...(config.withUrdu && values.name_ur !== null ? { name_ur: values.name_ur } : {}),
        ...(config.variant && values.letter ? { letter: values.letter } : {}),
        ...place,
        sort_order: values.sort_order,
      });
      applySaved(data, menuVersion);
      toast.success({ title: `${data.name} added` });
    } else if (dialog?.kind === 'edit') {
      const row = dialog.row;
      const patch = {
        ...(values.name !== row.name ? { name: values.name } : {}),
        ...(config.withUrdu && values.name_ur !== urduOf(row) ? { name_ur: values.name_ur } : {}),
        ...(config.variant && (values.letter ?? null) !== letterOf(row) ? { letter: values.letter ?? null } : {}),
        ...(place && 'seats' in row ? { ...(place.hall_id !== row.hall_id ? { hall_id: place.hall_id } : {}), ...(place.seats !== row.seats ? { seats: place.seats } : {}) } : {}),
        ...(values.sort_order !== row.sort_order ? { sort_order: values.sort_order } : {}),
      };
      if (Object.keys(patch).length > 0) {
        const { data, menuVersion } = await updatePlace<Row>(kind, row.id, patch);
        applySaved(data, menuVersion);
        toast.success({ title: `${data.name} saved` });
      }
    }
    setDialog(null);
    tables?.halls.retry();
  }

  async function setActiveFlag(row: Row, next: boolean) {
    setBusyId(row.id);
    setRowError(undefined);
    try {
      const { data, menuVersion } = await updatePlace<Row>(kind, row.id, { active: next });
      applySaved(data, menuVersion);
      toast.success({ title: `${data.name} switched ${next ? 'on' : 'off'}` });
      tables?.halls.retry();
    } catch (error) {
      setRowError(`Couldn't switch ${row.name} ${next ? 'on' : 'off'}: ${describePosError(error)}`);
    } finally {
      setBusyId(undefined);
    }
  }

  function switchOff(row: Row) {
    if (kind === 'departments' && 'active_item_count' in row && row.active_item_count > 0) {
      setDialog({ kind: 'off', row });
      return;
    }
    void setActiveFlag(row, false);
  }

  function openExisting(_id: string, name: string) {
    // The existing record may be switched off: show it whatever its state.
    setDialog(null);
    setActive('all');
    tables?.setHallId(HALL_ALL);
    setSearch(name);
  }

  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  const addLabel = config.addLabel ?? `Add ${config.one}`;
  const addButton = tables ? (
    <>
      <Button variant="secondary" onClick={() => tables.setDialog({ kind: 'HALL', row: null })}>
        + Hall
      </Button>
      <Button variant="secondary" onClick={() => tables.setDialog({ kind: 'BULK' })}>
        Bohat si tables
      </Button>
      <Button onClick={() => setDialog({ kind: 'create' })}>+ Table</Button>
    </>
  ) : (
    <Button onClick={() => setDialog({ kind: 'create' })}>
      {config.addLabel ? <PlusIcon className="h-4 w-4" /> : null}
      {addLabel}
    </Button>
  );
  let body;
  if (state.status === 'loading') body = <LoadingState label={`Loading ${config.title.toLowerCase()}…`} rows={4} />;
  else if (state.status === 'error') body = <ErrorState title={`Couldn't load ${config.title.toLowerCase()}`} message={state.message} onRetry={list.retry} />;
  else if (rows.length === 0 && !filtered) {
    body = (
      <EmptyState
        title={config.emptyTitle}
        message={config.emptyMessage}
        action={canManage && !tables ? addButton : undefined}
      />
    );
  } else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Nothing matches your search or filter.</p>;
  } else if (config.variant) {
    body = <VariantTable rows={rows as VariantRow[]} canManage={canManage} busyId={busyId} onEdit={row => setDialog({ kind: 'edit', row })} onSwitch={(row, next) => (next ? void setActiveFlag(row, true) : switchOff(row))} />;
  } else if (tables) {
    body = (
      <TablesTable setup={tables} rows={rows as DiningTable[]} canManage={canManage} busyId={busyId} onEdit={row => setDialog({ kind: 'edit', row })} onTables={list.retry} />
    );
  } else {
    body = (
      <Table>
        <TableHead>
          <TableRow>
            <TableHeaderCell>Name</TableHeaderCell>
            <TableHeaderCell className="w-24 text-right">Order</TableHeaderCell>
            {kind === 'departments' ? <TableHeaderCell className="w-28 text-right">Items</TableHeaderCell> : null}
            {showLocation ? <TableHeaderCell className="w-60">Stock location</TableHeaderCell> : null}
            <TableHeaderCell className="w-28">Status</TableHeaderCell>
            {canManage ? <TableHeaderCell className={kind === 'departments' ? 'w-[290px] text-right' : 'w-56 text-right'}>Actions</TableHeaderCell> : null}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map(row => (
            <tr key={row.id} data-testid={`place-row-${row.id}`}>
              <TableCell className="font-semibold">
                {row.name}
                {config.withUrdu ? <UrduText className="block font-normal">{urduOf(row)}</UrduText> : null}
              </TableCell>
              <TableCell className="text-right tabular-nums">{row.sort_order}</TableCell>
              {kind === 'departments' ? (
                <TableCell className="text-right tabular-nums">
                  {'active_item_count' in row ? plural(row.active_item_count, 'item', 'items') : '—'}
                </TableCell>
              ) : null}
              {showLocation ? (
                <TableCell>
                  <div className="flex items-center justify-between gap-2">
                    <StockLocationCell row={row as DepartmentRow} locations={locations} />
                    {canManage && locations !== null ? (
                      <Button size="xs" variant="secondary" onClick={() => setDialog({ kind: 'location', row: row as DepartmentRow })} aria-label={`Stock location of ${row.name}`}>
                        {(row as DepartmentRow).stock_location_id ? 'Change' : 'Link'}
                      </Button>
                    ) : null}
                  </div>
                </TableCell>
              ) : null}
              <TableCell>
                <OnOffBadge active={row.active} />
              </TableCell>
              {canManage ? (
                <TableCell className="text-right">
                  <div className={`flex justify-end gap-2 ${kind === 'departments' ? 'whitespace-nowrap' : ''}`}>
                    {/* Mahir 4.5 (issuance contract 4.5): which categories its station sees on "Mera stock" (pos.setup). */}
                    {kind === 'departments' && can('pos.setup') ? (
                      <Button size="xs" variant="secondary" onClick={() => setDialog({ kind: 'categories', row: row as DepartmentRow })} aria-label={`Mera stock categories of ${row.name}`}>
                        Mera stock
                      </Button>
                    ) : null}
                    <Button size="xs" variant="secondary" onClick={() => setDialog({ kind: 'edit', row })} aria-label={`Edit ${row.name}`}>
                      Edit
                    </Button>
                    {row.active ? (
                      <Button size="xs" variant="danger-text" loading={busyId === row.id} onClick={() => switchOff(row)} aria-label={`Switch off ${row.name}`}>
                        Switch off
                      </Button>
                    ) : (
                      <Button size="xs" variant="secondary" loading={busyId === row.id} onClick={() => void setActiveFlag(row, true)} aria-label={`Switch on ${row.name}`}>
                        Switch on
                      </Button>
                    )}
                  </div>
                </TableCell>
              ) : null}
            </tr>
          ))}
        </TableBody>
      </Table>
    );
  }

  const content = (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <SearchField
          label={`Search ${config.title.toLowerCase()}`}
          placeholder="Search by name"
          value={search}
          onChange={event => setSearch(event.target.value)}
          onClear={() => setSearch('')}
          className="w-[280px]"
        />
        <div className="w-[190px]">
          <Select label="Show" options={ACTIVE_OPTIONS} value={active} onChange={event => setActive(event.target.value as ActiveFilter)} />
        </div>
      </div>
      {config.note ? <p className="text-[12.5px] text-ink-muted">{config.note}</p> : null}
      <ErrorBanner>{rowError}</ErrorBanner>
      {body}
      {more && rows.length > 0 ? <LoadMore noun={config.title.toLowerCase()} state={more} onLoadMore={list.loadMore} /> : null}
    </>
  );

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title={tables ? 'Halls aur tables' : config.title}
        description={tables ? undefined : config.description}
        actions={
          canManage && (tables || (state.status === 'live' && (rows.length > 0 || filtered))) ? (
            <div className="flex flex-wrap gap-2">
              {config.variant ? <LinkSizesByNameButton onLinked={menuVersion => { version.note(menuVersion); list.retry(); }} /> : null}
              {addButton}
            </div>
          ) : undefined
        }
      />
      {tables ? (
        <div className="flex flex-wrap items-start gap-4">
          <HallsCard setup={tables} canManage={canManage} />
          <Panel label="Tables" className="flex basis-full flex-col gap-3 !p-3 lg:flex-[999_1_640px]">
            <HallChips setup={tables} total={tableCount} />
            {content}
          </Panel>
        </div>
      ) : (
        content
      )}
      {tables ? <TablesSetupDialogs setup={tables} onTables={list.retry} /> : null}
      {tables && (dialog?.kind === 'create' || dialog?.kind === 'edit') ? (
        <TableFormDialog
          setup={tables}
          row={dialog.kind === 'edit' ? (dialog.row as DiningTable) : null}
          onSubmit={save}
          onSwitch={(row, next) => {
            setDialog(null);
            void setActiveFlag(row, next);
          }}
          onOpenExisting={openExisting}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {!tables && (dialog?.kind === 'create' || dialog?.kind === 'edit') ? (
        <NameFormDialog
          title={dialog.kind === 'create' ? `New ${config.one}` : `Edit ${dialog.row.name}`}
          maxName={config.maxName}
          withUrdu={config.withUrdu === true}
          withLetter={config.variant === true}
          initial={dialog.kind === 'edit' ? { ...dialog.row, name_ur: urduOf(dialog.row), letter: letterOf(dialog.row) } : undefined}
          submitLabel={dialog.kind === 'create' ? addLabel.replace(/^New /, 'Add ') : 'Save'}
          onSubmit={save}
          onOpenExisting={openExisting}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'location' && locations !== null ? (
        <LinkLocationDialog
          row={dialog.row}
          rows={rows as DepartmentRow[]}
          locations={locations}
          onLocationCreated={addLocation}
          onSaved={(saved, menuVersion) => {
            applySaved(saved, menuVersion);
            setDialog(null);
            toast.success({ title: saved.stock_location_id ? `${saved.name} linked to its stock location` : `${saved.name} unlinked` });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'categories' ? (
        <StationCategoriesDialog
          row={dialog.row}
          locationName={dialog.row.stock_location_id ? (locations?.find(entry => entry.id === dialog.row.stock_location_id)?.name ?? null) : null}
          onSaved={saved => {
            setDialog(null);
            toast.success({ title: `${dialog.row.name}: Mera stock categories save ho gayin`, detail: saved.category_ids.length === 0 ? 'Koi category nahi: saara maal dikhega' : `${plural(saved.category_ids.length, 'category', 'categories')}` });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'off' ? (
        <ConfirmSwitchOffDialog
          title={`Switch off ${dialog.row.name}?`}
          message={
            <p>
              {plural(dialog.row.active_item_count, 'item', 'items')} (and deals that use them) will not be offered on the POS until you switch it
              on again.
            </p>
          }
          confirmLabel="Switch off"
          onConfirm={async () => {
            const { data, menuVersion } = await updatePlace<Row>(kind, dialog.row.id, { active: false });
            applySaved(data, menuVersion);
            setDialog(null);
            toast.success({ title: `${data.name} switched off` });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}

/** Mahir 3.1 (approved design): Order · Name · Urdu · Letter · Items using · Status (· actions). */
function VariantTable({
  rows,
  canManage,
  busyId,
  onEdit,
  onSwitch,
}: {
  rows: VariantRow[];
  canManage: boolean;
  busyId: string | undefined;
  onEdit: (row: VariantRow) => void;
  onSwitch: (row: VariantRow, next: boolean) => void;
}) {
  return (
    <Table>
      <TableHead>
        <TableRow>
          <TableHeaderCell className="w-20 text-right">Order</TableHeaderCell>
          <TableHeaderCell>Name</TableHeaderCell>
          <TableHeaderCell>Urdu</TableHeaderCell>
          <TableHeaderCell className="w-20">Letter</TableHeaderCell>
          <TableHeaderCell className="w-28 text-right">Items using</TableHeaderCell>
          <TableHeaderCell className="w-28">Status</TableHeaderCell>
          {canManage ? <TableHeaderCell className="w-56 text-right">Actions</TableHeaderCell> : null}
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map(row => (
          <tr key={row.id} data-testid={`place-row-${row.id}`}>
            <TableCell className="text-right tabular-nums">{row.sort_order}</TableCell>
            <TableCell className="font-semibold">{row.name}</TableCell>
            <TableCell>{row.name_ur ? <UrduText>{row.name_ur}</UrduText> : <span className="text-ink-muted">—</span>}</TableCell>
            <TableCell className="font-mono">{row.letter ?? <span className="font-sans text-ink-muted">—</span>}</TableCell>
            <TableCell className="text-right tabular-nums">{plural(row.items_using, 'item', 'items')}</TableCell>
            <TableCell>
              <OnOffBadge active={row.active} />
            </TableCell>
            {canManage ? (
              <TableCell className="text-right">
                <div className="flex justify-end gap-2">
                  <Button size="xs" variant="secondary" onClick={() => onEdit(row)} aria-label={`Edit ${row.name}`}>
                    Edit
                  </Button>
                  {row.active ? (
                    <Button size="xs" variant="danger-text" loading={busyId === row.id} onClick={() => onSwitch(row, false)} aria-label={`Switch off ${row.name}`}>
                      Switch off
                    </Button>
                  ) : (
                    <Button size="xs" variant="secondary" loading={busyId === row.id} onClick={() => onSwitch(row, true)} aria-label={`Switch on ${row.name}`}>
                      Switch on
                    </Button>
                  )}
                </div>
              </TableCell>
            ) : null}
          </tr>
        ))}
      </TableBody>
    </Table>
  );
}
