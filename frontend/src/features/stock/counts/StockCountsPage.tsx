import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  EmptyState,
  ErrorState,
  getButtonClassName,
  Input,
  LoadingState,
  NoAccessState,
  PageIntro,
  Select,
} from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { ClipboardListIcon } from '../../../design-system/icons';
import { useAuth, useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatTime, karachiToday } from '../../../lib/format';
import { applyLiveRow, LiveRowMemo, useLiveRows } from '../../../lib/live';
import { useMediaQuery } from '../../../lib/use-media-query';
import { listLocations } from '../api';
import { describeStockError } from '../format';
import { locationPath, orderLocationTree } from '../locations-tree';
import { PrintTable, ReportActions } from '../reports/shared';
import type { StockLocation } from '../types';
import { downloadCountsCsv, getClosingDay, listCounts } from './api';
import {
  CLOSING_DAY_PATH,
  countDay,
  countScreenPath,
  DAILY_LIST_PATH,
  dayText,
  keepsDailyList,
  kitchenSetOf,
  NEW_COUNT_PATH,
  rsTone,
  signedRs,
  typeText,
} from './closing';
import { CountStatusBadge } from './CountStatusBadge';
import { describeCountError } from './messages';
import { COUNT_STATUS_LABELS, COUNT_TYPE_LABELS, type ClosingDayRow, type StockCountStatus, type StockCountSummary, type StockCountType } from './types';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; counts: StockCountSummary[]; locations: StockLocation[] };

const STATUSES: readonly StockCountStatus[] = ['COUNTING', 'SUBMITTED', 'FINALISED', 'CANCELLED'];
const TYPES: readonly StockCountType[] = ['DAILY', 'SURPRISE'];

// Minimum widths hold the whole header word and figure; long names wrap. Below 1180 px the day moves under the
// number (the "Din" column goes), so the table fits a 1024 px screen without cutting a column.
const PLAIN_COLUMNS: ColumnDef[] = [
  { id: 'number', label: 'Number', required: true, minWidth: 120, defaultWidth: 132 },
  { id: 'day', label: 'Din', minWidth: 78, defaultWidth: 86 },
  { id: 'location', label: 'Location', minWidth: 88, defaultWidth: 170 },
  { id: 'type', label: 'Qisam', minWidth: 108, defaultWidth: 112 },
  { id: 'counted', label: 'Gine gaye', minWidth: 100, defaultWidth: 108, align: 'right' },
  { id: 'by', label: 'Kis ne', minWidth: 84, defaultWidth: 140 },
  { id: 'status', label: 'Halat', required: true, minWidth: 180, defaultWidth: 230 },
];
const withRsColumns = (columns: ColumnDef[]) =>
  columns.flatMap(column =>
    column.id === 'status'
      ? [
          { id: 'short', label: 'Kam Rs', minWidth: 112, defaultWidth: 116, align: 'right' } as ColumnDef,
          { id: 'over', label: 'Zyada Rs', minWidth: 100, defaultWidth: 108, align: 'right' } as ColumnDef,
          column,
        ]
      : [column],
  );
const COMPACT_COLUMNS = PLAIN_COLUMNS.filter(column => column.id !== 'day');
const COLUMN_SETS = {
  plain: PLAIN_COLUMNS,
  rs: withRsColumns(PLAIN_COLUMNS),
  plainCompact: COMPACT_COLUMNS,
  rsCompact: withRsColumns(COMPACT_COLUMNS),
};

/**
 * Closing Inventory `/stock/counts` (Mahir 4.7; design docs/design/mahir-4.7/Main.dc.html;
 * contract 5.1). Needs `count.view`; "Nayi ginti" needs `count.enter`. The list
 * never shows a book figure: Kam Rs / Zyada Rs only where the server sent them
 * (`count.finalise` + `item.cost.view`). The "Aaj ginti nahi hui" strip is the
 * finaliser's (`GET /day` for today, D-12). A ledger link `?q=CNT-…` shows that count.
 */
