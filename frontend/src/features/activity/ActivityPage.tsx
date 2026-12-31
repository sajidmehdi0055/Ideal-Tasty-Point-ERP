import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Badge, Button, EmptyState, ErrorState, getButtonClassName, Input, LoadingState, LoadMore, NoAccessState, Select, type BadgeTone,
} from '../../design-system/components';
import { HistoryIcon } from '../../design-system/icons';
import { useCurrentUser } from '../../lib/auth';
import { can, ROLE_LABELS, type Role } from '../../lib/auth-types';
import { addDays, formatDate } from '../../lib/format';
import { useDebouncedValue, usePagedList } from '../../lib/paging';
import { useCsvDownload } from '../../lib/use-csv-download';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { useMediaQuery } from '../../lib/use-media-query';
import { clock } from '../pos/reports/sales-format';
import { localDayRange, rangeErrors, rangeQuery, type LocalRange } from '../pos/time-range';
import { describeActivityError, downloadActivity, listActivity, listPeople, readCounts } from './api';
import { SECTIONS, type ActivityKind, type ActivityRow, type SectionChoice } from './types';
import { useKarachiDay } from './use-karachi-day';
import { useRefreshOnReturn } from './use-refresh-on-return';

/**
 * Users → Activity (`/admin/activity`, docs/design/mahir-11.1/Main.dc.html, contract 7): who did what, newest first.
 * Read only. Needs `activity.view`; a section shows only with the person's own view code for it (the server decides,
 * this page only leaves out what it would refuse). Opening a row makes no request.
 */
type When = 'today' | 'yesterday' | 'week' | 'custom';
const WHEN_OPTIONS: { value: When; label: string }[] = [
  { value: 'today', label: 'Aaj' },
  { value: 'yesterday', label: 'Kal' },
  { value: 'week', label: 'Pichle 7 din' },
  { value: 'custom', label: 'Apni tareekh' },
];
const KIND_OPTIONS = [
  { value: '', label: 'Sab kaam' },
  { value: 'CREATE', label: 'Naya banaya' },
  { value: 'CHANGE', label: 'Badla' },
  { value: 'CANCEL', label: 'Cancel ya wapsi' },
  { value: 'DECIDE', label: 'Manzoor ya radd' },
  { value: 'LOGIN', label: 'Login' },
];
const TAGS: Record<ActivityKind, { label: string; tone: BadgeTone }> = {
  CREATE: { label: 'Naya', tone: 'success' },
  CHANGE: { label: 'Badla', tone: 'warning' },
  CANCEL: { label: 'Cancel', tone: 'danger' },
  DECIDE: { label: 'Manzoor', tone: 'info' },
  LOGIN: { label: 'Login', tone: 'neutral' },
  OTHER: { label: 'Print', tone: 'neutral' },
};
const IMPORTANT_TITLE = 'Khaas kaam: cancel, discount, qeemat, stock, ijazat, ghalat login, rider ne slip se kam diye';
/** From here the details stand beside the list; below it they open under the row. */
const ASIDE_QUERY = '(min-width: 1200px)';
const SEARCH_DEBOUNCE_MS = 300;

function localRangeOf(when: When, today: string, custom: LocalRange): LocalRange {
  if (when === 'custom') return custom;
  if (when === 'yesterday') return localDayRange(addDays(today, -1));
  if (when === 'week') return { from: `${addDays(today, -6)}T00:00`, to: `${today}T23:59` };
  return localDayRange(today);
}
const sectionLabel = (row: ActivityRow) => SECTIONS.find(section => section.code === row.section)?.label ?? row.section;
/** "Main store", or on a login the address the server saw (which computer it was is not recorded). */
const placeOf = (row: ActivityRow) => [row.where, row.ip ? `IP ${row.ip}` : null].filter(Boolean).join(' · ');
const trailPath = (number: string) => `/admin/activity/order-trail?number=${number}`;

export function ActivityPage() {
  const user = useCurrentUser();
  const sections = SECTIONS.filter(section => section.permissions.every(code => can(user, code)) && (!section.anyOf || section.anyOf.some(code => can(user, code))));
  if (!can(user, 'activity.view') || user.role === 'KITCHEN' || user.role === 'STATION' || sections.length === 0) {
    return <NoAccessState title="You don't have access to Activity" who="an Owner" />;
  }
  return <ActivityContent sections={sections} canTrail={can(user, 'pos.order.view')} />;
}

