import { useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Input,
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
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { ROLE_LABELS, type Role } from '../../../lib/auth-types';
import { addDays, formatDateTime, karachiDayKey } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { listMenuChanges, undoMenuChange } from '../api';
import { CATEGORY_COLOR_LABEL, categoryColorOf } from '../category-colors';
import { describePosError, menuFieldText } from '../messages';
import { formatRs } from '../money';
import { localDayRange, rangeErrors, rangeQuery, type LocalRange } from '../time-range';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import { timingText, type SellTiming } from '../timing';
import { MENU_CHANGE_TYPES, type MenuChangeRow, type MenuChangeType, type MenuFieldChange } from '../types';
import { SEARCH_DEBOUNCE_MS } from './PlacesPages';
import { ErrorBanner, PosSetupScreen } from './shared';
import { useMenuVersion } from './use-menu-version';

/**
 * Menu changes (`/pos-setup/changes`, docs/engineering/mahir-3.5-menu-changes-undo-contract.md): who changed what
 * on the menu, newest first, with Undo. Undo writes the old value back as a NEW change (history is never deleted);
 * the answer's two rows are put into the list in place (the undone row and the new undo row first) — the list is
 * not read again (ADR-0021). A newer MENU event (someone else's change) re-reads the first page.
 * Read: menu.manage or menu.price (D-2); price rows and the PRICE filter only with menu.price.
 */
export const CHANGES_PAGE_SIZE = 100;

type When = 'today' | 'week' | 'all' | 'custom';
const WHEN_OPTIONS: { value: When; label: string }[] = [
  { value: 'today', label: 'Aaj' },
  { value: 'week', label: 'Pichle 7 din' },
  { value: 'all', label: 'Sab waqt' },
  { value: 'custom', label: 'Apni tareekh' },
];

const TYPE_TEXT: Record<MenuChangeType, string> = {
  CATEGORY: 'Categories',
  ITEM: 'Items aur deals',
  SIZE: 'Sizes',
  ADDON_GROUP: 'Add-on groups',
  ADDON: 'Add-ons',
  VARIANT: 'Variants',
  DEPARTMENT: 'Departments',
  PRICE: 'Qeematein',
  BULK: 'Ikathi tabdeeli aur import',
  PRICE_GROUP: 'Price groups',
};

const ENTITY_TEXT: Record<MenuChangeRow['entity_type'], string> = {
  CATEGORY: 'Category',
  ITEM: 'Item / deal',
  SIZE: 'Size',
  ADDON_GROUP: 'Add-on group',
  ADDON: 'Add-on',
  VARIANT: 'Variant',
  DEPARTMENT: 'Department',
  SIZE_LINK: 'Sizes variant se jore',
  CATEGORY_ORDER: 'Categories ki tarteeb',
  BULK_EDIT: 'Bulk edit',
  IMPORT: 'Menu import',
  PRICE: 'Qeemat',
  PRICE_GROUP: 'Price group',
};
const PRICE_TEXT: Record<NonNullable<MenuChangeRow['price_target']>, string> = {
  SIZE: 'Qeemat',
  ADDON: 'Add-on qeemat',
  DEAL_OPTION: 'Deal choice extra',
  GROUP_PRICE: 'Group qeemat',
};

const keyOf = (row: Pick<MenuChangeRow, 'source' | 'id'>) => `${row.source}:${row.id}`;
const anchorOf = (source: MenuChangeRow['source'], id: string) => `menu-change-${source}-${id}`;

function presetRange(when: When, today: string): LocalRange | null {
  if (when === 'today') return localDayRange(today);
  if (when === 'week') return { from: `${addDays(today, -6)}T00:00`, to: `${today}T23:59` };
  return null;
}

const isTiming = (value: unknown): value is SellTiming =>
  typeof value === 'object' && value !== null && Array.isArray((value as SellTiming).days) && typeof (value as SellTiming).from === 'string';

/** One side of a field change as people read it (labels of referenced records, money, timing, on / off). */
export function changeValueText(change: MenuFieldChange, side: 'old' | 'new'): string {
  const label = side === 'old' ? change.old_label : change.new_label;
  const value = side === 'old' ? change.old : change.new;
  if (label) return label;
  switch (change.field) {
    case 'price':
      // Mahir 3.6b: only a group price is ever empty (the normal price applies).
      return typeof value === 'string' ? formatRs(value) : value === null ? 'Khali (normal qeemat)' : '—';
    case 'order_types':
      return Array.isArray(value) ? (value.length > 0 ? value.map(type => ORDER_TYPE_LABELS[type as OrderType] ?? String(type)).join(', ') : 'Koi nahi') : '—';
    case 'timing':
      return isTiming(value) ? timingText(value) : 'Har waqt';
    case 'prep_minutes':
      return typeof value === 'number' ? `${value} minute` : 'Aam had';
    case 'active':
      return value === true ? 'Chalu' : value === false ? 'Band' : '—';
    case 'available':
      return value === true ? 'Milta hai' : value === false ? 'Aaj nahi' : '—';
    case 'deal_parts':
      return typeof value === 'number' ? `${value} parts` : '—';
    case 'color': {
      const color = categoryColorOf(typeof value === 'string' ? value : null);
      return color ? CATEGORY_COLOR_LABEL[color] : 'Koi rang nahi';
    }
    case 'addon_group_ids':
      return Array.isArray(value) && value.length > 0 ? `${value.length} groups` : 'Koi nahi';
    case 'max_select':
      return value === null || value === undefined ? 'Koi hadd nahi' : String(value);
    case 'category_id':
    case 'department_id':
    case 'variant_id':
    case 'stock_location_id':
      return value === null || value === undefined ? 'Koi nahi' : 'Set';
    default:
      if (value === null || value === undefined || value === '') return '—';
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : JSON.stringify(value);
  }
}

function whatText(row: MenuChangeRow): { title: string; kind: string } {
  const kind = row.entity_type === 'PRICE' && row.price_target ? PRICE_TEXT[row.price_target] : ENTITY_TEXT[row.entity_type] ?? row.entity_type;
  const title = [row.parent_name, row.name].filter(Boolean).join(' · ');
  return { title: title || kind, kind: row.action === 'CREATE' ? `${kind} · naya` : kind };
}

const whoText = (row: MenuChangeRow) => row.changed_by_name ?? row.changed_by;
const roleText = (role: string) => ROLE_LABELS[role as Role] ?? role;

export function PosMenuChangesPage() {
  return (
    <PosSetupScreen permissions={['menu.manage', 'menu.price']} title="menu changes">
      <MenuChangesScreen />
    </PosSetupScreen>
  );
}

function MenuChangesScreen() {
  const can = useCan();
  const canPrice = can('menu.price');
  const [params] = useSearchParams();
  const initialSearch = params.get('search') ?? '';
  const [today] = useState(() => karachiDayKey(new Date()));
  // From the item page ("Changes"): that item's name over all time; otherwise today (the design's "Aaj").
  const [when, setWhen] = useState<When>(initialSearch ? 'all' : 'today');
  const [custom, setCustom] = useState<LocalRange>(() => localDayRange(today));
  const [actor, setActor] = useState('');
  const [type, setType] = useState<'' | MenuChangeType>('');
  const [search, setSearch] = useState(initialSearch);
  const [people, setPeople] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [undoing, setUndoing] = useState<MenuChangeRow | null>(null);
  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const reload = useRef<() => void>(() => undefined);
  const version = useMenuVersion(() => reload.current());

  const customErrors = when === 'custom' ? rangeErrors(custom) : {};
  const rangeInvalid = Object.keys(customErrors).length > 0;
  const local = when === 'custom' ? custom : presetRange(when, today);
  const range = local && !rangeInvalid ? rangeQuery(local) : {};
  const query = { ...range, actor_id: actor || undefined, type: type || undefined, search: applied || undefined };
  const list = usePagedList<MenuChangeRow>(
    rangeInvalid ? 'invalid' : JSON.stringify(query),
    async cursor => {
      if (rangeInvalid) return { rows: [], nextCursor: null };
      const result = await listMenuChanges({ ...query, limit: CHANGES_PAGE_SIZE, cursor });
      version.note(result.menuVersion);
      setPeople(current => notePeople(current, result.rows));
      return result;
    },
    describePosError,
  );
  useLayoutEffect(() => {
    reload.current = list.retry;
  });
  const state = list.state;
  const rows = state.status === 'live' ? state.rows : [];
  const shown = new Set(rows.map(keyOf));

  function undone(result: { undo: MenuChangeRow; undone: MenuChangeRow }) {
    list.patch(current => {
      const next = current.map(row => (keyOf(row) === keyOf(result.undone) ? result.undone : keyOf(row) === keyOf(result.undo) ? result.undo : row));
      return next.some(row => keyOf(row) === keyOf(result.undo)) ? next : [result.undo, ...next];
    });
  }
  /** A refusal tells the row's state now (no list re-read). */
  function refused(row: MenuChangeRow, error: unknown) {
    if (!(error instanceof ApiError)) return;
    const undoState = error.code === 'MENU_CHANGED_SINCE' ? 'CHANGED_SINCE' : error.code === 'MENU_CHANGE_NOT_UNDOABLE' ? 'NOT_UNDOABLE' : null;
    if (undoState) list.patch(current => current.map(entry => (keyOf(entry) === keyOf(row) ? { ...entry, undo_state: undoState } : entry)));
  }

  function jump(source: MenuChangeRow['source'], id: string) {
    const target = document.getElementById(anchorOf(source, id));
    target?.scrollIntoView?.({ block: 'center' });
    target?.focus();
  }

  const peopleOptions = [{ value: '', label: 'Sab log' }, ...[...people].map(([value, label]) => ({ value, label }))];
  const typeOptions = [
    { value: '', label: 'Sab cheezein' },
    ...MENU_CHANGE_TYPES.filter(entry => entry !== 'PRICE' || canPrice).map(entry => ({ value: entry, label: TYPE_TEXT[entry] })),
  ];
  const filtered = actor !== '' || type !== '' || applied !== '';
  const more = state.status === 'live' && state.nextCursor ? state.more : null;

  let body;
  if (rangeInvalid) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Tareekh theek karein, phir list aayegi.</p>;
  else if (state.status === 'loading') body = <LoadingState label="Loading menu changes…" />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the menu changes" message={state.message} onRetry={list.retry} />;
  else if (rows.length === 0 && !filtered) {
    body = (
      <EmptyState
        icon={<HistoryIcon />}
        title="Is waqt mein menu mein koi tabdeeli nahi"
        message="Naam, qeemat, timing, chalu / band — menu mein jo bhi badla jaye, yahan aata hai."
      />
    );
  } else if (rows.length === 0) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Nothing matches your search or filter.</p>;
  else {
    body = (
      <Table>
        <TableHead>
          <TableRow>
            <TableHeaderCell className="w-40">Waqt</TableHeaderCell>
            <TableHeaderCell className="w-40">Kis ne</TableHeaderCell>
            <TableHeaderCell>Kya</TableHeaderCell>
            <TableHeaderCell>Pehle → Ab</TableHeaderCell>
            <TableHeaderCell className="w-44">Undo</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map(row => {
            const what = whatText(row);
            return (
              <tr key={keyOf(row)} id={anchorOf(row.source, row.id)} tabIndex={-1} data-testid={`change-${row.id}`} className="align-top focus:bg-canvas-hover focus:outline-none">
                <TableCell className="whitespace-nowrap text-[12.5px] text-ink-secondary">{formatDateTime(row.changed_at)}</TableCell>
                <TableCell>
                  <span className="font-semibold">{whoText(row)}</span>
                  <span className="block text-[12px] text-ink-muted">{roleText(row.changed_by_role)}</span>
                </TableCell>
                <TableCell>
                  <span dir="auto" className="font-semibold">
                    {what.title}
                  </span>
                  <span className="block text-[12px] text-ink-muted">{what.kind}</span>
                </TableCell>
                <TableCell>
                  <ChangeList row={row} />
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <UndoCell row={row} onUndo={() => setUndoing(row)} />
                    {row.undo_of ? (
                      <LinkTo label="Undo of" shown={shown.has(`${row.source}:${row.undo_of}`)} onJump={() => jump(row.source, row.undo_of!)} />
                    ) : null}
                    {row.undone_by ? (
                      <LinkTo label="Undone by" shown={shown.has(`${row.source}:${row.undone_by}`)} onJump={() => jump(row.source, row.undone_by!)} />
                    ) : null}
                  </div>
                </TableCell>
              </tr>
            );
          })}
        </TableBody>
      </Table>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Menu changes"
        description="Undo purani value wapas likhta hai aur yeh bhi aik nayi tabdeeli ki tarah list mein aata hai; history kabhi delete nahi hoti. Agar us cheez ko baad mein phir badla gaya ho to Undo band."
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-[170px]">
          <Select label="Kab" options={WHEN_OPTIONS} value={when} onChange={event => setWhen(event.target.value as When)} />
        </div>
        {when === 'custom' ? (
          <>
            <div className="w-[210px]">
              <Input label="From" type="datetime-local" value={custom.from} onChange={event => setCustom(current => ({ ...current, from: event.target.value }))} error={customErrors.from} />
            </div>
            <div className="w-[210px]">
              <Input label="To" type="datetime-local" value={custom.to} onChange={event => setCustom(current => ({ ...current, to: event.target.value }))} error={customErrors.to} />
            </div>
          </>
        ) : null}
        <div className="w-[190px]">
          <Select label="Kis ne" options={peopleOptions} value={actor} onChange={event => setActor(event.target.value)} />
        </div>
        <div className="w-[200px]">
          <Select label="Kya" options={typeOptions} value={type} onChange={event => setType(event.target.value as '' | MenuChangeType)} />
        </div>
        <SearchField
          label="Search changes"
          placeholder="Item, size, category, add-on ka naam"
          value={search}
          onChange={event => setSearch(event.target.value)}
          onClear={() => setSearch('')}
          className="w-[300px] max-w-full"
        />
      </div>
      {body}
      {more && rows.length > 0 ? <LoadMore noun="changes" state={more} onLoadMore={list.loadMore} /> : null}
      {undoing ? (
        <UndoDialog
          row={undoing}
          onClose={() => setUndoing(null)}
          onRefused={error => refused(undoing, error)}
          onDone={(result, menuVersion) => {
            version.note(result.menu_version ?? menuVersion);
            undone(result);
            setUndoing(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** The people seen in the rows read (there is no staff list for this screen), kept across filters. */
function notePeople(seen: ReadonlyMap<string, string>, rows: readonly MenuChangeRow[]): ReadonlyMap<string, string> {
  if (rows.every(row => seen.has(row.changed_by))) return seen;
  const next = new Map(seen);
  for (const row of rows) if (!next.has(row.changed_by)) next.set(row.changed_by, `${whoText(row)} (${roleText(row.changed_by_role)})`);
  return next;
}

function ChangeList({ row }: { row: MenuChangeRow }) {
  if (row.changes.length === 0) {
    let text = 'Naya banaya';
    if (row.action === 'IMPORT' || row.entity_type === 'IMPORT') text = 'Import se aaya';
    else if (row.entity_type === 'SIZE_LINK' || row.entity_type === 'CATEGORY_ORDER') text = row.count !== null ? `${row.count} records` : 'Ikathi tabdeeli';
    // Mahir 3.6a (B-4): one row per bulk save; its prices are listed (and undone) as their own rows.
    else if (row.entity_type === 'BULK_EDIT') text = row.count !== null ? `${row.count} tabdeeliyan ek save mein` : 'Ikathi tabdeeli';
    return <span className="text-[13px] text-ink-secondary">{text}</span>;
  }
  return (
    <ul className="flex flex-col gap-0.5 text-[13px]">
      {row.changes.map(change => (
        <li key={change.field}>
          <span className="text-ink-muted">{menuFieldText(change.field)}: </span>
          <span dir="auto" className="tabular-nums text-ink-secondary">
            {changeValueText(change, 'old')}
          </span>
          {' → '}
          <b dir="auto" className="tabular-nums text-ink">
            {changeValueText(change, 'new')}
          </b>
        </li>
      ))}
    </ul>
  );
}

function UndoCell({ row, onUndo }: { row: MenuChangeRow; onUndo: () => void }) {
  switch (row.undo_state) {
    case 'AVAILABLE':
      return (
        <Button variant="secondary" size="xs" onClick={onUndo} aria-label={`Undo: ${whatText(row).title}`}>
          Undo
        </Button>
      );
    case 'UNDONE':
      return <Badge tone="info">Undo ho chuka</Badge>;
    case 'CHANGED_SINCE':
      return <Badge tone="warning">Baad mein badla</Badge>;
    case 'FORBIDDEN':
      return <Badge>Ijazat nahi</Badge>;
    default:
      return <Badge>Undo nahi hota</Badge>;
  }
}

function LinkTo({ label, shown, onJump }: { label: string; shown: boolean; onJump: () => void }) {
  if (!shown) return <span className="text-[12px] text-ink-muted">{label}: list mein neeche / purani</span>;
  return (
    <button type="button" onClick={onJump} className="text-[12px] font-semibold text-ink-secondary underline hover:text-ink">
      {label} — dekhein
    </button>
  );
}

function UndoDialog({
  row,
  onClose,
  onDone,
  onRefused,
}: {
  row: MenuChangeRow;
  onClose: () => void;
  onDone: (result: { menu_version: string; undo: MenuChangeRow; undone: MenuChangeRow }, menuVersion: string | null) => void;
  onRefused: (error: unknown) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const what = whatText(row);

  async function confirm() {
    setBusy(true);
    setError(undefined);
    try {
      const { data, menuVersion } = await undoMenuChange(row.source, row.id);
      onDone(data, menuVersion);
      toast.success({ title: data.already_undone ? 'Yeh pehle hi undo ho chuka tha' : `Undo ho gaya: ${what.title}` });
    } catch (failure) {
      setBusy(false);
      setError(describePosError(failure));
      onRefused(failure);
    }
  }

  return (
    <Modal
      open
      size="small"
      title="Undo karein?"
      icon={<HistoryIcon className="h-[18px] w-[18px] text-ink-secondary" />}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Rehne dein
          </Button>
          <Button onClick={() => void confirm()} loading={busy}>
            Undo karein
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13.5px] text-ink-secondary">
        <p>
          <b className="text-ink" dir="auto">
            {what.title}
          </b>{' '}
          ({what.kind}) — yeh wapas likha jayega:
        </p>
        <ul aria-label="Wapas likha jayega" className="flex flex-col gap-1 rounded-control border border-line bg-canvas-sunken px-3 py-2">
          {row.changes.map(change => (
            <li key={change.field}>
              <span className="text-ink-muted">{menuFieldText(change.field)}: </span>
              <span dir="auto">{changeValueText(change, 'new')}</span>
              {' → '}
              <b dir="auto" className="text-ink">
                {changeValueText(change, 'old')}
              </b>
            </li>
          ))}
        </ul>
        <p>Yeh bhi aik nayi tabdeeli ki tarah list mein aayega; history kabhi delete nahi hoti.</p>
        <ErrorBanner>{error}</ErrorBanner>
      </div>
    </Modal>
  );
}
