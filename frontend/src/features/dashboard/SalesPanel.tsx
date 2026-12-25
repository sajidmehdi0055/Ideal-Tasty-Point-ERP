import { TrendingDownIcon, TrendingUpIcon } from '../../design-system/icons';
import type { CountAmount, Sales } from './api';
import { averageRs, changeWords, rupees, weekday } from './format';
import { MUTED, ScreenLink } from './parts';

/** DASH-1: "Aaj ki bikri" with the same weekday a week before at the same time, orders, average bill and the losses. */
function ChangeBadge({ value }: { value: string | null }) {
  const change = changeWords(value);
  if (!change) return <span className={MUTED}>—</span>;
  const tone = change.direction === 'up' ? 'bg-success-50 text-success-700' : change.direction === 'down' ? 'bg-danger-50 text-danger-700' : 'bg-canvas-hover text-ink-secondary';
  const Icon = change.direction === 'down' ? TrendingDownIcon : TrendingUpIcon;
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${tone}`}>
      {change.direction === 'same' ? null : <Icon className="h-3 w-3" />}
      {change.text}
    </span>
  );
}

function LossRow({ label, figures }: { label: string; figures: CountAmount }) {
  return (
    <li className="flex min-h-9 items-center gap-2">
      <ScreenLink to="/pos/reports/day" className="font-semibold text-action underline" plain="font-semibold">
        {label}
      </ScreenLink>
      <span className={MUTED}>{figures.count} dafa</span>
      <span className="ml-auto font-bold tabular-nums">{rupees(figures.amount)}</span>
    </li>
  );
}

const TITLE = 'm-0 text-[14px] font-semibold text-ink-secondary';
const BIG = 'm-0 text-[36px] font-extrabold leading-tight tabular-nums md:text-[40px]';

export function SalesPanel({ sales, date, quiet, className }: { sales: Sales; date: string; quiet: boolean; className: string }) {
  if (quiet) {
    return (
      <section className={className}>
        <h2 className={TITLE}>Aaj ki bikri</h2>
        <p className={BIG}>{rupees(sales.total)}</p>
        <p className={`m-0 ${MUTED}`}>Pehla order aate hi yeh raqam chalne lagegi.</p>
      </section>
    );
  }
  const { previous } = sales;
  return (
    <section className={className}>
      <h2 className={TITLE}>Aaj ki bikri</h2>
      <p className={BIG}>{rupees(sales.total)}</p>
      <div className="flex flex-col items-start gap-1">
        <ChangeBadge value={sales.change.total} />
        <p className={`m-0 ${MUTED}`}>
          pichli {weekday(date)} isi waqt tak {previous ? rupees(previous.total) : '—'}
        </p>
      </div>
      <div className="my-2 h-px bg-line" />
      <div className="grid grid-cols-2 gap-3">
        {[
          { label: 'Orders', value: sales.orders.toLocaleString('en-US'), change: sales.change.orders, before: previous ? previous.orders.toLocaleString('en-US') : null },
          { label: 'Average bill', value: averageRs(sales.average), change: sales.change.average, before: previous ? averageRs(previous.average) : null },
        ].map(x => (
          <div key={x.label} className="flex flex-col items-start gap-0.5">
            <span className={MUTED}>{x.label}</span>
            <span className="text-[22px] font-extrabold tabular-nums">{x.value}</span>
            <ChangeBadge value={x.change} />
            {x.before === null ? null : <span className={MUTED}>pehle {x.before}</span>}
          </div>
        ))}
      </div>
      <div className="my-2 h-px bg-line" />
      <ul className="m-0 list-none p-0">
        <LossRow label="Discount" figures={sales.discounts} />
        <LossRow label="Cancel" figures={sales.cancellations} />
        <LossRow label="Refund" figures={sales.refunds} />
      </ul>
    </section>
  );
}
