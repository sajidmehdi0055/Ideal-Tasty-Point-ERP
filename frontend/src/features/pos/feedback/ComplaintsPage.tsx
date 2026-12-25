import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, getButtonClassName, LoadingState, LoadMore, NoAccessState, PageIntro, SearchField, SummaryTiles } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { isValidCalendarDate } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { useCsvDownload } from '../../stock/reports/shared';
import { describePosError } from '../messages';
import { Field, FIELD, Sheet } from '../reports/sales-parts';
import { downloadComplaintsCsv, getComplaint, getComplaintSummary, listComplaints, listComplaintStaff } from './api';
import { ComplaintDetail } from './ComplaintDetail';
import { CATEGORY, NOBODY, optionsOf, PRIORITY, STATUS, statusOf, whenText } from './labels';
import type { ComplaintDetailData, ComplaintFilters, ComplaintRow, ComplaintSummary, StaffMember } from './types';

/**
 * Shikayatein `/pos/complaints` (Mahir 9.1; design docs/design/mahir-9.1/Main.dc.html; `complaint.view`): the
 * counters, the filtered list and, with `?id=`, one complaint beside it (its own view below 1280 px).
 */
export function ComplaintsPage() {
  if (!can(useCurrentUser(), 'complaint.view')) {
    return <NoAccessState title="You don't have access to Shikayatein" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ComplaintsScreen />;
}

type Choices = Record<'status' | 'category' | 'priority' | 'assigned_to', string>;
const NO_CHOICE: Choices = { status: '', category: '', priority: '', assigned_to: '' };
const COUNTERS = [
  ['open', 'OPEN'],
  ['in_progress', 'IN_PROGRESS'],
  ['overdue', 'OVERDUE'],
  ['resolved', 'RESOLVED'],
  ['closed', 'CLOSED'],
] as const;

function dateProblem({ from, to }: { from: string; to: string }): string | undefined {
  if (from === '' && to === '') return undefined;
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to)) return 'Dono din chunein; tab tak list pehle wali hai.';
  return from > to ? 'Pehla din aakhri din ke baad nahi ho sakta.' : undefined;
}

