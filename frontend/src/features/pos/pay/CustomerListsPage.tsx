import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, getButtonClassName, LoadingState, LoadMore, NoAccessState, PageIntro, SearchField } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { useCsvDownload } from '../../../lib/use-csv-download';
import { downloadCustomersCsv, getCustomerLists, listCustomers, type CustomerListQuery } from '../api';
import { LevelBadge } from '../customer-labels';
import { describePosError } from '../messages';
import { formatRs } from '../money';
import { count } from '../reports/sales-format';
import { Sheet, type SheetColumn } from '../reports/sales-parts';
import type { CustomerListCode, CustomerListLimits, CustomerListsOverview, CustomerRow } from '../types';
import { lastOrderText } from './CustomerFilters';
import { ANSWER_TEXT, FOLLOW_UP_MAX_CUSTOMERS } from './follow-up-labels';
import { MakeCallsDialog } from './FollowUpDialogs';
import { CUSTOMER_PAGE_SIZE, customerPath } from './CustomersPage';

/**
 * Customer lists `/pos/customer-lists` (CRM-2, docs/engineering/crm-2-customer-lists-contract.md 5; design
 * docs/design/crm/Lists.dc.html; `customer.view`): seven lists the server works out on every read, with the limits of
 * `/pos-setup/customer-lists`. The complaint list needs `complaint.view`; Rs and the order by Rs `customer.credit.manage`.
 */
export const CUSTOMER_LISTS_PATH = '/pos/customer-lists';
export const CUSTOMER_LIST_LIMITS_PATH = '/pos-setup/customer-lists';