function ActivityContent({ sections, canTrail }: { sections: typeof SECTIONS; canTrail: boolean }) {
  const { today, check: checkDay } = useKarachiDay();
  const [when, setWhen] = useState<When>('today');
  const [custom, setCustom] = useState<LocalRange | null>(null);
  const [person, setPerson] = useState('');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const [section, setSection] = useState<SectionChoice>('important');
  const [opened, setOpened] = useState<string | null>(null);
  const beside = useMediaQuery(ASIDE_QUERY);
  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);

  const own = custom ?? localDayRange(today);
  const errors = when === 'custom' ? rangeErrors(own) : {};
  const invalid = Object.keys(errors).length > 0;
  const local = localRangeOf(when, today, own);
  const base = { ...(invalid ? {} : rangeQuery(local)), kind: kind || undefined, person: person || undefined };
  const filters = { ...base, section, search: applied || undefined };
  const list = usePagedList<ActivityRow>(
    invalid ? 'invalid' : JSON.stringify(filters),
    async cursor => (invalid ? { rows: [], nextCursor: null } : listActivity(filters, cursor)),
    describeActivityError,
  );
  const people = useKeyedLoad('people', listPeople, describeActivityError);
  const { state } = list;
  // After the list, in a request of its own; a new section needs no new count.
  const [listed, setListed] = useState(false);
  if (state.status !== 'loading' && !listed) setListed(true);
  const countsKey = !listed || invalid ? null : JSON.stringify(base);
  const counts = useKeyedLoad(countsKey, () => readCounts(base), describeActivityError);
  const refresh = () => {
    // "Aaj", "Kal" and "Pichle 7 din" of a new day are other filters: the list and the counts are read again by themselves.
    if ((checkDay() && when !== 'custom') || invalid) return;
    list.retry();
    counts.retry();
  };
  useRefreshOnReturn(refresh);
  const { downloading, exportCsv } = useCsvDownload(() => downloadActivity(filters), describeActivityError, 'CSV nahi ban saki');

  // The numbers are of every row: hidden while a search narrows the list.
  const numbers = search.trim() === '' && counts.load.status === 'live' ? counts.load.data : null;
  const choices: { code: SectionChoice; label: string; count: number | undefined }[] = [
    { code: 'important', label: 'Khaas kaam', count: numbers?.important },
    { code: 'all', label: 'Sab', count: numbers?.all },
    ...sections.map(({ code, label }) => ({ code, label, count: numbers?.sections.find(entry => entry.section === code)?.count })),
  ];
  const rows = state.status === 'live' ? state.rows : [];
  // Beside the list there is always one open: the chosen row, else the newest.
  const selected = rows.find(row => row.id === opened) ?? (beside ? rows[0] : undefined) ?? null;
  const oneDay = local.from.slice(0, 10) === local.to.slice(0, 10);
  const title = section === 'important' ? IMPORTANT_TITLE : choices.find(choice => choice.code === section)?.label;

  let body: ReactNode;
  if (invalid) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Tareekh theek karein, phir list aayegi.</p>;
  else if (state.status === 'loading') body = <LoadingState label="List aa rahi hai…" />;
  else if (state.status === 'error') body = <ErrorState title="List nahi aa saki" message={state.message} onRetry={refresh} />;
  else if (rows.length === 0) {
    body = (
      <EmptyState
        icon={<HistoryIcon />}
        title={applied ? 'Is talash ka koi kaam nahi mila' : 'Is hisse mein is waqt koi kaam nahi'}
        message={applied ? 'Order, bill ya purchase ka poora number likhein, ya naam ka hissa.' : 'Doosra din ya doosra hissa chunein.'}
      />
    );
  } else {
    body = (
      <ul>
        {rows.map(row => (
          <ActivityItem
            key={row.id}
            row={row}
            open={selected?.id === row.id}
            oneDay={oneDay}
            canTrail={canTrail}
            linked={canTrail && beside}
            details={!beside && selected?.id === row.id}
            onOpen={() => setOpened(current => (!beside && current === row.id ? null : row.id))}
          />
        ))}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 items-end gap-3 md:flex md:flex-wrap">
        <div className="md:flex-[1_1_130px]">
          <Select label="Kab" options={WHEN_OPTIONS} value={when} onChange={event => {
              const next = event.target.value as When;
              setWhen(next);
              // An own range starts with the day of now, and stays as it is from then on.
              if (next === 'custom') setCustom(own);
            }} />
        </div>
        {when === 'custom' ? (
          <>
            <div className="col-span-2 md:w-[210px]">
              <Input label="Kab se" type="datetime-local" className="w-full" value={own.from} error={errors.from} onChange={event => setCustom({ ...own, from: event.target.value })} />
            </div>
            <div className="col-span-2 md:w-[210px]">
              <Input label="Kab tak" type="datetime-local" className="w-full" value={own.to} error={errors.to} onChange={event => setCustom({ ...own, to: event.target.value })} />
            </div>
          </>
        ) : null}
        <div className="md:flex-[1_1_150px]">
          <Select
            label="Kis ne"
            options={[
              { value: '', label: 'Sab log' },
              ...(people.load.status === 'live' ? people.load.data : []).map(entry => ({ value: entry.id, label: entry.active ? entry.name : `${entry.name} (band)` })),
            ]}
            value={person}
            onChange={event => setPerson(event.target.value)}
          />
        </div>
        <div className="col-span-2 md:flex-[1_1_150px]">
          <Select label="Kya kiya" options={KIND_OPTIONS} value={kind} onChange={event => setKind(event.target.value)} />
        </div>
        <div className="col-span-2 md:flex-[2_1_190px]">
          <Input label="Talash" type="search" className="w-full bg-canvas" maxLength={100} placeholder="Order number, item, customer, naam" value={search} onChange={event => setSearch(event.target.value)} />
        </div>
        {canTrail ? (
          <Link to="/admin/activity/order-trail" className={getButtonClassName({ variant: 'secondary' })}>
            Order trail
          </Link>
        ) : null}
        <Button variant="secondary" loading={downloading} disabled={invalid} onClick={() => void exportCsv()}>
          CSV
        </Button>
      </div>

      <div className={`grid items-start gap-4 ${beside ? 'grid-cols-[230px_minmax(0,1fr)_340px]' : 'grid-cols-[minmax(0,1fr)] md:grid-cols-[220px_minmax(0,1fr)]'}`}>
        <nav aria-label="Hissa" className="flex min-w-0 gap-1 overflow-x-auto rounded-card border border-line bg-canvas p-2 md:flex-col md:gap-0.5 md:overflow-visible">
          {choices.map(choice => {
            const on = choice.code === section;
            return (
              <button
                key={choice.code}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  setSection(choice.code);
                  setOpened(null);
                }}
                className={`flex min-h-[38px] shrink-0 items-center justify-between gap-3 whitespace-nowrap rounded-control px-3 text-left text-[13px] text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${on ? 'bg-info-50 font-extrabold' : 'font-semibold hover:bg-canvas-hover'}`}
              >
                <span>{choice.label}</span>{' '}
                {choice.count === undefined ? null : <span className="tabular-nums text-ink-muted">{choice.count.toLocaleString('en-US')}</span>}
              </button>
            );
          })}
        </nav>
        <section aria-label="Kaam ki list" className="min-w-0 overflow-hidden rounded-card border border-line bg-canvas">
          <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm">
            <h2 className="font-bold text-ink">{title}</h2>
            <span className="text-[13px] text-ink-muted">Sab se naya upar</span>
          </div>
          {body}
          {state.status === 'live' && state.nextCursor && rows.length > 0 ? <LoadMore noun="activity" state={state.more} onLoadMore={list.loadMore} className="border-t border-line" /> : null}
        </section>
        {beside ? (
          <aside aria-label="Tafseel" className="sticky top-20 flex max-h-[calc(100dvh-6rem)] min-w-0 flex-col gap-3 overflow-y-auto rounded-card border border-line bg-canvas p-4">
            {selected ? <Details row={selected} canTrail={canTrail} heading /> : <p className="text-[13px] text-ink-muted">Kaam par click karein, tafseel yahan aayegi.</p>}
          </aside>
        ) : null}
      </div>
      <p className="text-[13px] text-ink-muted">ERP se yeh record koi badal ya mita nahi sakta, Owner bhi nahi.</p>
    </div>
  );
}

