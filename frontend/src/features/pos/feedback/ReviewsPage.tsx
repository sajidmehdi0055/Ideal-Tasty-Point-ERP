import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, EmptyState, ErrorState, LoadingState, LoadMore, NoAccessState, PageIntro, SummaryTiles, useToast } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { karachiToday } from '../../../lib/format';
import { usePagedList } from '../../../lib/paging';
import { periodDays } from '../../stock/reports/periods';
import { useCsvDownload } from '../../stock/reports/shared';
import { describePosError } from '../messages';
import { dayMonth } from '../reports/sales-format';
import { Sheet } from '../reports/sales-parts';
import { downloadReviewsCsv, getReviewSummary, listReviews } from './api';
import { TwoLines } from './ComplaintsPage';
import { ReviewDialog } from './ReviewDialog';
import type { ReviewRow, ReviewSummary } from './types';

/** Customer reviews `/pos/reviews` (Mahir 9.1; design docs/design/mahir-9.1/Reviews.dc.html; `review.view`). */
export function ReviewsPage() {
  if (!can(useCurrentUser(), 'review.view')) {
    return <NoAccessState title="You don't have access to Customer reviews" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ReviewsScreen />;
}

const PERIODS = [
  { value: 'TODAY', label: 'Aaj', count: 'Reviews aaj' },
  { value: 'THIS_WEEK', label: 'Yeh hafta', count: 'Reviews is hafte' },
  { value: 'THIS_MONTH', label: 'Yeh mahina', count: 'Reviews is mahine' },
] as const;
const rating = (value: number | null) => (value === null ? '—' : `${value} / 5`);

function ReviewsScreen() {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const toast = useToast();
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>(PERIODS[2]);
  const [writing, setWriting] = useState(false);
  const days = periodDays(period.value, karachiToday());
  const key = `${days.from}-${days.to}`;
  const list = usePagedList<ReviewRow>(`reviews-${key}`, cursor => listReviews(days, cursor), describePosError);
  const summary = usePagedList<ReviewSummary>(`summary-${key}`, async () => ({ rows: [await getReviewSummary(days)], nextCursor: null }), describePosError);
  const csv = useCsvDownload(() => downloadReviewsCsv(days), describePosError);
  const { state } = list;
  const counts = summary.state.status === 'live' ? summary.state.rows[0] : undefined;

  function complaintCell(row: ReviewRow) {
    if (row.complaint) {
      return (
        <Link to={`/pos/complaints?id=${encodeURIComponent(row.complaint.id)}`} className="font-medium whitespace-nowrap text-info-700 underline">
          {row.complaint.complaint_no}
        </Link>
      );
    }
    if (row.complaint_made) return 'Shikayat bani';
    if (!row.low || !can(user, 'complaint.manage')) return '—';
    return (
      <Button size="sm" variant="secondary" className="whitespace-nowrap" onClick={() => void navigate(`/pos/complaints/new?review=${encodeURIComponent(row.id)}`, { state: { review: row } })}>
        Shikayat banayein
      </Button>
    );
  }

  let rows;
  if (state.status === 'loading') rows = <LoadingState label="Reviews aa rahe hain…" rows={5} />;
  else if (state.status === 'error') rows = <ErrorState title="Reviews nahi khul sake" message={state.message} onRetry={list.retry} />;
  else if (state.rows.length === 0) rows = <EmptyState title="Koi review nahi" message="In dinon mein koi review nahi likha gaya." />;
  else
    rows = (
      <>
        <Sheet<ReviewRow>
          label="Reviews"
          minWidth="min-w-[760px]"
          rows={state.rows}
          rowKey={row => row.id}
          columns={[
            { label: 'Kab', width: '10%', render: row => <span className="font-bold whitespace-nowrap">{dayMonth(row.created_at)}</span> },
            { label: 'Customer', width: '20%', render: row => <TwoLines main={<strong>{row.contact_name ?? row.contact_phone ?? '—'}</strong>} sub={row.order ? `Order ${row.order.order_number}` : row.contact_name ? row.contact_phone : null} /> },
            { label: 'Khana', width: '10%', render: row => rating(row.food) },
            { label: 'Delivery', width: '10%', render: row => rating(row.delivery) },
            { label: 'Staff', width: '10%', render: row => rating(row.staff) },
            { label: 'Baat', width: '26%', render: row => <span className="break-words">{row.remark ?? '—'}</span> },
            { label: 'Shikayat', width: '14%', render: complaintCell },
          ]}
        />
        {state.nextCursor ? <LoadMore noun="reviews" state={state.more} onLoadMore={list.loadMore} /> : null}
      </>
    );

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Customer reviews"
        actions={
          <>
            <Button variant="secondary" loading={csv.downloading} disabled={state.status !== 'live' || state.rows.length === 0} onClick={() => void csv.exportCsv()}>
              CSV
            </Button>
            {can(user, 'review.manage') ? <Button onClick={() => setWriting(true)}>+ Review likhein</Button> : null}
          </>
        }
      />
      <SummaryTiles
        ariaLabel="Reviews ka khulasa"
        tiles={[
          { id: 'average', label: 'Ausat', value: counts && counts.average !== null ? `${counts.average.toFixed(1)} / 5` : '—' },
          { id: 'count', label: period.count, value: counts?.count ?? '—' },
          { id: 'low', label: '3 se kam', value: counts?.low ?? '—' },
          { id: 'complaints', label: 'Shikayat bani', value: counts?.complaints ?? '—' },
        ]}
      />
      {summary.state.status === 'error' ? <p role="alert" className="text-[13px] text-danger-700">Khulasa nahi aa saka. {summary.state.message}</p> : null}
      <section aria-label="Reviews ki list" className="min-w-0 overflow-hidden rounded-card border border-line bg-canvas shadow-card">
        <div role="group" aria-label="Muddat" className="flex flex-wrap gap-2.5 p-3">
          {PERIODS.map(option => (
            <Button key={option.value} variant={option.value === period.value ? 'primary' : 'secondary'} aria-pressed={option.value === period.value} onClick={() => setPeriod(option)}>
              {option.label}
            </Button>
          ))}
        </div>
        {rows}
      </section>
      <p className="text-[13px] text-ink-muted">Abhi staff phone par pooch kar likhega. Customer website ya app chalne par wahan se khud bhi aa sakta hai.</p>
      {writing ? (
        <ReviewDialog
          onClose={() => setWriting(false)}
          onSaved={() => {
            setWriting(false);
            toast.success({ title: 'Review save ho gaya' });
            list.retry();
            summary.retry();
          }}
        />
      ) : null}
    </div>
  );
}
