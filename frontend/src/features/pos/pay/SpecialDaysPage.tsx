import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore, NoAccessState, PageIntro } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { usePagedList } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { listSpecialDays } from '../api';
import { LevelBadge } from '../customer-labels';
import { dayMonth } from '../reports/sales-format';
import { CompactChoice, Sheet } from '../reports/sales-parts';
import type { SpecialDayRow } from '../types';
import { lastOrderText } from './CustomerFilters';
import { customerPath } from './CustomersPage';
import { ANSWER_TEXT, describeFollowUpError, lastOrderWords } from './follow-up-labels';
import { MakeCallsDialog } from './FollowUpDialogs';

/**
 * Special days `/pos/special-days` (CRM-4, docs/engineering/crm-4-special-days-contract.md 5; designs
 * docs/design/crm/Crm4Days.dc.html, Crm4Phone.dc.html; `crm.followup.manage`): whose day comes next, and a call for it.
 */
export function SpecialDaysPage() {
  if (!can(useCurrentUser(), 'crm.followup.manage')) {
    return <NoAccessState title="You don't have access to Special days" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DaysScreen />;
}

const SPANS = [{ value: '7', label: 'Agle 7 din' }, { value: '30', label: 'Agle 30 din' }];
const PAGE_SIZE = 50;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const noon = (day: string) => `${day}T07:00:00.000Z`;
const dateText = (day: string) => dayMonth(noon(day));
const dayName = (row: SpecialDayRow) => row.name ?? 'Salgirah';
const NOTE = 'Customer ko koi message nahi jata.';

function DaysScreen() {
  const phone = !useMediaQuery('(min-width: 768px)');
  const [span, setSpan] = useState('7');
  const [calling, setCalling] = useState<SpecialDayRow | null>(null);
  const list = usePagedList<SpecialDayRow>(`days-${span}`, async cursor => listSpecialDays({ days: span, limit: PAGE_SIZE, cursor }), describeFollowUpError);

  const name = ({ customer }: SpecialDayRow) => (
    <>
      <Link to={customerPath(customer.id)} state={{ fromList: true, backTo: 'Special days' }} className="font-bold break-words text-ink hover:underline">{customer.name}</Link>
      {customer.blacklisted ? <Badge tone="danger">Blacklist</Badge> : null}
    </>
  );
  const talked = (row: SpecialDayRow) => row.answered !== null && row.answered.answer !== 'WRONG_NUMBER';
  /** What was already done for this day, and the button only when nothing stands in its way (R-12, R-13). */
  const action = (row: SpecialDayRow, wide = false) => (
    <>
      {row.answered ? (
        <>
          {talked(row) ? <Badge tone="success">Baat ho chuki</Badge> : null}
          <span className="block text-[13px] text-ink-secondary">{dayMonth(row.answered.at)} · {ANSWER_TEXT[row.answered.answer].label}</span>
        </>
      ) : null}
      {row.open_call ? <Badge tone="info">Call pehle se baqi hai</Badge>
        : talked(row) ? null
        : <Button size={wide ? 'md' : 'sm'} variant={row.in_days === 0 ? 'primary' : 'secondary'} className={wide ? 'w-full' : ''} aria-label={`Call banayein: ${row.customer.name}, ${dayName(row)}`} onClick={() => setCalling(row)}>Call banayein</Button>}
    </>
  );

  function body(): ReactNode {
    if (list.state.status === 'loading') return <LoadingState label="Khaas din aa rahe hain…" rows={4} />;
    if (list.state.status === 'error') return <ErrorState title="Khaas din nahi khul sake" message={list.state.message} onRetry={list.retry} />;
    const { rows, nextCursor, more } = list.state;
    if (rows.length === 0) return <EmptyState title="In dinon mein kisi ka khaas din nahi" message="Salgirah aur khaas din customer ke page par Edit se likhe jate hain." />;
    const rowKey = (row: SpecialDayRow) => `${row.customer.id}-${row.date}-${row.what}-${row.name}-${rows.indexOf(row)}`;
    return (
      <>
        {phone ? (
          <ul aria-label="Khaas din" className="flex flex-col divide-y divide-line">
            {rows.map(row => (
              <li key={rowKey(row)} className="flex flex-col gap-2.5 p-3">
                <div className="flex items-start justify-between gap-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-2 text-[16px]">{name(row)}</span>
                  <Badge tone={row.in_days === 0 ? 'warning' : 'neutral'}>{row.in_days === 0 ? 'Aaj' : `${row.in_days === 1 ? 'Kal' : WEEKDAYS[new Date(noon(row.date)).getUTCDay()]}, ${dateText(row.date)}`}</Badge>
                </div>
                <div className="text-[13px] break-words text-ink-secondary">
                  {[`${dayName(row)}${row.age === null ? '' : `, ${row.age} saal`}`, row.customer.level?.name, lastOrderWords(row.customer.last_order_at)].filter(Boolean).join(' · ')}
                </div>
                <div className="grid grid-cols-2 items-center gap-2">
                  <a href={`tel:${row.customer.phone.replace(/[^+0-9]/g, '')}`} className="flex min-h-11 items-center justify-center rounded-control border border-line-strong bg-canvas px-2 text-[14px] font-semibold tabular-nums text-ink">{row.customer.phone}</a>
                  <div className="text-center">{action(row, true)}</div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Sheet<SpecialDayRow>
            label="Khaas din"
            rows={rows}
            rowKey={rowKey}
            minWidth="min-w-[800px]"
            columns={[
              { label: 'Kab', width: '12%', render: row => (row.in_days === 0 ? <Badge tone="warning">Aaj</Badge> : (
                <>{row.in_days === 1 ? 'Kal' : WEEKDAYS[new Date(noon(row.date)).getUTCDay()]}<span className="block text-[13px] text-ink-secondary">{dateText(row.date)}</span></>
              )) },
              { label: 'Customer', width: '26%', render: row => <><span className="flex flex-wrap items-center gap-2">{name(row)}</span><span className="block text-[13px] text-ink-secondary">{row.customer.phone}</span></> },
              { label: 'Kaun sa din', width: '20%', render: row => <><span className="break-words">{dayName(row)}</span>{row.age === null ? null : <span className="block text-[13px] text-ink-secondary">{row.age} saal</span>}</> },
              { label: 'Level', width: '10%', render: row => (row.customer.level ? <LevelBadge level={row.customer.level} /> : '—') },
              { label: 'Aakhri order', width: '13%', render: row => (row.customer.last_order_at ? lastOrderText(row.customer.last_order_at) : 'Koi nahi') },
              { label: '', width: '19%', render: row => action(row) },
            ]}
          />
        )}
        {nextCursor ? <LoadMore noun="khaas din" state={more} onLoadMore={list.loadMore} /> : null}
      </>
    );
  }

  const done = () => { setCalling(null); list.retry(); };
  return (
    <div className="flex flex-col gap-4">
      <PageIntro title="Special days" actions={<CompactChoice label="Muddat" value={span} options={SPANS} onChange={setSpan} />} />
      <section aria-label="Special days" className="min-w-0 overflow-hidden rounded-card border border-line bg-canvas shadow-card">
        {body()}
        {phone ? null : <p className="border-t border-line px-3 py-2.5 text-[13px] text-ink-secondary">"Rabta na karein" wale aur band customers yahan nahi aate. {NOTE}</p>}
      </section>
      {phone ? <p className="text-[13px] text-ink-secondary">{NOTE}</p> : null}
      {calling ? (
        <MakeCallsDialog customers={[{ id: calling.customer.id, name: calling.customer.name }]}
          preset={{ kind: 'SPECIAL_DAY', day: calling.date, subject: `${dayName(calling)}, ${dateText(calling.date)}`, specialDate: calling.date }}
          onMade={done} onClose={done} />
      ) : null}
    </div>
  );
}