/**
 * The sentence, with its order number as a link to the trail. On a small screen the link stands in the opened details
 * only: in the row a thumb would hit it instead of opening the row.
 */
function Sentence({ row, linked }: { row: ActivityRow; linked: boolean }) {
  const mark = row.order_number ? `#${row.order_number}` : null;
  const at = mark && linked ? row.text.indexOf(`order ${mark}`) : -1;
  if (!mark || at < 0) return <>{row.text}</>;
  const start = at + 'order '.length;
  return (
    <>
      {row.text.slice(0, start)}
      <Link to={trailPath(row.order_number!)} title="Order trail" className="pointer-events-auto relative font-semibold text-info-700 underline-offset-2 hover:underline">
        {mark}
      </Link>
      {row.text.slice(start + mark.length)}
    </>
  );
}

function ActivityItem({
  row, open, oneDay, canTrail, linked, details, onOpen,
}: { row: ActivityRow; open: boolean; oneDay: boolean; canTrail: boolean; linked: boolean; details: boolean; onOpen: () => void }) {
  const id = useId();
  const tag = TAGS[row.kind];
  const place = placeOf(row);
  return (
    <li className="border-t border-line">
      {/* The whole row is one button; the order link lies above it. */}
      <div className={`relative ${open ? 'bg-info-50' : 'hover:bg-canvas-hover'}`}>
        <button
          type="button"
          aria-labelledby={id}
          aria-expanded={open}
          onClick={onOpen}
          className="absolute inset-0 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
        />
        <div id={id} className="pointer-events-none grid min-h-[58px] grid-cols-[68px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm md:grid-cols-[68px_88px_minmax(0,1fr)]">
          <span className="font-bold tabular-nums text-ink">
            {clock(row.at)}
            {oneDay ? null : <span className="block text-[12px] font-medium text-ink-muted">{formatDate(row.at)}</span>}
          </span>
          <span>
            <Badge tone={tag.tone}>{tag.label}</Badge>
          </span>
          <span className="col-span-2 min-w-0 break-words md:col-span-1">
            <span className="font-medium text-ink">
              {row.who ? <strong className="font-bold">{row.who.name} </strong> : null}
              <Sentence row={row} linked={linked} />
            </span>
            <span className="block font-medium text-ink-muted">{[sectionLabel(row), place].filter(Boolean).join(' · ')}</span>
          </span>
        </div>
      </div>
      {details ? (
        <div role="region" aria-label="Tafseel" className="flex flex-col gap-3 border-t border-line bg-canvas-sunken px-4 py-3">
          <Details row={row} canTrail={canTrail} heading={false} />
        </div>
      ) : null}
    </li>
  );
}

