import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  EmptyState,
  ErrorState,
  getButtonClassName,
  Input,
  LoadingState,
  NoAccessState,
  PageIntro,
  Select,
  SummaryTiles,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  type SummaryTile,
} from '../../../design-system/components';
import { useAuth, useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatQuantity, karachiToday, unitLabel } from '../../../lib/format';
import { listLocations } from '../api';
import { orderLocationTree } from '../locations-tree';
import { PrintTable, ReportActions } from '../reports/shared';
import type { StockLocation } from '../types';
import { downloadClosingDayCsv, getClosingDay } from './api';
import { CLOSING_PATH, countScreenPath, dayText, kitchenSetOf, netRs, rsAmount, rsTone, signedRs } from './closing';
import { CountStatusBadge } from './CountStatusBadge';
import { describeCountError } from './messages';
import { COUNT_TYPE_LABELS, type ClosingDay, type ClosingDayQuery, type ClosingDayReason, type ClosingDayRow, type StockCountType } from './types';

const MAX_DAYS = 31;
type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; day: ClosingDay };

/** Days between two YYYY-MM-DD dates, both counted. */
function daysInRange(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

const NOT_COUNTED = (row: ClosingDayRow) => row.status === 'NOT_COUNTED' || row.status === 'STARTED';

/**
 * Din ka hisaab `/stock/count-day` (Mahir 4.7; design Day.dc.html; contract
 * 5.3, D-12): one day or up to 31 days, per location — the counts, their
 * difference lines, Kam / Zyada / Net Rs (`item.cost.view`) and the biggest
 * difference; locations without a daily count; and the reasons. Figures of a
 * waiting count are estimates ("≈"); posted ones are the stored values.
 * Owner / Manager (`count.finalise`).
 */
export function ClosingDayPage() {
  const can = useCan();
  if (!can('count.finalise')) {
    return <NoAccessState title="You don't have access to Daily reconciliation" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ClosingDayScreen showRs={can('item.cost.view')} />;
}

function ClosingDayScreen({ showRs }: { showRs: boolean }) {
  const { user } = useAuth();
  const today = karachiToday();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [locationId, setLocationId] = useState('');
  const [type, setType] = useState<StockCountType | ''>('');
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [loaded, setLoaded] = useState<Load & { key: string }>({ status: 'loading', key: '' });
  const [token, setToken] = useState(0);

  const rangeError = !from || !to ? 'Dono din chunein.' : from > to ? '"Kab se" pehle ka din ho.' : daysInRange(from, to) > MAX_DAYS ? `Zyada se zyada ${MAX_DAYS} din.` : undefined;
  const query = useMemo<ClosingDayQuery>(() => ({ date_from: from, date_to: to, location_id: locationId || undefined, count_type: type || undefined }), [from, to, locationId, type]);

  useEffect(() => {
    let ignore = false;
    listLocations().then(
      rows => {
        if (!ignore) setLocations(rows);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, []);

  const key = `${JSON.stringify(query)}#${token}`;
  useEffect(() => {
    if (rangeError) return;
    let ignore = false;
    getClosingDay(query).then(
      day => {
        if (!ignore) setLoaded({ status: 'live', day, key });
      },
      (error: unknown) => {
        if (!ignore) setLoaded({ status: 'error', message: describeCountError(error), key });
      },
    );
    return () => {
      ignore = true;
    };
  }, [query, rangeError, key]);
  // An answer for other filters is not shown: those filters are still loading.
  const state: Load = loaded.key === key ? loaded : { status: 'loading' };

  const kitchenSet = useMemo(() => kitchenSetOf(user, locations), [user, locations]);
  const places = orderLocationTree(locations).filter(row => kitchenSet === null || kitchenSet.has(row.location.id));
  const day = state.status === 'live' ? state.day : null;
  const rows = day?.rows ?? [];
  const reasons = day?.by_reason ?? [];
  const totals = day?.totals;
  const multiDay = from !== to;
  const estimated = totals?.estimated_included === true || rows.some(row => row.value_estimated === true);
  const rs = showRs && totals?.short_value !== undefined;
  // Tiles count places: a location with a daily and a surprise count is one location (QA 4.7 MINOR-3).
  const placeCount = (list: ClosingDayRow[]) => new Set(list.map(row => row.location_id)).size;
  const missingRows = rows.filter(NOT_COUNTED);
  const notCounted = [...new Set(missingRows.map(row => row.location_name))];
  const counted = rows.filter(row => !NOT_COUNTED(row));
  const withShort = counted.filter(row => row.short_value && rsTone(row.short_value) !== '');
  const withOver = counted.filter(row => row.over_value && rsTone(row.over_value) !== '');
  const locationsText = (n: number) => `${n} ${n === 1 ? 'location' : 'locations'}`;
  // One day: "N locations". A range: location-days, and the places among them.
  const missingText = totals
    ? multiDay
      ? `${totals.not_counted_locations} location-din (${locationsText(placeCount(missingRows))})`
      : locationsText(totals.not_counted_locations)
    : '';

  const tiles: SummaryTile[] = totals
    ? [
        { id: 'short', label: 'Kam nikla', value: rs ? rsAmount(totals.short_value, estimated) : withShort.length, note: rs ? locationsText(placeCount(withShort)) : `${withShort.length} ginti` },
        { id: 'over', label: 'Zyada nikla', value: rs ? rsAmount(totals.over_value, estimated) : withOver.length, note: rs ? locationsText(placeCount(withOver)) : `${withOver.length} ginti` },
        { id: 'net', label: rs ? 'Net' : 'Farq wali lines', value: rs ? netRs(totals.net_value, estimated) : totals.difference_lines, note: rs ? `${totals.difference_lines} farq wali lines` : '' },
        { id: 'missing', label: 'Ginti nahi hui', value: missingText, note: notCounted.join(', ') },
      ]
    : [];

  const rowName = (row: ClosingDayRow) => `${row.location_name}${row.count_type === 'SURPRISE' ? ` (${COUNT_TYPE_LABELS.SURPRISE})` : ''}`;
  const topText = (row: ClosingDayRow) =>
    row.top_item ? `${row.top_item.item_name} ${signedQty(row.top_item.difference_quantity)} ${unitLabel(row.top_item.base_uom)}` : '–';
  const money = (value: string | null | undefined, rowEstimated?: boolean | null) => signedRs(value, rowEstimated === true) ?? '–';

  let body: ReactNode;
  if (rangeError) body = <p className="px-4 py-8 text-center text-[13px] text-danger-700">{rangeError}</p>;
  else if (state.status === 'loading') body = <LoadingState label="Loading…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="Daily reconciliation nahi mila" message={state.message} onRetry={() => setToken(value => value + 1)} />;
  else if (rows.length === 0) body = <EmptyState title="In dinon mein koi location ya ginti nahi" message="Din ya filter badlein." />;
  else
    body = (
      <Table>
        <TableHead>
          <tr>
            {multiDay ? <TableHeaderCell>Din</TableHeaderCell> : null}
            <TableHeaderCell>Location</TableHeaderCell>
            <TableHeaderCell>Roz ki ginti</TableHeaderCell>
            <TableHeaderCell className="text-right">Farq wali lines</TableHeaderCell>
            {rs ? (
              <>
                <TableHeaderCell className="text-right">Kam Rs</TableHeaderCell>
                <TableHeaderCell className="text-right">Zyada Rs</TableHeaderCell>
                <TableHeaderCell className="text-right">Net Rs</TableHeaderCell>
              </>
            ) : null}
            <TableHeaderCell>Sab se bara farq</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {rows.map(row => (
            <TableRow key={`${row.business_date}:${row.location_id}:${row.count_id ?? row.status}`}>
              {multiDay ? <TableCell className="whitespace-nowrap">{dayText(row.business_date)}</TableCell> : null}
              <TableCell className="font-bold">{rowName(row)}</TableCell>
              <TableCell>
                <span className="flex flex-col items-start gap-0.5">
                  {NOT_COUNTED(row) ? (
                    <span className="inline-block whitespace-nowrap rounded-full bg-danger-50 px-2.5 py-0.5 text-[12px] font-bold text-danger-700">Ginti nahi hui</span>
                  ) : (
                    <CountStatusBadge status={row.status === 'FINALISED' ? 'FINALISED' : 'SUBMITTED'} />
                  )}
                  {row.status === 'STARTED' ? <span className="text-[12px] text-ink-muted">shuru hui, jama nahi</span> : null}
                  {row.count_id && row.count_number && !NOT_COUNTED(row) ? (
                    <Link to={countScreenPath(row.count_id)} className="text-[12px] font-semibold text-ink-muted underline-offset-2 hover:underline">
                      {row.count_number}
                    </Link>
                  ) : null}
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">{NOT_COUNTED(row) ? '–' : (row.difference_lines ?? '–')}</TableCell>
              {rs ? (
                <>
                  <TableCell className="whitespace-nowrap text-right tabular-nums">
                    <span className={rsTone(row.short_value)}>{NOT_COUNTED(row) ? '–' : money(row.short_value, row.value_estimated)}</span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums">
                    <span className={rsTone(row.over_value)}>{NOT_COUNTED(row) ? '–' : money(row.over_value, row.value_estimated)}</span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums">
                    <span className={rsTone(row.net_value)}>{NOT_COUNTED(row) ? '–' : money(row.net_value, row.value_estimated)}</span>
                  </TableCell>
                </>
              ) : null}
              <TableCell>{NOT_COUNTED(row) ? '–' : topText(row)}</TableCell>
            </TableRow>
          ))}
          {totals ? (
            <tr className="bg-canvas-sunken font-extrabold">
              {multiDay ? <td /> : null}
              <th scope="row" className="px-4 py-3 text-left text-sm">
                Kul
              </th>
              <td />
              <td className="px-4 py-3 text-right text-sm tabular-nums">{totals.difference_lines}</td>
              {rs ? (
                <>
                  <td className={`whitespace-nowrap px-4 py-3 text-right text-sm tabular-nums ${rsTone(totals.short_value)}`}>{money(totals.short_value, estimated)}</td>
                  <td className={`whitespace-nowrap px-4 py-3 text-right text-sm tabular-nums ${rsTone(totals.over_value)}`}>{money(totals.over_value, estimated)}</td>
                  <td className={`whitespace-nowrap px-4 py-3 text-right text-sm tabular-nums ${rsTone(totals.net_value)}`}>{money(totals.net_value, estimated)}</td>
                </>
              ) : null}
              <td />
            </tr>
          ) : null}
        </TableBody>
      </Table>
    );

  const reasonRs = rs && reasons.some(reason => reason.short_value !== undefined);
  // A null reason is named by the server: "Wajah baqi" (waiting lines) or "Purani ginti" (posted before 4.7).
  const reasonName = (reason: ClosingDayReason) => (reason.reason_id === null && reason.name === 'Wajah baqi' ? 'Wajah baqi (post nahi hui)' : reason.name);
  const printColumns = [
    ...(multiDay ? [{ label: 'Din', text: (row: ClosingDayRow) => dayText(row.business_date) }] : []),
    { label: 'Location', text: rowName },
    { label: 'Roz ki ginti', text: (row: ClosingDayRow) => (NOT_COUNTED(row) ? `Ginti nahi hui${row.status === 'STARTED' ? ' (shuru hui, jama nahi)' : ''}` : `${row.count_number ?? ''}`) },
    { label: 'Farq wali lines', numeric: true, text: (row: ClosingDayRow) => (NOT_COUNTED(row) ? '–' : String(row.difference_lines ?? '–')) },
    ...(rs
      ? [
          { label: 'Kam Rs', numeric: true, text: (row: ClosingDayRow) => (NOT_COUNTED(row) ? '–' : money(row.short_value, row.value_estimated)) },
          { label: 'Zyada Rs', numeric: true, text: (row: ClosingDayRow) => (NOT_COUNTED(row) ? '–' : money(row.over_value, row.value_estimated)) },
          { label: 'Net Rs', numeric: true, text: (row: ClosingDayRow) => (NOT_COUNTED(row) ? '–' : money(row.net_value, row.value_estimated)) },
        ]
      : []),
    { label: 'Sab se bara farq', text: (row: ClosingDayRow) => (NOT_COUNTED(row) ? '–' : topText(row)) },
  ];
  const title = `Daily reconciliation: ${multiDay ? `${dayText(from)} – ${dayText(to)}` : dayText(from)}`;

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title={title}
        description="Ek din (ya 31 din tak) ki saari closing ginti: kahan farq aaya, kitne Rs ka, aur kis wajah se. Jahan ginti nahi hui woh bhi dikhta hai."
        actions={
          <>
            <ReportActions
              describe={describeCountError}
              disabled={Boolean(rangeError) || rows.length === 0}
              download={() => downloadClosingDayCsv(query)}
              print={{ title, about: `${dayText(from)} se ${dayText(to)} tak`, table: <PrintTable<ClosingDayRow> label="Daily reconciliation print" rows={rows} columns={printColumns} /> }}
            />
            <Link to={CLOSING_PATH} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
              Closing Inventory
            </Link>
          </>
        }
      />
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="relative z-30 grid grid-cols-2 items-start gap-3 lg:grid-cols-4">
        <Input label="Kab se" type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} />
        <Input label="Kab tak" type="date" value={to} min={from || undefined} onChange={event => setTo(event.target.value)} error={rangeError} />
        <Select
          label="Location"
          value={locationId}
          options={[{ value: '', label: 'Sab' }, ...places.map(({ location, parent }) => ({ value: location.id, label: parent ? `${location.name} · ${parent.name}` : location.name }))]}
          onChange={event => setLocationId(event.target.value)}
        />
        <Select
          label="Qisam"
          value={type}
          options={[
            { value: '', label: 'Roz ki + Achanak' },
            { value: 'DAILY', label: COUNT_TYPE_LABELS.DAILY },
            { value: 'SURPRISE', label: COUNT_TYPE_LABELS.SURPRISE },
          ]}
          onChange={event => setType(event.target.value as StockCountType | '')}
        />
      </form>
      {tiles.length > 0 && !rangeError ? <SummaryTiles tiles={tiles} ariaLabel="Daily reconciliation summary" /> : null}
      <section aria-label="Locations">{body}</section>
      {!rangeError && state.status === 'live' && reasons.length > 0 ? (
        <section aria-label="Wajah ke hisab se" className="flex flex-col gap-2.5">
          <h2 className="text-[17px] font-extrabold text-ink">Wajah ke hisab se</h2>
          <Table>
            <TableHead>
              <tr>
                <TableHeaderCell>Wajah</TableHeaderCell>
                <TableHeaderCell className="text-right">Lines</TableHeaderCell>
                {reasonRs ? (
                  <>
                    <TableHeaderCell className="text-right">Kam Rs</TableHeaderCell>
                    <TableHeaderCell className="text-right">Zyada Rs</TableHeaderCell>
                    <TableHeaderCell className="text-right">Pichle 7 din</TableHeaderCell>
                  </>
                ) : null}
              </tr>
            </TableHead>
            <TableBody>
              {reasons.map(reason => (
                <TableRow key={reason.reason_id ?? 'none'}>
                  <TableCell className="font-bold">{reasonName(reason)}</TableCell>
                  <TableCell className="text-right tabular-nums">{reason.lines}</TableCell>
                  {reasonRs ? (
                    <>
                      <TableCell className={`whitespace-nowrap text-right tabular-nums ${rsTone(reason.short_value)}`}>{money(reason.short_value)}</TableCell>
                      <TableCell className={`text-right tabular-nums ${rsTone(reason.over_value)}`}>{money(reason.over_value)}</TableCell>
                      <TableCell className="text-right tabular-nums">{reason.reason_id === null ? '–' : (rsAmount(reason.last_7_days_value)?.replace(/^Rs /, '') ?? '–')}</TableCell>
                    </>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
      <p className="text-[13.5px] leading-5 text-ink-secondary">
        &quot;Jama, OK ka intezar&quot; wali ginti ke figure abhi andaza (≈) hain; cost post ke waqt lagegi. Post hone ke baad yahan pakke figure aate hain.
      </p>
    </div>
  );
}

/** "− 1.5" / "+ 2". */
function signedQty(value: string): string {
  const text = formatQuantity(value.replace(/^[-+]/, '')).text;
  return `${value.trim().startsWith('-') ? '−' : '+'} ${text}`;
}

