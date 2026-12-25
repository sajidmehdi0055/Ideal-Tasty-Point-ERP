import { useEffect, useState } from 'react';
import { getTrend, type Period, type Sales, type Trend } from './api';
import { barText, inUnit, ticks, type Unit } from './chart-scale';
import { changeWords, hourLabel, monthName, rupees, shortDay, weekday } from './format';
import { MUTED } from './parts';
import type { Money } from '../pos/types';

/**
 * DASH-1: the bikri chart in plain HTML and CSS — by hour for today, by day for the week and the month. Each bar pair
 * is "before" then "now"; a date without a business day has no bar. Week and month are asked only when opened.
 */
interface Point {
  key: string;
  /** Under the plot; the short form is for a phone; null = no label. */
  label: string | null;
  short: string | null;
  name: string;
  now: Money | null;
  before: Money | null;
}

type Tab = 'day' | Period;
const TABS: { id: Tab; label: string }[] = [{ id: 'day', label: 'Aaj' }, { id: 'week', label: 'Hafta' }, { id: 'month', label: 'Mahina' }];
const BARS: Record<Tab, { width: string; gap: string }> = {
  day: { width: 'w-2 md:w-[18px]', gap: 'gap-1 md:gap-3.5' },
  week: { width: 'w-3 md:w-[34px]', gap: 'gap-2 md:gap-10' },
  month: { width: 'w-[3px] md:w-2', gap: 'gap-px md:gap-1' },
};

function dayPoints(sales: Sales): Point[] {
  return sales.hours.map((x, index) => ({
    key: String(index), label: hourLabel(x.hour), short: hourLabel(x.hour).split(' ')[0]!, name: hourLabel(x.hour), now: x.amount, before: x.previous,
  }));
}
function trendPoints(trend: Trend): Point[] {
  const last = trend.points.length - 1;
  return trend.points.map((x, index) => {
    const day = Number(x.date.slice(8));
    const label = trend.period === 'week' ? weekday(x.date) : day === 1 || day % 5 === 0 || index === last ? String(day) : null;
    return { key: x.date, label, short: trend.period === 'week' ? weekday(x.date).slice(0, 3) : label, name: shortDay(x.date), now: x.amount, before: x.previous };
  });
}

function against(tab: Tab, date: string, previousDate: string | null): string {
  if (tab === 'day') return `pichli ${weekday(date)} isi waqt tak`;
  if (tab === 'week') return 'pichle hafte isi waqt tak';
  return previousDate ? `${monthName(previousDate)} mein isi tareekh tak` : 'pichle mahine isi tareekh tak';
}

