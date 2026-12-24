import type { ComponentType, SVGProps } from 'react';
import { CircleCheckIcon, ClockIcon, TrendingDownIcon, TriangleAlertIcon } from '../../design-system/icons';
import type { ApprovalType } from './api';
import { CARD, MUTED, ScreenLink } from './parts';

/** DASH-1: what waits for this person ("Manzoori ke liye") and what to look at ("Dhyan dein"). */
const APPROVALS: Record<ApprovalType, { label: string; to: string }> = {
  DISCOUNT: { label: 'Discount', to: '/pos/approvals' },
  CANCEL: { label: 'Cancel', to: '/pos/approvals' },
  REFUND: { label: 'Refund', to: '/pos/approvals' },
  BLACKLIST: { label: 'Blacklist', to: '/pos/approvals' },
  CREDIT: { label: 'Udhaar had se zyada', to: '/pos/credit-approvals' },
  SUPPLIER_PAYMENT: { label: 'Supplier payment', to: '/supplier-payments' },
  RECIPE: { label: 'Recipe', to: '/stock/recipe-approvals' },
  WASTAGE: { label: 'Wastage', to: '/stock/wastage' },
  DEMAND: { label: 'Kitchen demand', to: '/stock/demands' },
  COUNT: { label: 'Stock count', to: '/stock/counts' },
};

interface Chip {
  key: string;
  label: string;
  to: string;
  count: number;
  tone: 'action' | 'danger' | 'warning';
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
}
const TONES = { action: 'bg-info-50 text-info-700', danger: 'bg-danger-50 text-danger-700', warning: 'bg-warning-50 text-warning-700' };
const ICON_TONES = { action: '', danger: 'text-danger-700', warning: 'text-warning-700' };
const CHIP = 'flex min-h-11 items-center gap-2 rounded-[9px] border border-line-strong bg-canvas py-1.5 pl-2.5 pr-3.5 text-[13.5px] font-semibold leading-tight text-ink';

/** On a phone the chips sit two a row; in the approvals an odd last chip takes the whole row (design 02-phone). */
function ChipRow({ title, note, chips, fillLast = false }: { title: string; note: string; chips: Chip[]; fillLast?: boolean }) {
  return (
    <div className="flex flex-col gap-2.5 md:flex-row md:items-center">
      <div className="flex shrink-0 items-baseline justify-between gap-2 md:w-[168px] md:flex-col md:items-start md:gap-0">
        <h2 className="m-0 text-[14px] font-semibold">{title}</h2>
        <span className={MUTED}>{note}</span>
      </div>
      <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 md:flex md:flex-wrap md:gap-2.5">
        {chips.map(chip => {
          const Icon = chip.icon;
          const body = (
            <>
              <span className={`flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-1 text-[12.5px] font-extrabold ${TONES[chip.tone]}`}>{chip.count}</span>
              {Icon ? <Icon className={`hidden h-4 w-4 shrink-0 md:block ${ICON_TONES[chip.tone]}`} /> : null}
              <span>{chip.label}</span>
            </>
          );
          return (
            <li key={chip.key} className={`flex [&>*]:flex-1 ${fillLast ? 'last:odd:col-span-2' : ''}`}>
              <ScreenLink to={chip.to} className={`${CHIP} hover:bg-canvas-hover`} plain={CHIP}>
                {body}
              </ScreenLink>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Alerts({ approvals, lateRiders, minusStock, lowStock, pending }: {
  approvals: readonly { type: ApprovalType; count: number }[];
  lateRiders: number;
  minusStock: number;
  lowStock: number;
  /** A count is still on its way: "nothing is waiting" is not said yet. */
  pending: boolean;
}) {
  const waiting: Chip[] = approvals.map(x => ({ key: x.type, ...APPROVALS[x.type], count: x.count, tone: 'action' }));
  const all: Chip[] = [
    { key: 'late', label: 'Rider late', to: '/pos/riders', count: lateRiders, tone: 'danger', icon: ClockIcon },
    { key: 'minus', label: 'Minus stock', to: '/stock/negative', count: minusStock, tone: 'danger', icon: TrendingDownIcon },
    { key: 'low', label: 'Kam stock', to: '/stock/reorder', count: lowStock, tone: 'warning', icon: TriangleAlertIcon },
  ];
  const alerts = all.filter(x => x.count > 0);
  if (waiting.length === 0 && alerts.length === 0) {
    if (pending) return null;
    return (
      <section className={`${CARD} flex items-center gap-3 px-5 py-4`}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-success-50 text-success-700">
          <CircleCheckIcon className="h-[18px] w-[18px]" />
        </span>
        <div>
          <h2 className="m-0 text-[14px] font-semibold">Aap ka koi kaam ruka hua nahi hai</h2>
          <p className={`m-0 ${MUTED}`}>Manzoori ya alert aate hi yahan nazar aayega.</p>
        </div>
      </section>
    );
  }
  const total = waiting.reduce((sum, x) => sum + x.count, 0);
  return (
    <section className={`${CARD} flex flex-col gap-3 px-4 py-3.5 md:px-5`} aria-label="Kaam aur alerts">
      {waiting.length > 0 ? <ChipRow title="Manzoori ke liye" note={`${total} kaam ruke hain`} chips={waiting} fillLast /> : null}
      {waiting.length > 0 && alerts.length > 0 ? <div className="h-px bg-line" /> : null}
      {alerts.length > 0 ? <ChipRow title="Dhyan dein" note="Rider aur stock" chips={alerts} /> : null}
    </section>
  );
}
