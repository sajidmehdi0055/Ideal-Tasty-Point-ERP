import type { Money } from '../types';
import { count } from './sales-format';

/**
 * Mahir 8.7: the chart of one category (docs/design/mahir-8.7/Category): how much each item sold (across) and what one of it
 * earns (up), with the two lines that make the four groups. Plain SVG; the lines come from the server.
 */
export interface ChartItem {
  key: string;
  name: string;
  quantity: number;
  profitEach: Money;
}
type Box = { left: number; right: number; top: number; bottom: number };

/** `left` is the least room for the figures of the upright axis; longer ones move the plot to the right. */
const PLOT = { left: 70, right: 1060, top: 20, bottom: 410 };
const [WIDTH, HEIGHT] = [1090, 470];
const LETTER = 7.4;
const figure = (value: number) => (value < 0 ? `−${count(-value)}` : count(value));

/** Round steps (1, 2, 2.5 or 5 × 10ⁿ), at most five of them, from `low` (0 or a loss) to above `high`. */
export function axis(low: number, high: number, whole = false): number[] {
  const span = Math.max(high, 0) - Math.min(low, 0) || 1;
  const power = 10 ** Math.floor(Math.log10(span / 5));
  const nice = [1, 2, 2.5, 5, 10].map(factor => factor * power).find(size => size * 5 >= span - 1e-9) ?? span;
  const step = whole ? Math.max(1, Math.ceil(nice)) : nice;
  const first = Math.floor(Math.min(low, 0) / step + 1e-9);
  const last = Math.max(Math.ceil(Math.max(high, 0) / step - 1e-9), first + 1);
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toFixed(6)));
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
interface Placed extends ChartItem {
  x: number;
  y: number;
  /** Null: no free place beside the point; its name is in the tip and in the table. */
  label: { x: number; y: number; anchor: 'start' | 'end' } | null;
}
/** Each point, and its name above, below or beside it where nothing else stands; the first items first. */
function place(items: readonly ChartItem[], toX: (value: number) => number, toY: (value: number) => number, left: number, taken: Box[]): Placed[] {
  const points = items.map(item => ({ ...item, x: toX(item.quantity), y: toY(Number(item.profitEach)) }));
  const boxes = [...taken, ...points.map(({ x, y }) => ({ left: x - 8, right: x + 8, top: y - 8, bottom: y + 8 }))];
  return points.map(point => {
    const width = point.name.length * LETTER;
    for (const [dx, dy, anchor] of [[-8, -13, 'start'], [8, -13, 'end'], [-8, 22, 'start'], [8, 22, 'end'], [13, 5, 'start'], [-13, 5, 'end']] as const) {
      const x = point.x + dx;
      const y = point.y + dy;
      const box = { left: anchor === 'start' ? x : x - width, right: anchor === 'start' ? x + width : x, top: y - 12, bottom: y + 4 };
      if (box.left < left || box.right > PLOT.right || box.top < PLOT.top || box.bottom > PLOT.bottom || boxes.some(other => overlaps(box, other))) continue;
      boxes.push(box);
      return { ...point, label: { x, y, anchor } };
    }
    return { ...point, label: null };
  });
}

