import { useEffect, useMemo, useState } from 'react';
import { navSectionsFor } from '../../app/shell/nav-items';
import { ErrorState, LoadingState, NoAccessState } from '../../design-system/components';
import { useCurrentUser } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { useCopyAge } from '../../lib/copy-status';
import { Alerts } from './Alerts';
import type { Dashboard } from './api';
import './dashboard.css';
import { longDay, spokenTime, time } from './format';
import { DrawerCard, lateRiders, OwedCards, PreviousDay, RidersCard } from './Money';
import { CARD, MayOpen, MUTED } from './parts';
import { SalesChart } from './SalesChart';
import { SalesPanel } from './SalesPanel';
import { OpenOrders, OrderTypes, Payments, TopItems } from './Tables';
import { useDashboard } from './use-dashboard';

/**
 * Dashboard `/dashboard` (DASH-1, docs/engineering/dash-1-contract.md; design docs/design/dash-1). Read only. It shows
 * the parts the server sent: a part this person may not see is simply not there.
 */
/** Minute labels ("12 min late") move with this device's clock; no request is made. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function DateLine({ data, failed }: { data: Dashboard; failed: boolean }) {
  // On the VPS's copy (ADR-0028) the bar above says how old the figures are; "Live" here would contradict it.
  const onCopy = useCopyAge() !== null;
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="m-0 text-[17px] font-bold md:text-[18px]">{longDay(data.business_date)}</h2>
        <p className="m-0 text-[13.5px] text-ink-secondary">
          {data.day ? (
            <>
              Din {spokenTime(data.day.opened_at)} par shuru hua.
              <span className="max-md:hidden"> Raqam khud taza hoti rehti hain.</span>
            </>
          ) : (
            'Aaj ka din abhi shuru nahi hua.'
          )}
        </p>
      </div>
      {onCopy ? null : (
        <p className="m-0 flex items-center gap-2.5">
          <span role="status" className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${failed ? 'bg-warning-50 text-warning-700' : 'bg-success-50 text-success-700'}`}>
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
            {failed ? 'Rabta nahi' : 'Live'}
          </span>
          <span className={MUTED}>
            {time(data.server_time)}
            <span className="max-md:hidden"> tak</span>
          </span>
        </p>
      )}
    </div>
  );
}

function DashboardView({ data, failed, stockPending, now }: { data: Dashboard; failed: boolean; stockPending: boolean; now: number }) {
  const { sales, orders_open: open, drawers, riders } = data;
  const quiet = data.day === null;
  const hasAlerts = data.approvals !== undefined || data.minus_stock !== undefined || data.low_stock !== undefined || riders !== undefined;
  const half = 'px-4 py-4 md:px-6 md:py-5';
  return (
    <div className="dash flex flex-col gap-4 text-[14px] text-ink" data-testid="dashboard">
      <DateLine data={data} failed={failed} />
      {hasAlerts ? (
        <Alerts approvals={data.approvals ?? []} lateRiders={riders ? lateRiders(riders, now) : 0} minusStock={data.minus_stock ?? 0} lowStock={data.low_stock ?? 0} pending={stockPending} />
      ) : null}
      {sales ? (
        <div className="flex flex-col gap-4 lg:flex-row lg:flex-wrap lg:gap-0 lg:rounded-card lg:border lg:border-line lg:bg-canvas lg:shadow-card">
          <SalesPanel sales={sales} date={data.business_date} quiet={quiet} className={`${CARD} ${half} lg:flex-[1_1_300px] lg:rounded-r-none lg:border-0 lg:border-r lg:bg-transparent lg:shadow-none`} />
          <SalesChart sales={sales} date={data.business_date} serverTime={data.server_time} quiet={quiet} className={`${CARD} ${half} lg:flex-[3_1_520px] lg:border-0 lg:bg-transparent lg:shadow-none`} />
        </div>
      ) : null}
      {!quiet && (sales || open) ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-4">
          <div className="flex min-w-0 flex-col gap-4">
            {sales ? <OrderTypes sales={sales} /> : null}
            {open ? <OpenOrders counts={open} /> : null}
          </div>
          {sales ? <Payments sales={sales} /> : null}
          {sales ? <TopItems items={sales.top_items} /> : null}
        </div>
      ) : null}
      {/* Orders still out with a rider are shown even before a day is opened. */}
      {quiet && open && open.with_rider + open.kitchen + open.ready > 0 ? <OpenOrders counts={open} /> : null}
      {drawers || riders ? (
        <div className="flex flex-wrap items-stretch gap-4">
          {drawers ? <DrawerCard drawers={drawers} quiet={quiet} /> : null}
          {riders ? <RidersCard riders={riders} now={now} /> : null}
        </div>
      ) : null}
      {quiet && sales?.previous_day ? <PreviousDay day={sales.previous_day} /> : null}
      <OwedCards data={data} />
    </div>
  );
}

/** Opening /dashboard needs one of its two permissions, as on the server; without one nothing is asked for. */
export function DashboardPage() {
  const { permissions } = useCurrentUser();
  if (!(permissions ?? []).some(code => code === 'dashboard.view' || code === 'dashboard.supplier.view')) {
    return <NoAccessState title="You don't have access to the Dashboard" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <Figures />;
}

function Figures() {
  const { permissions, role } = useCurrentUser();
  const mayOpen = useMemo(() => new Set(navSectionsFor(permissions ?? [], role).flatMap(section => section.items.map(item => item.to))), [permissions, role]);
  // The same two permissions the server asks for.
  const wantsStock = (permissions ?? []).includes('dashboard.view') && (permissions ?? []).includes('stock.negative.view');
  const { data, failed, offsetMs, stockPending, refresh } = useDashboard(wantsStock);
  const now = useMinuteClock() + offsetMs;
  if (!data) {
    return failed ? (
      <ErrorState title="Dashboard nahi khul saka" message="Server se jawab nahi mila." onRetry={refresh} />
    ) : (
      <LoadingState label="Dashboard ban raha hai…" rows={8} />
    );
  }
  return (
    <MayOpen.Provider value={mayOpen}>
      <DashboardView data={data} failed={failed} stockPending={stockPending} now={Math.max(now, Date.parse(data.server_time))} />
    </MayOpen.Provider>
  );
}
