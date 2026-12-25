import { useRef, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, NoAccessState } from '../../../design-system/components';
import { DownloadIcon } from '../../../design-system/icons';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { useCsvDownload } from '../../stock/reports/shared';
import { describePosError } from '../messages';
import { useDayRange } from '../reports/sales-parts';
import { downloadRiderPerformance, RIDER_HUB_MAX_DAYS } from './api';
import { NowTab } from './NowTab';
import { PerformanceTab, ReturnedTab } from './PeriodTabs';
import { TripsTab, useDayChoice } from './TripsTab';

/**
 * Rider hub `/pos/rider-hub` (Mahir 9.3, docs/engineering/mahir-9.3-rider-hub-contract.md; design docs/design/mahir-9.3):
 * four tabs that only show existing data: riders now, the trips of a day, orders cancelled on the way, performance.
 * `pos.rider.view`. No money and no write (R-1, AC-6).
 */
export function RiderHubPage() {
  if (!can(useCurrentUser(), 'pos.rider.view')) {
    return <NoAccessState title="You don't have access to Rider hub" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <RiderHubScreen />;
}

const TABS = [
  { id: 'abhi', label: 'Abhi' },
  { id: 'chakkar', label: 'Chakkar' },
  { id: 'wapas', label: 'Wapas aaye orders' },
  { id: 'karkardagi', label: 'Karkardagi' },
] as const;
type Tab = (typeof TABS)[number]['id'];

function RiderHubScreen() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find(entry => entry.id === params.get('tab'))?.id ?? 'abhi';
  const range = useDayRange({ maxDays: RIDER_HUB_MAX_DAYS, initial: 'THIS_WEEK', compact: { TODAY: 'Aaj', THIS_WEEK: 'Yeh hafta', THIS_MONTH: 'Yeh mahina' } });
  const day = useDayChoice(tab === 'chakkar');
  const { downloading, exportCsv } = useCsvDownload(() => downloadRiderPerformance(range.days!), describePosError);
  const list = useRef<HTMLDivElement>(null);
  const byPeriod = tab === 'wapas' || tab === 'karkardagi';

  /** The arrows, Home and End move between the tabs; Enter or Space opens one (a step of Back each). */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const tabs = [...(list.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const at = tabs.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (at < 0 || to === undefined) return;
    event.preventDefault();
    tabs[to]?.focus();
  }

  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="rider-hub">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-3">
        <h2 className="text-[24px] leading-tight font-extrabold text-ink">Rider hub</h2>
        {tab === 'abhi' ? <p className="text-[13px] text-ink-secondary">Khud taaza hota hai</p> : null}
        {tab === 'karkardagi' ? (
          <Button variant="secondary" className="min-h-11" onClick={() => void exportCsv()} loading={downloading} disabled={range.days === null}>
            <DownloadIcon className="h-4 w-4" /> CSV
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div ref={list} role="tablist" aria-label="Rider hub" className="flex flex-wrap gap-2.5" onKeyDown={onKeyDown}>
          {TABS.map(entry => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              id={`rider-hub-tab-${entry.id}`}
              aria-selected={tab === entry.id}
              aria-controls="rider-hub-panel"
              tabIndex={tab === entry.id ? 0 : -1}
              onClick={() => {
                if (tab !== entry.id) setParams({ tab: entry.id });
              }}
              className={`min-h-11 rounded-control border px-4 text-[14px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${tab === entry.id ? 'border-ink bg-ink text-canvas' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'}`}
            >
              {entry.label}
            </button>
          ))}
        </div>
        {byPeriod ? <div className="flex max-w-full flex-wrap gap-2.5">{range.fields}</div> : null}
        {tab === 'chakkar' ? day.field : null}
      </div>
      {byPeriod && range.error ? (
        <p role="alert" className="text-[13px] font-medium text-danger-700">
          {range.error}
        </p>
      ) : null}
      <div role="tabpanel" id="rider-hub-panel" aria-labelledby={`rider-hub-tab-${tab}`} className="flex min-w-0 flex-col gap-4">
        {tab === 'abhi' ? <NowTab /> : null}
        {tab === 'chakkar' ? <TripsTab dayId={day.dayId} problem={day.problem} onRetry={day.retry} /> : null}
        {tab === 'wapas' && !range.error ? <ReturnedTab days={range.days} /> : null}
        {tab === 'karkardagi' && !range.error ? <PerformanceTab days={range.days} riderId={params.get('rider')} /> : null}
      </div>
    </div>
  );
}
