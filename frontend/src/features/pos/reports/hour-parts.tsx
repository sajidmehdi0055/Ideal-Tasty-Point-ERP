import type { Money } from '../types';
import { Note } from './sales-parts';

/** Mahir 8.4: how the sale by hour writes hours, shades cells and draws its columns (docs/design/mahir-8.4). */

const suffix = (hour: number) => (hour % 24 < 12 ? 'AM' : 'PM');
const clockHour = (hour: number) => (hour % 12 === 0 ? 12 : hour % 12);
/** The hours from the start of `first` to the end of `last`: "6–10 PM", "11 AM–12 PM". */
export const hoursText = (first: number, last: number) =>
  `${clockHour(first)}${suffix(first) === suffix(last + 1) ? '' : ` ${suffix(first)}`}–${clockHour(last + 1)} ${suffix(last + 1)}`;
/** One hour: "8–9 PM". */
export const hourText = (hour: number) => hoursText(hour, hour);
/** Where an hour starts: "8 PM". */
export const hourShort = (hour: number) => `${clockHour(hour)} ${suffix(hour)}`;

/** H-1, H-2: on the screen and in the print; the CSV has the same text. */
export const HourNote = () => (
  <Note testId="hour-note">
    Ghanta = jis waqt order likha gaya; baad mein add hui cheez aur baad mein mila paisa bhi usi ghante mein hai. Raat 12 ke baad ke orders usi din mein ginte hain jis din ka hisaab khula tha.
  </Note>
);

/** H-7: a cell's colour by its share of the table's highest cell; the figure stands in it always. */
export function depthClass(value: number, highest: number): string {
  if (value <= 0 || highest <= 0) return 'text-ink-secondary';
  const share = value / highest;
  if (share >= 0.65) return 'bg-primary-600 text-white';
  return share >= 0.4 ? 'bg-primary-600/40' : share >= 0.2 ? 'bg-primary-600/20' : 'bg-primary-600/8';
}
export const highestOf = (rows: readonly (readonly (Money | number)[])[]) => rows.reduce((best, row) => row.reduce<number>((most, value) => Math.max(most, Number(value)), best), 0);

const BAR_HEIGHT = 185;
export interface ChartHour {
  hour: number;
  /** On hover: the hour and its figures. */
  tip: string;
  sale: Money | null;
  /** The usual day's, beside it in grey. */
  usual?: Money | null;
}
/** The columns of the sale by hour; the highest sale is written on its column, every figure is in the table under the chart. */
export function HourChart({ label, hours, compared = false }: { label: string; hours: readonly ChartHour[]; compared?: boolean }) {
  const highest = highestOf(hours.map(entry => [entry.sale ?? '0.00', entry.usual ?? '0.00']));
  const top = hours.reduce<ChartHour | null>((best, entry) => (Number(entry.sale ?? 0) > Number(best?.sale ?? 0) ? entry : best), null);
  const height = (value: Money | null | undefined) => (highest > 0 ? Math.round((Number(value ?? 0) / highest) * BAR_HEIGHT) : 0);
  const bar = `rounded-t-[4px] ${compared ? 'w-4 max-w-[36%]' : 'w-6 max-w-[70%]'}`;
  return (
    <>
      <div role="img" aria-label={label} className="flex h-[215px] items-end border-b border-line-strong">
        {hours.map(entry => (
          <div key={entry.hour} title={entry.tip} className="flex h-full min-w-0 flex-1 items-end justify-center gap-0.5 hover:bg-canvas-hover">
            {compared ? <div className={`${bar} bg-ink-muted/60`} style={{ height: height(entry.usual) }} /> : null}
            <div className={`${bar} relative bg-primary-600`} style={{ height: height(entry.sale) }}>
              {entry === top ? (
                <div style={{ bottom: `calc(100% + ${Math.max(0, height(entry.usual) - height(entry.sale))}px)` }} className="absolute left-1/2 -translate-x-1/2 pb-1 text-[12px] font-bold whitespace-nowrap text-ink">{Math.round(Number(entry.sale)).toLocaleString('en-US')}</div>
              ) : null}
            </div>
          </div>
        ))}
      </div>
      <div aria-hidden="true" className="flex pt-1.5">
        {hours.map(({ hour }, index) => (
          <div key={hour} className={`flex min-w-0 flex-1 justify-center text-[12px] whitespace-nowrap text-ink-secondary ${index % 3 === 0 ? '' : 'invisible lg:visible'}`}>
            {hourShort(hour)}
          </div>
        ))}
      </div>
    </>
  );
}
export const Swatch = ({ tone, children }: { tone: 'sale' | 'usual'; children: string }) => (
  <span className="inline-flex items-center gap-1.5">
    <span className={`h-3 w-3 rounded-[3px] ${tone === 'sale' ? 'bg-primary-600' : 'bg-ink-muted/60'}`} />
    {children}
  </span>
);
