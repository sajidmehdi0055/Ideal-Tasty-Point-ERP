import { paisaOf } from '../pos/money';
import type { Money } from '../pos/types';

/** DASH-1: the chart's axis. Day bars are in thousands of rupees, week and month bars in lakh. */
export type Unit = 'thousand' | 'lakh';
const UNIT_RUPEES: Record<Unit, number> = { thousand: 1000, lakh: 100_000 };

export const inUnit = (value: Money | null, unit: Unit) => (value === null ? 0 : Math.max(0, Number(paisaOf(value)) / 100 / UNIT_RUPEES[unit]));

/** Ticks from 0 in steps of 1, 2 or 5 × a power of ten; at least one step. */
export function ticks(max: number, unit: Unit): number[] {
  const wanted = (max || 1) / (unit === 'thousand' ? 3 : 4);
  const power = 10 ** Math.floor(Math.log10(wanted));
  const step = power * ([1, 2, 5, 10].find(x => x * power >= wanted * 0.999) ?? 10);
  const count = Math.max(1, Math.ceil(max / step - 1e-9));
  return Array.from({ length: count + 1 }, (_, index) => Number((index * step).toPrecision(12)));
}

/** The figure written over a bar: "52", "3.05". */
export function barText(value: number, unit: Unit): string {
  if (unit === 'lakh') return value.toFixed(2);
  return value >= 10 ? String(Math.round(value)) : String(Number(value.toFixed(1)));
}