function ComplaintsScreen() {
  const user = useCurrentUser();
  const canManage = can(user, 'complaint.manage');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const openId = params.get('id');
  const wide = useMediaQuery('(min-width: 1280px)');
  const phone = !useMediaQuery('(min-width: 768px)');
  const ownView = openId !== null && !wide;

  const [search, setSearch] = useState('');
  const settled = useDebouncedValue(search.trim(), 300);
  const [choices, setChoices] = useState(NO_CHOICE);
  const [dates, setDates] = useState({ from: '', to: '' });
  // The dates asked for: a half-typed range is not sent.
  const [range, setRange] = useState(dates);
  const { status, ...others } = choices;
  const base = { ...others, ...range, search: settled } as ComplaintFilters;
  const filters = { ...base, status } as ComplaintFilters;
  const filtered = Object.values(filters).some(Boolean);

  const list = usePagedList<ComplaintRow>(`complaints-${JSON.stringify(filters)}`, cursor => listComplaints(filters, cursor), describePosError);
  const summary = usePagedList<ComplaintSummary>(`summary-${JSON.stringify(base)}`, async () => ({ rows: [await getComplaintSummary(base)], nextCursor: null }), describePosError);
  const staffList = usePagedList<StaffMember>('staff', async () => ({ rows: (await listComplaintStaff()).items, nextCursor: null }), describePosError);
  const one = usePagedList<ComplaintDetailData>(`one-${openId ?? ''}`, async () => ({ rows: openId ? [await getComplaint(openId)] : [], nextCursor: null }), describePosError);
  const csv = useCsvDownload(() => downloadComplaintsCsv(filters), describePosError);
  const staff = staffList.state.status === 'live' ? staffList.state.rows : [];
  const counts = summary.state.status === 'live' ? summary.state.rows[0] : undefined;
  const { state } = list;

  function readAgain() {
    list.retry();
    summary.retry();
  }
  const choose = (name: keyof Choices, value: string) => setChoices(current => ({ ...current, [name]: value }));
  function chooseDate(part: 'from' | 'to', value: string) {
    const next = { ...dates, [part]: value };
    setDates(next);
    if (!dateProblem(next)) setRange(next);
  }
  const select = (name: keyof Choices, label: string, all: string, options: { value: string; label: string }[]) => (
    <div className="min-w-[132px] flex-1 sm:flex-none">
      <select aria-label={label} className={FIELD} value={choices[name]} onChange={event => choose(name, event.target.value)}>
        <option value="">{all}</option>
        {options.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
  const open = (row: ComplaintRow) => void navigate(`/pos/complaints?id=${encodeURIComponent(row.id)}`);
  const problem = dateProblem(dates);

  // The cells; on a phone they stand two in a column, so the status is seen without scrolling.
  const number = (row: ComplaintRow) => (
    <Link
      to={`/pos/complaints?id=${encodeURIComponent(row.id)}`}
      aria-current={row.id === openId ? 'true' : undefined}
      onClick={event => event.stopPropagation()}
      className="rounded-control font-bold whitespace-nowrap text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
    >
      {row.complaint_no}
    </Link>
  );
  const about = (row: ComplaintRow) => `${CATEGORY[row.category]}${row.order ? ` · Order ${row.order.order_number}` : ''}`;
  const priority = (row: ComplaintRow) => <Badge tone={PRIORITY[row.priority].tone}>{PRIORITY[row.priority].label}</Badge>;
  const statusBadge = (row: ComplaintRow) => <Badge tone={statusOf(row).tone}>{statusOf(row).label}</Badge>;
  const due = (row: ComplaintRow) => (row.due_at ? whenText(row.due_at) : '—');

  let rows;
  if (state.status === 'loading') rows = <LoadingState label="Shikayatein aa rahi hain…" rows={5} />;
  else if (state.status === 'error') rows = <ErrorState title="Shikayatein nahi khul sakin" message={state.message} onRetry={list.retry} />;
  else if (state.rows.length === 0) rows = <EmptyState title="Koi shikayat nahi" message={filtered ? 'Filter badal kar dekhein.' : 'Abhi tak koi shikayat darj nahi hui.'} />;
  else
    rows = (
      <>
        <Sheet<ComplaintRow>
          label="Shikayatein"
          minWidth={phone ? '' : 'min-w-[660px]'}
          rows={state.rows}
          rowKey={row => row.id}
          onRow={open}
          isSelected={row => row.id === openId}
          columns={
            phone
              ? [
                  { label: 'Number', width: '34%', render: row => <TwoLines main={number(row)} sub={statusBadge(row)} /> },
                  { label: 'Shikayat', width: '40%', render: row => <TwoLines main={row.subject} sub={[row.contact_name ?? row.contact_phone, about(row)].filter(Boolean).join(' · ')} /> },
                  { label: 'Kab tak', width: '26%', render: row => <TwoLines main={due(row)} sub={priority(row)} /> },
                ]
              : [
                  { label: 'Number', width: '12%', render: number },
                  { label: 'Customer', width: '20%', render: row => <TwoLines main={<strong>{row.contact_name ?? row.contact_phone ?? '—'}</strong>} sub={row.contact_name ? row.contact_phone : null} /> },
                  { label: 'Shikayat', width: '28%', render: row => <TwoLines main={row.subject} sub={about(row)} /> },
                  { label: 'Ahmiyat', width: '12%', render: priority },
                  { label: 'Halat', width: '16%', render: statusBadge },
                  { label: 'Kab tak', width: '12%', render: due },
                ]
          }
        />
        {state.nextCursor ? <LoadMore noun="shikayatein" state={state.more} onLoadMore={list.loadMore} /> : null}
      </>
    );

  const detail = one.state.status === 'live' ? one.state.rows[0] : undefined;
  const detailView =
    openId === null ? null : detail ? (
      <ComplaintDetail
        key={detail.id}
        detail={detail}
        staff={staff}
        canManage={canManage}
        ownView={ownView}
        onDetail={next => {
          one.patch(() => [next]);
          readAgain();
        }}
      />
    ) : (
      <div className="rounded-card border border-line bg-canvas shadow-card">
        {one.state.status === 'error' ? <ErrorState title="Shikayat nahi khul saki" message={one.state.message} onRetry={one.retry} /> : <LoadingState label="Shikayat aa rahi hai…" rows={4} />}
      </div>
    );

  if (ownView) {
    return (
      <div className="flex flex-col gap-3">
        <Link to="/pos/complaints" className={getButtonClassName({ variant: 'secondary', className: 'self-start' })}>
          ← Sab shikayatein
        </Link>
        {detailView}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Shikayatein"
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                readAgain();
                one.retry();
              }}
            >
              Dobara dekhein
            </Button>
            <Button variant="secondary" loading={csv.downloading} disabled={state.status !== 'live' || state.rows.length === 0} onClick={() => void csv.exportCsv()}>
              CSV
            </Button>
            {canManage ? (
              <Link to="/pos/complaints/new" className={getButtonClassName()}>
                + Nayi shikayat
              </Link>
            ) : null}
          </>
        }
      />
      <SummaryTiles
        ariaLabel="Shikayatein ki ginti"
        columns={5}
        tiles={COUNTERS.map(([id, key]) => ({ id, label: STATUS[key].label, value: counts ? counts[id] : '—', tone: id === 'overdue' && counts && counts.overdue > 0 ? 'danger' : 'default' }))}
      />
      {summary.state.status === 'error' ? <p role="alert" className="text-[13px] text-danger-700">Ginti nahi aa saki. {summary.state.message}</p> : null}
      <div className={openId === null ? '' : 'grid grid-cols-[minmax(0,1fr)_340px] items-start gap-4'}>
        <section aria-label="Shikayatein ki list" className="min-w-0 overflow-hidden rounded-card border border-line bg-canvas shadow-card">
          <form role="search" aria-label="Filters" onSubmit={event => event.preventDefault()} className="flex flex-wrap items-end gap-2.5 border-b border-line p-3">
            <SearchField label="Talash" placeholder="Number, order, naam ya phone" maxLength={60} value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="min-w-0 flex-[1_1_270px]" />
            {select('status', 'Halat', 'Sab halat', optionsOf(STATUS))}
            {select('category', 'Qism', 'Sab qismein', optionsOf(CATEGORY))}
            {select('assigned_to', 'Zimmedar', 'Sab staff', [{ value: 'none', label: NOBODY }, ...staff.map(person => ({ value: person.id, label: person.name }))])}
            {select('priority', 'Ahmiyat', 'Sab ahmiyat', optionsOf(PRIORITY))}
            <Field label="Din se">
              <input type="date" className={FIELD} value={dates.from} onChange={event => chooseDate('from', event.target.value)} />
            </Field>
            <Field label="Din tak">
              <input type="date" className={FIELD} value={dates.to} onChange={event => chooseDate('to', event.target.value)} />
            </Field>
            {problem ? <p role="alert" className="w-full text-[13px] font-medium text-danger-700">{problem}</p> : null}
            {staffList.state.status === 'error' ? <p role="alert" className="w-full text-[13px] text-danger-700">Staff ki list nahi aa saki. {staffList.state.message}</p> : null}
          </form>
          {rows}
        </section>
        {detailView}
      </div>
    </div>
  );
}

/** A table cell's text with a muted second line; shared with the reviews. */
export function TwoLines({ main, sub }: { main: ReactNode; sub: ReactNode }) {
  return (
    <div className="break-words">
      {main}
      {sub ? <div className="text-[13px] text-ink-muted">{sub}</div> : null}
    </div>
  );
}