export function StockCountsPage() {
  const can = useCan();
  if (!can('count.view')) {
    return <NoAccessState title="You don't have access to Closing Inventory" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ClosingList canEnter={can('count.enter')} canFinalise={can('count.finalise')} showRs={can('count.finalise') && can('item.cost.view')} />;
}

function ClosingList({ canEnter, canFinalise, showRs }: { canEnter: boolean; canFinalise: boolean; showRs: boolean }) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const compact = !useMediaQuery('(min-width: 1180px)');
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const set = `${showRs ? 'rs' : 'plain'}${compact ? 'Compact' : ''}` as keyof typeof COLUMN_SETS;
  const settings = useTableSettings(`stock-counts-${set}`, COLUMN_SETS[set]);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [day, setDay] = useState('');
  const [locationId, setLocationId] = useState('');
  const [type, setType] = useState<StockCountType | ''>('');
  const [status, setStatus] = useState<StockCountStatus | ''>('');
  const query = useMemo(
    () => ({ business_date: day || undefined, location_id: locationId || undefined, count_type: type || undefined, status: status || undefined }),
    [day, locationId, type, status],
  );
  const fits = (count: StockCountSummary) =>
    (!day || countDay(count) === day) && (!locationId || count.location_id === locationId) && (!type || count.count_type === type) && (!status || count.status === status);
  const fitsRef = useRef(fits);
  useLayoutEffect(() => {
    fitsRef.current = fits;
  });

  /**
   * Live data (L2): another person's change of a count patches its row (status,
   * lines counted: never a quantity); a new count comes in at its place.
   */
  const [memo] = useState(() => new LiveRowMemo<StockCountSummary>());
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });
  useLiveRows('COUNT', {
    onData: event => {
      const row = event.fields as unknown as StockCountSummary;
      const shown = stateRef.current.status === 'live' ? stateRef.current.counts.find(count => count.id === row.id) : undefined;
      if (!memo.accept(row, shown)) return;
      // The stream's row carries no Rs: keep the figures the list answer had.
      const merged = shown ? { ...shown, ...row } : row;
      setState(current => (current.status === 'live' ? { ...current, counts: applyLiveRow(current.counts, merged, { fits: entry => fitsRef.current(entry), complete: true }) } : current));
    },
    onReset: () => setReloadToken(token => token + 1),
  });

  useEffect(() => {
    let ignore = false;
    async function load() {
      setState(current => (current.status === 'live' ? current : { status: 'loading' }));
      try {
        const [counts, locations] = await Promise.all([listCounts(query), listLocations()]);
        if (!ignore) setState({ status: 'live', counts: counts.map(count => memo.fresher(count)), locations });
      } catch (error) {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken, memo, query]);

  const locations = useMemo(() => (state.status === 'live' ? state.locations : []), [state]);
  const byId = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);
  const label = (count: { location_id: string; location_name: string }) => {
    const location = byId.get(count.location_id);
    return location ? locationPath(location, byId) : count.location_name;
  };
  const kitchenSet = useMemo(() => kitchenSetOf(user, locations), [user, locations]);
  const places = useMemo(
    () => orderLocationTree(locations).filter(row => kitchenSet === null || kitchenSet.has(row.location.id)),
    [locations, kitchenSet],
  );
  const counts = useMemo(() => (state.status === 'live' ? state.counts : []), [state]);
  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle ? counts.filter(count => [count.count_number, count.location_name, count.started_by_name ?? ''].some(text => text.toLowerCase().includes(needle))) : counts;
  }, [counts, search]);
  const filtered = Boolean(day || locationId || type || status || search);

  const rs = (value: string | null | undefined, estimated: boolean | undefined) => {
    const text = signedRs(value, estimated === true);
    return text === null ? '–' : text;
  };

  function cell(count: StockCountSummary, id: string): ReactNode {
    switch (id) {
      case 'number':
        return (
          <DataCell key={id} wrap className="py-1.5">
            <Link to={countScreenPath(count.id)} className="block font-bold text-ink underline-offset-2 hover:underline">
              {count.count_number}
            </Link>
            <span className="block text-[12px] text-ink-muted">{compact ? `${dayText(countDay(count))}, ${formatTime(count.created_at)}` : formatTime(count.created_at)}</span>
          </DataCell>
        );
      case 'day':
        return <DataCell key={id}>{dayText(countDay(count))}</DataCell>;
      case 'location':
        return (
          <DataCell key={id} wrap className="py-1.5" title={label(count)}>
            {label(count)}
          </DataCell>
        );
      case 'type':
        return (
          <DataCell key={id}>
            <TypeTag type={count.count_type ?? null} />
          </DataCell>
        );
      case 'counted':
        return (
          <DataCell key={id} numeric className="font-semibold">
            {count.counted_line_count} / {count.line_count}
          </DataCell>
        );
      case 'by':
        return (
          <DataCell key={id} wrap className="py-1.5">
            {count.started_by_name ?? '—'}
          </DataCell>
        );
      case 'short':
        return (
          <DataCell key={id} numeric>
            <span className={rsTone(count.short_value)}>{rs(count.short_value, count.value_estimated)}</span>
          </DataCell>
        );
      case 'over':
        return (
          <DataCell key={id} numeric>
            <span className={rsTone(count.over_value)}>{rs(count.over_value, count.value_estimated)}</span>
          </DataCell>
        );
      case 'status':
        return (
          <DataCell key={id} wrap className="py-1.5">
            <span className="flex flex-wrap items-center gap-1.5">
              <CountStatusBadge status={count.status} />
              {canFinalise && count.status === 'SUBMITTED' ? (
                <Link
                  to={countScreenPath(count.id)}
                  className={getButtonClassName({ variant: 'secondary', size: 'xs', className: 'whitespace-nowrap' })}
                  aria-label={`Dekhein aur post karein ${count.count_number}`}
                >
                  {compact ? 'Post karein' : 'Dekhein aur post karein'}
                </Link>
              ) : null}
            </span>
          </DataCell>
        );
      default:
        return null;
    }
  }

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Loading counts…" rows={6} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the counts" message={state.message} onRetry={() => setReloadToken(t => t + 1)} />;
  else if (rows.length === 0)
    body = filtered ? (
      <p className="px-4 py-10 text-center text-[13px] text-ink-muted">In filters mein koi ginti nahi. Din ya filter badlein.</p>
    ) : (
      <EmptyState
        icon={<ClipboardListIcon />}
        title="Abhi koi ginti nahi"
        message="Din band hone par har location ki ginti yahan aati hai."
        action={canEnter ? <Link to={NEW_COUNT_PATH} className={getButtonClassName({ size: 'sm' })}>New count</Link> : undefined}
      />
    );
  else if (isWide)
    body = (
      <DataTable settings={settings} ariaLabel="Closing counts" maxHeight="max(320px, calc(100dvh - 400px))">
        {rows.map(count => (
          <DataRow key={count.id} data-testid={`count-row-${count.id}`}>
            {settings.visibleColumns.map(column => cell(count, column.id))}
          </DataRow>
        ))}
      </DataTable>
    );
  else
    body = (
      <ul className="flex flex-col gap-2.5">
        {rows.map(count => (
          <li key={count.id} data-testid={`count-row-${count.id}`} className="rounded-card border border-line bg-canvas px-4 py-3 shadow-card">
            <Link to={countScreenPath(count.id)} className="flex flex-col gap-1.5">
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-semibold text-ink">{count.count_number}</span>
                <CountStatusBadge status={count.status} />
              </span>
              <span className="text-[13px] text-ink-secondary">
                {label(count)} · {dayText(countDay(count))} · {typeText(count.count_type)}
              </span>
              <span className="text-xs text-ink-muted">
                {count.counted_line_count} / {count.line_count} gine gaye{count.started_by_name ? ` · ${count.started_by_name}` : ''}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    );

  const about = [day ? dayText(day) : 'Sab din', locationId ? (byId.get(locationId)?.name ?? '') : 'Sab locations', type ? COUNT_TYPE_LABELS[type] : null, status ? COUNT_STATUS_LABELS[status] : null]
    .filter(Boolean)
    .join(' · ');
  const printHeader = ['Number', 'Din', 'Location', 'Qisam', 'Gine gaye', 'Kis ne', ...(showRs ? ['Kam Rs', 'Zyada Rs'] : []), 'Halat'];
  const printRows = rows.map(count => [
    count.count_number,
    countDay(count),
    label(count),
    typeText(count.count_type),
    `${count.counted_line_count} / ${count.line_count}`,
    count.started_by_name ?? '',
    ...(showRs ? [count.short_value ?? '', count.over_value ?? ''] : []),
    COUNT_STATUS_LABELS[count.status],
  ]);

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Closing Inventory"
        description="Din band hone par har location ki ginti. Ginne wala sirf ginti likhta hai; system ka stock aur Rs sirf Owner / Manager dekhte hain."
        actions={
          <>
            <ReportActions
              describe={describeCountError}
              disabled={rows.length === 0}
              download={() => downloadCountsCsv(query)}
              print={{
                title: 'Closing Inventory',
                about,
                table: (
                  <PrintTable<string[]>
                    label="Closing Inventory print"
                    rows={printRows}
                    columns={printHeader.map((heading, index) => ({ label: heading, numeric: heading.endsWith('Rs') || heading === 'Gine gaye', text: row => row[index] ?? '' }))}
                  />
                ),
              }}
            />
            {canFinalise ? (
              <Link to={CLOSING_DAY_PATH} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
                Daily reconciliation
              </Link>
            ) : null}
            {user && keepsDailyList(user) ? (
              <Link to={DAILY_LIST_PATH} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
                Roz ki list
              </Link>
            ) : null}
            {canEnter ? (
              <Link to={NEW_COUNT_PATH} className={getButtonClassName({ size: 'sm' })}>
                New count
              </Link>
            ) : null}
          </>
        }
      />
      {canFinalise ? <NotCountedToday canEnter={canEnter} /> : null}
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="relative z-30 grid grid-cols-2 items-start gap-3 lg:grid-cols-4">
        <Input label="Din" type="date" value={day} onChange={event => setDay(event.target.value)} />
        <Select
          label="Location"
          value={locationId}
          options={[{ value: '', label: 'Sab' }, ...places.map(({ location, parent }) => ({ value: location.id, label: parent ? `${location.name} · ${parent.name}` : location.name }))]}
          onChange={event => setLocationId(event.target.value)}
        />
        <Select
          label="Qisam"
          value={type}
          options={[{ value: '', label: 'Sab' }, ...TYPES.map(entry => ({ value: entry, label: COUNT_TYPE_LABELS[entry] }))]}
          onChange={event => setType(event.target.value as StockCountType | '')}
        />
        <Select
          label="Halat"
          value={status}
          options={[{ value: '', label: 'Sab' }, ...STATUSES.map(entry => ({ value: entry, label: COUNT_STATUS_LABELS[entry] }))]}
          onChange={event => setStatus(event.target.value as StockCountStatus | '')}
        />
      </form>
      {search ? (
        <p className="text-[13px] text-ink-secondary">
          Sirf <span className="font-semibold text-ink">{search}</span>{' '}
          <button
            type="button"
            className="font-semibold text-action underline-offset-2 hover:underline"
            onClick={() => {
              params.delete('q');
              setParams(params, { replace: true });
            }}
          >
            Sab dikhayein
          </button>
        </p>
      ) : null}
      <section aria-label="Closing Inventory" className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        {body}
      </section>
      <p className="text-[13.5px] leading-5 text-ink-secondary">
        {showRs ? 'Kam Rs / Zyada Rs sirf unhein dikhte hain jo cost dekh sakte hain; "≈" = jama ginti ka andaza, post par pakka hota hai. ' : ''}
        &quot;Roz ki&quot; ginti ek location ki ek din mein ek; &quot;Achanak&quot; ginti kabhi bhi.
      </p>
    </div>
  );
}

/** "Achanak" stands out as in the design; "Roz ki" and an old count are plain text. */
export function TypeTag({ type }: { type: StockCountType | null }) {
  if (type === 'SURPRISE') {
    return <span className="inline-block whitespace-nowrap rounded-full bg-warning-50 px-2.5 py-0.5 text-[12.5px] font-bold text-warning-700">{COUNT_TYPE_LABELS.SURPRISE}</span>;
  }
  return <span className={type ? '' : 'text-ink-muted'}>{typeText(type)}</span>;
}

type DayLoad = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: ClosingDayRow[] };

