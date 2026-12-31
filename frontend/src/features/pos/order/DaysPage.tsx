import { useCallback, useState } from 'react';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore, NoAccessState, PageIntro } from '../../../design-system/components';
import { CalendarDaysIcon } from '../../../design-system/icons';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime } from '../../../lib/format';
import { usePagedList } from '../../../lib/paging';
import { listDays } from '../api';
import { describePosError } from '../messages';
import type { BusinessDay } from '../types';
import { carriedText, CloseDayDialog, useStartDay } from './DayDialogs';
import { shortDate } from './shared';

/**
 * Business days (`/pos/days`, docs/engineering/pos-2-contract.md 6.4, 7.1;
 * `pos.day.manage` — Owner, Manager and Cashier by default): newest first,
 * Start day when none is open, Close day on the open one (refused while an
 * order is not Done; the dialog lists those orders with Done).
 */
export function DaysPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.day.manage')) {
    return <NoAccessState title="You don't have access to Business days" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DaysScreen />;
}

function DaysScreen() {
  const [token, setToken] = useState(0);
  const load = useCallback((cursor: string | null) => listDays({ limit: 50, cursor }), []);
  const { state, loadMore, retry } = usePagedList<BusinessDay>(`days-${token}`, load, describePosError);
  const [closing, setClosing] = useState<BusinessDay | null>(null);
  const reload = () => setToken(value => value + 1);
  const startDay = useStartDay(reload);

  const rows = state.status === 'live' ? state.rows : [];
  const open = rows.find(day => day.status === 'OPEN') ?? null;

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading business days…" rows={4} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load business days" message={state.message} onRetry={retry} />;
  else if (rows.length === 0) {
    body = <EmptyState icon={<CalendarDaysIcon />} title="No business day yet" message="Start the first day to take orders." />;
  } else {
    body = (
      <ul className="flex flex-col divide-y divide-line" aria-label="Business days">
        {rows.map(day => (
          <li key={day.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13.5px]" data-testid={`day-${day.id}`}>
            <span className="min-w-[90px] text-[16px] font-bold text-ink">{shortDate(day.business_date)}</span>
            <Badge tone={day.status === 'OPEN' ? 'success' : 'neutral'} dot>
              {day.status === 'OPEN' ? 'Open' : 'Closed'}
            </Badge>
            <span className="w-full text-ink-secondary sm:w-auto sm:min-w-0 sm:flex-1">
              Started {formatDateTime(day.opened_at)} by {day.opened_by_name}
              {day.closed_at ? ` · closed ${formatDateTime(day.closed_at)}${day.closed_by_name ? ` by ${day.closed_by_name}` : ''}` : ''}
            </span>
            {day.riders_carried ? (
              <span className="w-full text-[12.5px] font-semibold text-warning-700" data-testid={`day-carried-${day.id}`}>
                {carriedText(day.riders_carried)}
              </span>
            ) : null}
            <span className="text-ink-secondary">
              {day.order_count} {day.order_count === 1 ? 'order' : 'orders'}
              {day.status === 'OPEN' && day.open_order_count > 0 ? ` · ${day.open_order_count} not Done` : ''}
            </span>
            {day.status === 'OPEN' ? (
              <Button size="sm" variant="secondary" onClick={() => setClosing(day)}>
                Close day
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Business days"
        description="Orders are taken only while a day is open. Tokens start at 1 each day; order numbers never restart."
        actions={
          state.status === 'live' && !open ? (
            <Button onClick={startDay.start} loading={startDay.starting}>
              Start day
            </Button>
          ) : null
        }
      />
      <section aria-label="Business days" className="rounded-card border border-line bg-canvas shadow-card">
        {body}
        {state.status === 'live' && state.nextCursor ? <LoadMore noun="days" state={state.more} onLoadMore={loadMore} /> : null}
      </section>
      {closing ? (
        <CloseDayDialog
          day={closing}
          onClosed={() => {
            setClosing(null);
            reload();
          }}
          onClose={() => setClosing(null)}
        />
      ) : null}
    </div>
  );
}