function Bars({ points, tab, unit, legend }: { points: Point[]; tab: Tab; unit: Unit; legend: { now: string; before: string } }) {
  const values = points.map(x => ({ now: inUnit(x.now, unit), before: inUnit(x.before, unit) }));
  const axis = ticks(Math.max(0, ...values.flatMap(x => [x.now, x.before])), unit);
  const top = axis[axis.length - 1]!;
  const highest = values.reduce((best, x, index) => (x.now > values[best]!.now ? index : best), 0);
  const lastShown = points.reduce((found, x, index) => (x.now === null ? found : index), -1);
  const height = (value: number) => `${(value / top) * 100}%`;
  const { width, gap } = BARS[tab];
  return (
    // Room above the plot for the figure over the highest bar.
    <div className="pt-4">
      <div className="relative ml-[34px] h-[220px] border-b border-line-strong">
        {axis.map(tick => (
          <div key={tick} aria-hidden="true" className="absolute inset-x-0" style={{ bottom: height(tick) }}>
            {tick === 0 ? null : <div className="h-px bg-line" />}
            <span className="absolute right-full mr-2 -translate-y-1/2 text-[12px] tabular-nums text-ink-muted">{tick}</span>
          </div>
        ))}
        <div className={`absolute inset-0 flex items-stretch ${gap}`}>
          {points.map((point, index) => (
            <button
              key={point.key}
              type="button"
              aria-label={`${point.name}: ${legend.now} ${point.now === null ? '—' : rupees(point.now)}, ${legend.before} ${point.before === null ? '—' : rupees(point.before)}`}
              className="group relative flex min-w-0 flex-1 cursor-default items-end justify-center gap-0.5 border-0 bg-transparent p-0"
            >
              <span className={`${width} rounded-t-[4px] bg-(--dash-previous)`} style={{ height: height(values[index]!.before) }} />
              <span className={`relative ${width} rounded-t-[4px] bg-action`} style={{ height: height(values[index]!.now) }}>
                {values[index]!.now > 0 && (index === highest || index === lastShown) ? (
                  <span className="absolute bottom-full left-1/2 mb-0.5 -translate-x-1/2 text-[12px] font-bold tabular-nums text-ink">{barText(values[index]!.now, unit)}</span>
                ) : null}
              </span>
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute bottom-full z-10 hidden min-w-[140px] rounded-control bg-ink px-2.5 py-2 text-left text-[12px] text-canvas shadow-dropdown group-hover:block group-focus-visible:block ${
                  index < points.length / 2 ? 'left-0' : 'right-0'
                }`}
              >
                <span className="block font-bold">{point.name}</span>
                <span className="block">{legend.now}: {point.now === null ? '—' : rupees(point.now)}</span>
                <span className="block">{legend.before}: {point.before === null ? '—' : rupees(point.before)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
      <div aria-hidden="true" className={`ml-[34px] mt-2 flex ${gap}`}>
        {points.map(point => (
          <span key={point.key} className="flex min-w-0 flex-1 justify-center whitespace-nowrap text-[12px] text-ink-muted">
            <span className="hidden md:inline">{point.label}</span>
            <span className="md:hidden">{point.short}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** Reads the week or month while its tab shows, again whenever the overview was read again; old bars stay meanwhile. */
function useTrend(tab: Tab, serverTime: string) {
  const [answers, setAnswers] = useState<{ week?: Trend; month?: Trend }>({});
  const [failed, setFailed] = useState<Tab | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (tab === 'day') return undefined;
    let ignore = false;
    getTrend(tab).then(
      answer => {
        if (ignore) return;
        setAnswers(previous => ({ ...previous, [tab]: answer }));
        setFailed(null);
      },
      () => {
        if (!ignore) setFailed(tab);
      },
    );
    return () => {
      ignore = true;
    };
  }, [tab, serverTime, again]);
  return { trend: tab === 'day' ? undefined : answers[tab], failed: failed === tab, retry: () => { setFailed(null); setAgain(x => x + 1); } };
}

export function SalesChart({ sales, date, serverTime, quiet, className }: { sales: Sales; date: string; serverTime: string; quiet: boolean; className: string }) {
  const [tab, setTab] = useState<Tab>('day');
  const { trend, failed, retry } = useTrend(quiet ? 'day' : tab, serverTime);
  const title = tab === 'day' ? 'Aaj, ghante ke hisaab se' : tab === 'week' ? 'Is hafte, din ke hisaab se' : 'Is mahine, din ke hisaab se';
  if (quiet) {
    return (
      <section className={`${className} flex flex-col`}>
        <h2 className="m-0 text-[14px] font-semibold">{title}</h2>
        <p className="m-0 flex min-h-28 flex-1 items-center justify-center text-center text-ink-muted">Chart pehle order ke baad banega.</p>
      </section>
    );
  }
  const total = tab === 'day' ? sales.total : trend?.total;
  const change = changeWords(tab === 'day' ? sales.change.total : (trend?.change ?? null));
  const points = tab === 'day' ? dayPoints(sales) : trend ? trendPoints(trend) : null;
  const previousDate = trend?.points[trend.points.length - 1]?.previous_date ?? null;
  const legend =
    tab === 'day'
      ? { now: 'Aaj', before: `Pichli ${weekday(date)}` }
      : tab === 'week'
        ? { now: 'Yeh hafta', before: 'Pichla hafta' }
        : { now: monthName(date), before: previousDate ? monthName(previousDate) : 'Pichla mahina' };
  const empty = tab === 'day' && sales.orders === 0;
  return (
    <section className={`${className} flex flex-col gap-3`}>
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <h2 className="m-0 text-[14px] font-semibold">{title}</h2>
          <p className={`m-0 ${MUTED}`}>
            {total === undefined ? '…' : <b className="text-ink">{rupees(total)}</b>}
            {change ? ` ${against(tab, date, previousDate)} se ${change.text}` : null}
          </p>
        </div>
        <div className="flex shrink-0 rounded-[11px] bg-canvas-hover p-[3px]" role="group" aria-label="Muddat">
          {TABS.map(x => (
            <button
              key={x.id}
              type="button"
              aria-pressed={tab === x.id}
              onClick={() => setTab(x.id)}
              className={`h-9 min-w-[66px] flex-1 rounded-lg border-0 px-3 text-[13px] ${
                tab === x.id ? 'bg-canvas font-bold text-action shadow-card' : 'bg-transparent font-semibold text-ink-secondary'
              }`}
            >
              {x.label}
            </button>
          ))}
        </div>
      </div>
      {failed ? (
        <p className="m-0 flex min-h-28 items-center justify-center gap-2 text-ink-secondary">
          Chart nahi aa saka.
          <button type="button" className="min-h-11 font-semibold text-action underline" onClick={retry}>Dobara</button>
        </p>
      ) : empty ? (
        <p className="m-0 flex min-h-[220px] items-center justify-center text-center text-ink-muted">Chart pehle order ke baad banega.</p>
      ) : points === null ? (
        <p role="status" className="m-0 flex min-h-[220px] items-center justify-center text-ink-muted">Chart ban raha hai…</p>
      ) : (
        <>
          <div className="flex items-center gap-4 text-[12px] text-ink-secondary">
            <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px] bg-action" />{legend.now}</span>
            <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px] bg-(--dash-previous)" />{legend.before}</span>
            <span className="ml-auto text-ink-muted">{tab === 'day' ? 'Hazaar Rs' : 'Lakh Rs'}</span>
          </div>
          <Bars points={points} tab={tab} unit={tab === 'day' ? 'thousand' : 'lakh'} legend={legend} />
        </>
      )}
    </section>
  );
}