/** "Aaj (24 Dec) ginti nahi hui: …" — today's locations without a submitted or posted daily count (D-12). */
function NotCountedToday({ canEnter }: { canEnter: boolean }) {
  const today = karachiToday();
  const [state, setState] = useState<DayLoad>({ status: 'loading' });
  useEffect(() => {
    let ignore = false;
    getClosingDay({ date_from: today, date_to: today }).then(
      day => {
        if (!ignore) setState({ status: 'live', rows: day.rows.filter(row => row.status === 'NOT_COUNTED' || row.status === 'STARTED') });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeCountError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [today]);
  if (state.status === 'loading') return null;
  if (state.status === 'error') {
    return <p className="text-[13px] text-ink-muted">Aaj ki ginti ka hisaab nahi mila: {state.message}</p>;
  }
  if (state.rows.length === 0) return null;
  const names = [...new Set(state.rows.map(row => row.location_name))];
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card bg-warning-50 px-3.5 py-3 text-[14.5px] leading-6 text-ink">
      <span>
        <b>Aaj ({dayText(today)}) ginti nahi hui:</b> {names.join(', ')}.
      </span>
      {canEnter ? (
        <Link to={NEW_COUNT_PATH} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
          Abhi ginti shuru karein
        </Link>
      ) : null}
    </div>
  );
}
