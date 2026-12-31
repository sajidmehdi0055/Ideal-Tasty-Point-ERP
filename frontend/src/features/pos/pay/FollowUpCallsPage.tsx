import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore, NoAccessState, PageIntro, SummaryTiles } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, karachiToday } from '../../../lib/format';
import { usePagedList } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { getFollowUpSummary, listFollowUpHistory, listFollowUps } from '../api';
import { LevelBadge } from '../customer-labels';
import { count } from '../reports/sales-format';
import { CompactChoice, Sheet } from '../reports/sales-parts';
import type { FollowUpCall, FollowUpHistoryRow, FollowUpSummary } from '../types';
import { lastOrderText } from './CustomerFilters';
import { customerPath } from './CustomersPage';
import { AnswerDialog, CallDialog, useFollowUpStaff } from './FollowUpDialogs';
import { ANSWER_TEXT, dayText, describeFollowUpError, KIND_TEXT, lastOrderWords } from './follow-up-labels';

/**
 * Follow-up calls `/pos/follow-up-calls` (CRM-3, docs/engineering/crm-3-follow-up-calls-contract.md 5; designs
 * docs/design/crm/Crm3Calls.dc.html, Crm3Phone.dc.html; `crm.followup.view`): the calls given to me with their answers;
 * with `crm.followup.manage` everybody's.
 */