export function MenuChart({ label, items, sellsFrom, earnsFrom, corners }: {
  label: string;
  items: readonly ChartItem[];
  sellsFrom: number;
  earnsFrom: Money;
  /** The names of the four parts: above left, above right, below left, below right. */
  corners: readonly [string, string, string, string];
}) {
  const profits = [...items.map(item => Number(item.profitEach)), Number(earnsFrom)];
  const across = axis(0, Math.max(sellsFrom, ...items.map(item => item.quantity)), true);
  const up = axis(Math.min(...profits), Math.max(...profits));
  const scale = (ticks: number[], start: number, end: number) => (value: number) => start + ((value - ticks[0]!) / (ticks.at(-1)! - ticks[0]!)) * (end - start);
  // Beside the axis title (up to 20) and before the plot (8).
  const left = Math.max(PLOT.left, Math.max(...up.map(value => figure(value).length)) * LETTER + 32);
  const toX = scale(across, left, PLOT.right);
  const toY = scale(up, PLOT.bottom, PLOT.top);
  const [lineX, lineY] = [toX(sellsFrom), toY(Number(earnsFrom))];
  const cornerTexts = corners.map((text, index) => {
    const right = index % 2 === 1;
    const [x, y] = [right ? PLOT.right - 10 : left + 10, index < 2 ? PLOT.top + 20 : PLOT.bottom - 10];
    const width = text.length * 8.2;
    return { text, x, y, anchor: right ? ('end' as const) : ('start' as const), box: { left: right ? x - width : x, right: right ? x : x + width, top: y - 13, bottom: y + 4 } };
  });
  const placed = place(items, toX, toY, left, cornerTexts.map(corner => corner.box));
  const unnamed = placed.filter(point => point.label === null).length;
  return (
    <>
      <div className="overflow-x-auto print:overflow-visible">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label} className="block h-auto w-full min-w-[760px] text-[13px] print:min-w-0">
          <rect x={left} y={PLOT.top} width={PLOT.right - left} height={PLOT.bottom - PLOT.top} className="fill-canvas-muted stroke-line" />
          <rect x={lineX} y={PLOT.top} width={PLOT.right - lineX} height={lineY - PLOT.top} className="fill-info-50" />
          {across.map(value => (
            <text key={value} x={toX(value)} y={430} textAnchor="middle" className="fill-ink-secondary">
              {figure(value)}
            </text>
          ))}
          {up.map(value => (
            <text key={value} x={left - 8} y={toY(value) + 4} textAnchor="end" className="fill-ink-secondary">
              {figure(value)}
            </text>
          ))}
          {up[0]! < 0 ? <line x1={left} x2={PLOT.right} y1={toY(0)} y2={toY(0)} className="stroke-line-strong" data-testid="zero-line" /> : null}
          <line x1={lineX} x2={lineX} y1={PLOT.top} y2={PLOT.bottom} strokeDasharray="5 4" className="stroke-ink-muted" data-testid="sells-line" />
          <line x1={left} x2={PLOT.right} y1={lineY} y2={lineY} strokeDasharray="5 4" className="stroke-ink-muted" data-testid="earns-line" />
          {cornerTexts.map(corner => (
            <text key={corner.text} x={corner.x} y={corner.y} textAnchor={corner.anchor} className="fill-ink-secondary text-[14px] font-extrabold">
              {corner.text}
            </text>
          ))}
          {placed.map(point => (
            <g key={point.key} data-testid={`point-${point.key}`}>
              <circle cx={point.x} cy={point.y} r={7} strokeWidth={2} className="fill-primary-600 stroke-canvas">
                <title>{`${point.name}: ${count(point.quantity)} bika, fi item Rs ${figure(Number(point.profitEach))}`}</title>
              </circle>
              {point.label ? (
                <text x={point.label.x} y={point.label.y} textAnchor={point.label.anchor} className="fill-ink text-[13.5px]">
                  {point.name}
                </text>
              ) : null}
            </g>
          ))}
          <text x={(left + PLOT.right) / 2} y={464} textAnchor="middle" className="fill-ink-secondary text-[13.5px] font-bold">
            Kitna bika
          </text>
          <text transform={`translate(16 ${(PLOT.top + PLOT.bottom) / 2}) rotate(-90)`} textAnchor="middle" className="fill-ink-secondary text-[13.5px] font-bold">
            Bachat fi item (Rs)
          </text>
        </svg>
      </div>
      {unnamed > 0 ? (
        <p className="mt-2 text-ink-secondary print:text-[9.5px]">
          {count(unnamed)} {unnamed === 1 ? 'item ka naam' : 'items ke naam'} jagah kam hone ki wajah se naqshe par nahi likhe; sab neeche table mein hain.
        </p>
      ) : null}
    </>
  );
}