function Details({ row, canTrail, heading }: { row: ActivityRow; canTrail: boolean; heading: boolean }) {
  const role = row.who?.role ? ROLE_LABELS[row.who.role as Role] ?? row.who.role : null;
  return (
    <>
      {heading ? (
        <h2 className="text-base font-bold leading-snug text-ink">
          {row.who ? `${row.who.name} ` : ''}
          {row.text}
        </h2>
      ) : null}
      <p className="text-sm text-ink-secondary">{[placeOf(row), role, `${formatDate(row.at)}, ${clock(row.at)}`].filter(Boolean).join(' · ')}</p>
      {row.changes.length > 0 ? (
        <dl className="flex flex-col">
          {row.changes.map((change, index) => (
            <div key={index} className="border-t border-line py-2.5">
              <dt dir="auto" className="text-xs font-semibold text-ink-muted">
                {change.label}
              </dt>
              <dd dir="auto" className="flex flex-wrap gap-x-2.5 gap-y-1 whitespace-pre-line break-words text-sm">
                {change.before !== null ? (
                  <span className="text-danger-700 line-through">
                    <span className="sr-only">Pehle </span>
                    {change.before}
                  </span>
                ) : null}
                {change.after !== null ? <strong className="font-bold text-ink">{change.after}</strong> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="border-t border-line pt-3 text-[13px] text-ink-muted">Is kaam ki aur koi tafseel nahi.</p>
      )}
      {row.more_changes > 0 ? <p className="text-[13px] font-semibold text-ink-secondary">aur {row.more_changes}</p> : null}
      {row.order_number && canTrail ? (
        <Link to={trailPath(row.order_number)} className="text-[13px] font-semibold text-info-700 underline-offset-2 hover:underline">
          Order #{row.order_number} ka poora trail
        </Link>
      ) : null}
    </>
  );
}