export function CustomerListsPage() {
  if (!can(useCurrentUser(), 'customer.view')) {
    return <NoAccessState title="You don't have access to Customer lists" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ListsScreen />;
}

/** Name and rule in words; before the limits are here, only what is true without them. */
const LISTS: { code: CustomerListCode; name: (limits?: CustomerListLimits) => string; rule: (limits: CustomerListLimits, counts: CustomerListsOverview['counts']) => string }[] = [
  { code: 'NEW', name: () => 'Naye', rule: limits => `Pehla order ${limits.crm_new_days} din mein` },
  { code: 'REGULAR', name: () => 'Rozana wale', rule: limits => `${limits.crm_regular_days} din mein ${limits.crm_regular_orders}+ orders` },
  { code: 'NOT_SEEN', name: limits => (limits ? `${limits.crm_not_seen_days} din se nahi aaye` : 'Nahi aaye (pehli list)'),
    rule: (limits, counts) => `In mein ${count(counts.LOST ?? 0)} woh jo ${limits.crm_lost_days} din se nahi aaye` },
  { code: 'LOST', name: limits => (limits ? `${limits.crm_lost_days} din se nahi aaye` : 'Nahi aaye (doosri list)'), rule: () => 'Aakhri order se itne din guzar gaye' },
  { code: 'TOP', name: () => 'Zyada khareedne wale', rule: limits => `${limits.crm_top_days} din, upar ke ${limits.crm_top_count}` },
  { code: 'CREDIT', name: () => 'Udhaar wale', rule: () => 'Raqam baqi hai' },
  { code: 'COMPLAINT', name: () => 'Shikayat wale', rule: limits => `${limits.crm_complaint_days} din mein` },
];

/** "24 Oct · 66 din": whole days of 24 hours, as the lists count them (R-4). */
function sinceText(iso: string | null | undefined): string {
  if (!iso) return '—';
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return days > 0 ? `${lastOrderText(iso)} · ${count(days)} din` : lastOrderText(iso);
}

const CARD = 'min-w-0 rounded-card border border-line bg-canvas shadow-card';

function ListsScreen() {
  const user = useCurrentUser();
  const seesSpend = can(user, 'customer.credit.manage');
  const navigate = useNavigate();
  // As the Customers page (CRM-1 AC-9): back from a customer shows the same list; the name searched for is never in the address.
  const kept = (useLocation().state as { list?: { code: CustomerListCode; search: string } } | null)?.list;
  const [code, setCode] = useState<CustomerListCode>(kept?.code ?? 'LOST');
  const [search, setSearch] = useState(kept?.search ?? '');
  const settled = useDebouncedValue(search.trim(), 300);
  const panel = useRef<HTMLElement>(null);

  const overview = usePagedList<CustomerListsOverview>('lists', async () => ({ rows: [await getCustomerLists()], nextCursor: null }), describePosError);
  const all = overview.state.status === 'live' ? overview.state.rows[0] : undefined;
  const lists = LISTS.filter(list => list.code !== 'COMPLAINT' || can(user, 'complaint.view'));
  const chosen = lists.find(list => list.code === code) ?? lists[0]!;
  const title = chosen.name(all?.limits);
  const total = all?.counts[chosen.code];

  const query: CustomerListQuery = { list: chosen.code, sort: chosen.code === 'TOP' && seesSpend ? 'list_spend' : 'last_order', ...(settled ? { search: settled } : {}) };
  const { state, loadMore, retry } = usePagedList<CustomerRow>(
    JSON.stringify(query), cursor => listCustomers({ ...query, figures: true, limit: CUSTOMER_PAGE_SIZE, cursor }), describePosError,
  );
  const csv = useCsvDownload(() => downloadCustomersCsv(query), describePosError, 'CSV nahi bani');

  const [ticks, setTicks] = useState<{ code: CustomerListCode; people: { id: string; name: string }[] }>({ code: chosen.code, people: [] });
  const opening = useRef(false);
  async function open(id: string) {
    if (opening.current) return;
    opening.current = true;
    await navigate(CUSTOMER_LISTS_PATH, { replace: true, state: { list: { code: chosen.code, search } } });
    await navigate(customerPath(id), { state: { fromList: true, backTo: 'Customer lists' } });
  }
  function choose(next: CustomerListCode) {
    setCode(next);
    if (next !== chosen.code) setTicks({ code: next, people: [] });
    // On a phone the list is below the seven cards.
    if (window.innerWidth < 768) panel.current?.scrollIntoView?.({ block: 'start' });
  }

  // CRM-3 (R-5, R-8): ticks stay over more pages and a search; another list starts without.
  const makesCalls = can(user, 'crm.followup.manage');
  const [making, setMaking] = useState(false);
  const ticked = ticks.code === chosen.code ? ticks.people : [];
  const setTicked = (people: { id: string; name: string }[]) => setTicks({ code: chosen.code, people });
  const callable = (row: CustomerRow) => row.active && row.follow_up !== undefined && !row.follow_up.open && !row.follow_up.no_contact;
  const isTicked = (id: string) => ticked.some(person => person.id === id);
  const shown = (state.status === 'live' ? state.rows : []).filter(callable);
  const allShown = shown.length > 0 && shown.every(row => isTicked(row.id));
  const add = (rows: CustomerRow[]) => setTicked([...ticked, ...rows.filter(row => !isTicked(row.id)).map(({ id, name }) => ({ id, name }))].slice(0, FOLLOW_UP_MAX_CUSTOMERS));
  const drop = (ids: readonly string[]) => setTicked(ticked.filter(person => !ids.includes(person.id)));
  const lastCall = ({ follow_up: calls }: CustomerRow) => {
    if (!calls) return '—';
    if (calls.no_contact) return <Badge tone="danger">Rabta na karein</Badge>;
    if (calls.open) return <Badge tone="info">Call pehle se baqi hai</Badge>;
    return calls.last ? `${lastOrderText(calls.last.at)} · ${ANSWER_TEXT[calls.last.answer].label}` : <span className="text-ink-secondary">Koi nahi</span>;
  };

  const columns: SheetColumn<CustomerRow>[] = [
    { label: 'Customer', width: '28%', render: row => (
      <>
        <span className="flex flex-wrap items-center gap-2">
          {makesCalls ? (
            <input type="checkbox" aria-label={`${row.name} chunein`} checked={isTicked(row.id)} disabled={!callable(row) || (!isTicked(row.id) && ticked.length >= FOLLOW_UP_MAX_CUSTOMERS)}
              onChange={event => (event.target.checked ? add([row]) : drop([row.id]))} className="h-5 w-5 shrink-0 cursor-pointer accent-action disabled:cursor-not-allowed" />
          ) : null}
          <button type="button" className="text-left font-bold break-words hover:underline" onClick={() => void open(row.id)}>{row.name}</button>
          {row.active ? null : <Badge>Band</Badge>}
          {row.blacklisted ? <Badge tone="danger">Blacklist</Badge> : null}
        </span>
        <span className={`block text-[13px] text-ink-secondary ${makesCalls ? 'pl-7' : ''}`}>{row.phone}</span>
      </>
    ) },
    { label: 'Level', width: '14%', render: row => (row.level ? <LevelBadge level={row.level} /> : '—') },
    { label: 'Orders (kul)', width: '12%', numeric: true, render: row => (row.figures ? count(row.figures.order_count) : '—') },
    { label: 'Aakhri order', width: '18%', render: row => <span className="whitespace-nowrap">{sinceText(row.figures?.last_order_at)}</span> },
    ...(makesCalls ? [{ label: 'Aakhri call', width: '20%', render: lastCall }] : []),
    ...(chosen.code === 'CREDIT' ? [{ label: 'Baqi raqam', width: '14%', numeric: true, render: (row: CustomerRow) => formatRs(row.outstanding) }] : []),
    ...(chosen.code === 'TOP' && seesSpend ? [{ label: all ? `Khareedari (${all.limits.crm_top_days} din)` : 'Khareedari', width: '18%', numeric: true,
      render: (row: CustomerRow) => (row.figures?.list_spend !== undefined ? formatRs(row.figures.list_spend) : '—') }] : []),
    { label: '', width: '10%', numeric: true, render: row => (
      <Button size="sm" variant="secondary" aria-label={`${row.name} kholein`} onClick={() => void open(row.id)}>Kholein</Button>
    ) },
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Customer lists"
        actions={can(user, 'pos.setup') ? <Link to={CUSTOMER_LIST_LIMITS_PATH} className={getButtonClassName({ variant: 'secondary' })}>Hadein badlein</Link> : undefined}
      />
      <div className="grid items-start gap-4 md:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)]">
        <nav aria-label="Lists" className={`flex flex-col gap-0.5 p-2 ${CARD}`}>
          {lists.map(list => {
            const on = list.code === chosen.code;
            const number = all?.counts[list.code];
            return (
              <button
                key={list.code}
                type="button"
                aria-pressed={on}
                onClick={() => choose(list.code)}
                className={`flex min-h-12 w-full items-center justify-between gap-2 rounded-control px-3 py-2 text-left text-[14px] ${on ? 'bg-info-50 font-semibold text-info-700' : 'text-ink hover:bg-canvas-hover'}`}
              >
                <span className="min-w-0">
                  {list.name(all?.limits)}
                  {all ? <span className="block text-[13px] font-normal text-ink-secondary">{list.rule(all.limits, all.counts)}</span> : null}
                </span>
                {typeof number === 'number' ? <Badge tone={on ? 'info' : 'neutral'}>{count(number)}</Badge> : null}
              </button>
            );
          })}
          {overview.state.status === 'error' ? (
            <div role="alert" className="flex flex-col items-start gap-2 px-3 py-2 text-[13px] text-danger-700">
              Tadaad nahi aa saki: {overview.state.message}
              <Button size="sm" variant="secondary" onClick={overview.retry}>Dobara koshish</Button>
            </div>
          ) : null}
        </nav>

        <section ref={panel} aria-label={title} className={`scroll-mt-20 ${CARD}`}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-3">
            <h2 className="text-[15px] font-bold text-ink">
              {title}
              {typeof total === 'number' ? <span className="text-[13px] font-normal text-ink-secondary"> · {count(total)} customers</span> : null}
            </h2>
            <div className="flex flex-wrap items-end gap-2.5">
              <SearchField label="Talash" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} placeholder="Naam ya phone" className="min-w-0 w-[200px]" />
              {can(user, 'customer.export') ? (
                <Button variant="secondary" loading={csv.downloading} onClick={() => void csv.exportCsv()}>CSV</Button>
              ) : null}
            </div>
          </div>
          {makesCalls && state.status === 'live' && state.rows.length > 0 ? (
            <div className={`flex flex-wrap items-center justify-between gap-2.5 border-b border-line px-3 py-2 ${ticked.length > 0 ? 'bg-info-50' : ''}`}>
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[14px]">
                <input type="checkbox" checked={allShown} disabled={shown.length === 0} onChange={event => (event.target.checked ? add(shown) : drop(shown.map(row => row.id)))} className="h-5 w-5 accent-action" />
                Sab chunein
              </label>
              {ticked.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <strong role="status" className="text-[14px]">
                    {ticked.length} customers chune hue{ticked.length >= FOLLOW_UP_MAX_CUSTOMERS ? ' (aik baar mein itne hi)' : ''}
                  </strong>
                  <Button size="sm" variant="secondary" onClick={() => setTicked([])}>Chunao khatam</Button>
                  <Button size="sm" onClick={() => setMaking(true)}>Call banayein</Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {state.status === 'loading' ? <LoadingState label="List aa rahi hai…" rows={5} />
            : state.status === 'error' ? <ErrorState title="List nahi khul saki" message={state.message} onRetry={retry} />
            : state.rows.length === 0 ? <EmptyState title={settled ? 'Is list mein aisa koi customer nahi' : 'Is list mein abhi koi customer nahi'} message="" />
            : <Sheet<CustomerRow> label={title} rows={state.rows} rowKey={row => row.id} columns={columns} minWidth={makesCalls ? 'min-w-[860px]' : 'min-w-[720px]'} />}
          {state.status === 'live' && state.nextCursor ? <LoadMore noun="customers" state={state.more} onLoadMore={loadMore} /> : null}
        </section>
      </div>
      <p className="text-[13px] text-ink-secondary">
        Lists khud banti hain. Aik customer aik se zyada lists mein ho sakta hai. Dine-in ke orders par abhi customer nahi lagta, is liye woh yahan nahi gine jate.
      </p>
      {making ? (
        <MakeCallsDialog
          customers={ticked}
          onMade={() => { setMaking(false); setTicked([]); retry(); }}
          onBlocked={blocked => { drop(blocked.map(person => person.id)); retry(); }}
          onClose={() => setMaking(false)}
        />
      ) : null}
    </div>
  );
}