export function FollowUpCallsPage() {
  if (!can(useCurrentUser(), 'crm.followup.view')) {
    return <NoAccessState title="You don't have access to Follow-up calls" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <CallsScreen />;
}

const VIEWS = [
  { value: 'DUE', label: 'Aaj ki aur pichli baqi' },
  { value: 'LATER', label: 'Aage ki' },
  { value: 'DONE', label: 'Ho chuki' },
];
const PAGE_SIZE = 50;
const CARD = 'min-w-0 rounded-card border border-line bg-canvas shadow-card';

function CallsScreen() {
  const user = useCurrentUser();
  const manages = can(user, 'crm.followup.manage');
  const phone = !useMediaQuery('(min-width: 768px)');
  const [who, setWho] = useState('ME');
  const [view, setView] = useState('DUE');
  const [answering, setAnswering] = useState<FollowUpCall | null>(null);
  const [looking, setLooking] = useState<string | null>(null);
  const staff = useFollowUpStaff(manages);
  const people = staff.state.status === 'live' ? staff.state.rows : [];
  // Without the right the server gives only the caller's own.
  const person = !manages || who === 'ALL' ? undefined : who === 'ME' ? user.id : who;
  const today = karachiToday();
  const done = view === 'DONE';

  const summary = usePagedList<FollowUpSummary>(`summary-${person}`, async () => ({ rows: [await getFollowUpSummary(person)], nextCursor: null }), describeFollowUpError);
  const open = usePagedList<FollowUpCall>(`open-${person}-${view}`,
    async cursor => (done ? { rows: [], nextCursor: null } : listFollowUps({ person, view: view as 'DUE' | 'LATER', limit: PAGE_SIZE, cursor })), describeFollowUpError);
  const history = usePagedList<FollowUpHistoryRow>(`history-${person}-${view}`,
    async cursor => (view === 'LATER' ? { rows: [], nextCursor: null } : listFollowUpHistory({ person, limit: PAGE_SIZE, cursor, ...(done ? {} : { from: today, to: today }) })), describeFollowUpError);
  const counts = summary.state.status === 'live' ? summary.state.rows[0] : undefined;

  function readAgain() {
    summary.retry();
    open.retry();
    history.retry();
  }

  const name = (customer: { id: string; name: string }) => <Link to={customerPath(customer.id)} className="font-bold break-words text-ink hover:underline">{customer.name}</Link>;
  const about = (call: FollowUpCall) => {
    const { customer } = call;
    return call.kind === 'THANK_YOU' && customer.first_order_at ? `pehla order ${lastOrderText(customer.first_order_at)}` : lastOrderWords(customer.last_order_at);
  };
  const marks = (call: FollowUpCall) => (
    <>
      {call.customer.level ? <LevelBadge level={call.customer.level} /> : null}
      {call.customer.blacklisted ? <Badge tone="danger">Blacklist</Badge> : null}
      {call.customer.active ? null : <Badge>Band</Badge>}
    </>
  );
  const due = (call: FollowUpCall) => (call.overdue ? <Badge tone="danger">{dayText(call.due_date)}</Badge> : dayText(call.due_date));
  const state = (call: FollowUpCall) => (
    <>
      {call.tries > 0 ? `Koshish ${call.tries + 1}` : 'Baqi'}
      {call.tries > 0 ? <span className="block text-[13px] text-ink-secondary">Pehle phone nahi uthaya</span> : null}
    </>
  );
  const holder = (call: FollowUpCall) => (
    <>
      {call.assigned_to.name}
      {call.assigned_to.available === false ? <span className="block text-[13px] font-semibold text-danger-700">Ab calls nahi kar sakta: kisi aur ko dein</span> : null}
    </>
  );
  const answer = (call: FollowUpCall) => <Button size="sm" aria-label={`Jawab likhein: ${call.customer.name}`} onClick={() => setAnswering(call)}>Jawab likhein</Button>;
  const look = (id: string, customer: string) => <Button size="sm" variant="secondary" aria-label={`Dekhein: ${customer}`} onClick={() => setLooking(id)}>Dekhein</Button>;

  function openCalls(): ReactNode {
    if (open.state.status === 'loading') return <LoadingState label="Calls aa rahi hain…" rows={4} />;
    if (open.state.status === 'error') return <ErrorState title="Calls nahi khul sakin" message={open.state.message} onRetry={open.retry} />;
    const { rows, nextCursor, more } = open.state;
    if (rows.length === 0) return <EmptyState title={view === 'DUE' ? 'Aaj koi call baqi nahi' : 'Aage ki koi call nahi'} message={manages ? 'Nayi call Customer lists ya customer ke page se banti hai.' : ''} />;
    return (
      <>
        {phone ? (
          <ul aria-label="Calls" className="flex flex-col divide-y divide-line">
            {rows.map(call => (
              <li key={call.id} className="flex flex-col gap-2.5 p-3">
                <div className="flex flex-wrap items-center gap-2 text-[16px]">{name(call.customer)}{marks(call)}</div>
                <div className="text-[13px] break-words text-ink-secondary">
                  {KIND_TEXT[call.kind]} · {due(call)} tak · {about(call)}{call.subject ? ` · ${call.subject}` : ''}{call.tries > 0 ? ` · Koshish ${call.tries + 1}` : ''}
                </div>
                {manages ? <div className="text-[13px]">{holder(call)}</div> : null}
                <div className="grid grid-cols-2 gap-2">
                  <a href={`tel:${call.customer.phone.replace(/[^+0-9]/g, '')}`} className="flex min-h-11 items-center justify-center rounded-control border border-line-strong bg-canvas px-2 text-[14px] font-semibold tabular-nums text-ink">{call.customer.phone}</a>
                  <Button aria-label={`Jawab likhein: ${call.customer.name}`} onClick={() => setAnswering(call)}>Jawab likhein</Button>
                </div>
                {look(call.id, call.customer.name)}
              </li>
            ))}
          </ul>
        ) : (
          <Sheet<FollowUpCall>
            label="Calls"
            rows={rows}
            rowKey={call => call.id}
            minWidth="min-w-[820px]"
            columns={[
              { label: 'Customer', width: '28%', render: call => (
                <>
                  <span className="flex flex-wrap items-center gap-2">{name(call.customer)}{marks(call)}</span>
                  <span className="block text-[13px] text-ink-secondary">{call.customer.phone} · {about(call)}</span>
                </>
              ) },
              { label: 'Qisam', width: '18%', render: call => <>{KIND_TEXT[call.kind]}{call.subject ? <span className="block text-[13px] break-words text-ink-secondary">{call.subject}</span> : null}</> },
              { label: 'Kab tak', width: '9%', render: due },
              { label: 'Kis ke zimme', width: '14%', render: holder },
              { label: 'Halat', width: '13%', render: state },
              { label: '', width: '18%', numeric: true, render: call => <span className="flex justify-end gap-2 whitespace-nowrap">{look(call.id, call.customer.name)}{answer(call)}</span> },
            ]}
          />
        )}
        {nextCursor ? <LoadMore noun="calls" state={more} onLoadMore={open.loadMore} /> : null}
      </>
    );
  }

  function answers(): ReactNode {
    if (history.state.status === 'loading') return <LoadingState label="Jawab aa rahe hain…" rows={3} />;
    if (history.state.status === 'error') return <ErrorState title="Jawab nahi khul sake" message={history.state.message} onRetry={history.retry} />;
    const { rows, nextCursor, more } = history.state;
    if (rows.length === 0) return <EmptyState title={done ? 'Abhi koi call nahi hui' : 'Aaj abhi koi call nahi hui'} message="" />;
    return (
      <>
        {phone ? (
          <ul aria-label="Ho chuki calls" className="flex flex-col divide-y divide-line">
            {rows.map(row => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2.5 p-3">
                <div className="min-w-0 flex-1 text-[14px]">
                  {name(row.customer)}
                  <div className="my-1">{row.answer ? <Badge tone={ANSWER_TEXT[row.answer].tone}>{ANSWER_TEXT[row.answer].label}</Badge> : null}</div>
                  {row.note ? <div className="break-words">{row.note}</div> : null}
                  <div className="text-[13px] text-ink-secondary">{KIND_TEXT[row.kind]} · {formatDateTime(row.at)}{manages ? ` · ${row.by_name}` : ''}</div>
                </div>
                {look(row.call_id, row.customer.name)}
              </li>
            ))}
          </ul>
        ) : (
        <Sheet<FollowUpHistoryRow>
          label="Ho chuki calls"
          rows={rows}
          rowKey={row => row.id}
          minWidth="min-w-[760px]"
          columns={[
            { label: 'Customer', width: '24%', render: row => <>{name(row.customer)}<span className="block text-[13px] text-ink-secondary">{row.customer.phone}</span></> },
            { label: 'Qisam', width: '15%', render: row => KIND_TEXT[row.kind] },
            { label: 'Waqt', width: '16%', render: row => formatDateTime(row.at) },
            { label: 'Kis ne ki', width: '13%', render: row => row.by_name },
            { label: 'Jawab', width: '22%', render: row => (
              <>
                {row.answer ? <Badge tone={ANSWER_TEXT[row.answer].tone}>{ANSWER_TEXT[row.answer].label}</Badge> : null}
                {row.note ? <span className="block text-[13px] break-words text-ink-secondary">{row.note}</span> : null}
              </>
            ) },
            { label: '', width: '10%', numeric: true, render: row => look(row.call_id, row.customer.name) },
          ]}
        />
        )}
        {nextCursor ? <LoadMore noun="calls" state={more} onLoadMore={history.loadMore} /> : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Follow-up calls"
        actions={
          // The actions box does not shrink: on a phone a long name would push the second choice over the edge.
          <div className="flex max-w-[calc(100vw-2rem)] flex-wrap gap-2">
            {manages ? (
              <CompactChoice label="Kis ki calls" value={who} onChange={setWho}
                options={[{ value: 'ME', label: 'Meri calls' }, { value: 'ALL', label: 'Sab ki calls' }, ...people.filter(row => row.id !== user.id).map(row => ({ value: row.id, label: `${row.name} ki calls` }))]} />
            ) : null}
            <CompactChoice label="Kaunsi calls" value={view} options={VIEWS} onChange={setView} />
          </div>
        }
      />
      {summary.state.status === 'error' ? (
        <div className={CARD}><ErrorState title="Ginti nahi aa saki" message={summary.state.message} onRetry={summary.retry} /></div>
      ) : (
        <SummaryTiles ariaLabel="Khulasa" phonePairs tiles={[
          { id: 'today', label: 'Aaj karni hain', value: counts ? count(counts.due_today) : '—' },
          { id: 'late', label: 'Tareekh guzar gayi', value: counts ? count(counts.overdue) : '—', tone: counts && counts.overdue > 0 ? 'danger' : 'default' },
          { id: 'done', label: 'Aaj ho chuki', value: counts ? count(counts.done_today) : '—' },
        ]} />
      )}
      {done ? null : <section aria-label="Baqi calls" className={`overflow-hidden ${CARD}`}>{openCalls()}</section>}
      {view === 'LATER' ? null : (
        <section aria-label={done ? 'Ho chuki' : 'Aaj ho chuki'} className={`overflow-hidden ${CARD}`}>
          <h2 className="border-b border-line px-3 py-2.5 text-[14px] font-bold text-ink">{done ? 'Ho chuki' : 'Aaj ho chuki'}</h2>
          {answers()}
        </section>
      )}
      {manages ? null : <p className="text-[13px] text-ink-secondary">Yahan sirf aap ke zimme ki calls dikhti hain.</p>}
      {answering ? <AnswerDialog call={answering} onClose={() => { setAnswering(null); readAgain(); }} onSaved={() => { setAnswering(null); readAgain(); }} /> : null}
      {looking ? <CallDialog callId={looking} onChanged={readAgain} onClose={() => setLooking(null)} /> : null}
    </div>
  );
}
