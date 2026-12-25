import { useState } from 'react';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import type { Money } from '../types';
import type { CategoriesReport, ItemsReport, ReportColumn } from './item-sales-types';
import { amount, count, dayShort, spanText, wholeRupees } from './sales-format';
import { Choice, Note } from './sales-parts';

/** Mahir 8.3: what Item sale and Category aur department share. */
export const DEALS = 'deals';
export const DEALS_NAME = 'Deals';
export const departmentNames = (names: readonly (string | null)[]) => names.map(name => name ?? DEALS_NAME).join(', ');

/** "12.7"; "—" against a total of 0. */
export const percent = (share: string | null) => (share === null ? '—' : share.replace('-', '−'));
export const wholePercent = (share: string | null) => (share === null ? '—' : '100');
/** An average in whole rupees; "—" without one. */
export const averageText = (value: Money | null) => (value === null ? '—' : wholeRupees(value));

/** I-2 (PKQ-226): on the screen and in the print; the CSV has the same text. */
export const CategoryNote = () => (
  <Note testId="category-note">Category aaj ke menu ke mutabiq hai. Item ki category badli ho to us ki purani sale bhi nayi category mein dikhti hai.</Note>
);
/** I-4 (PKQ-226, the Master's default for the quantities). */
export const AddonNote = () => <Note testId="addon-note">Add-on ka Rs total mein shamil hai, us ki tadaad kisi total mein nahi.</Note>;

export const aboutText = ({ from, to, open, days, total }: ItemsReport | CategoriesReport) =>
  `${spanText(from, to)}${open ? ' (ab tak)' : ''} · ${count(days)} din · ${count(total.orders)} ${total.orders === 1 ? 'order' : 'orders'}`;

/** "Dine-in"; "Mon 14", with the month when the range has more than one. */
export function columnLabel(column: ReportColumn, columns: readonly ReportColumn[]): string {
  if (!/^\d{4}-/.test(column.key)) return ORDER_TYPE_LABELS[column.key as OrderType];
  const oneMonth = columns[0]!.key.slice(0, 7) === columns.at(-1)!.key.slice(0, 7);
  const day = dayShort(column.key);
  return `${oneMonth ? day.replace(/ \w+$/, '') : day}${column.open ? ' (ab tak)' : ''}`;
}

const PAPER_COLUMNS = 10;
/** The columns of each table: one table on the screen; on paper at most ten days a table, the total in the last. */
export function columnBlocks(columns: readonly ReportColumn[], paper: boolean): { columns: { label: string; index: number }[]; last: boolean; title: string }[] {
  const all = columns.map((column, index) => ({ label: columnLabel(column, columns), index }));
  const size = paper ? PAPER_COLUMNS : Math.max(all.length, 1);
  const blocks = [];
  for (let start = 0; start < all.length; start += size) blocks.push(all.slice(start, start + size));
  return blocks.map((block, index) => ({
    columns: block,
    last: index === blocks.length - 1,
    title: blocks.length > 1 ? ` · ${dayShort(columns[block[0]!.index]!.key)} se ${dayShort(columns[block.at(-1)!.index]!.key)}` : '',
  }));
}
export const cellAmount = (values: readonly Money[], index: number) => amount(values[index]);

export type Options = { departments: { value: string; label: string }[]; categories: { value: string; label: string }[] };
/** The departments and categories of the filters: of the last report that came, so that they stay while the next one loads. */
export function useOptions() {
  const [options, setOptions] = useState<Options>({ departments: [], categories: [] });
  const keep = (report: ItemsReport | CategoriesReport) => {
    const toOption = (entry: { id: string; name: string }) => ({ value: entry.id, label: entry.name });
    setOptions({ departments: [...report.department_options.map(toOption), { value: DEALS, label: DEALS_NAME }], categories: report.category_options.map(toOption) });
  };
  return { options, keep };
}
export const labelOf = (options: Options['departments'], value: string) => options.find(option => option.value === value)?.label;
/** "Sab" and the options; an id the menu does not have (an old link) is shown as such, never as "Sab". */
export function FilterChoice({ label, value, options, onChange }: { label: string; value: string; options: Options['departments']; onChange: (value: string) => void }) {
  const unknown = value !== '' && options.length > 0 && !options.some(option => option.value === value);
  return <Choice label={label} value={value} options={[{ value: '', label: 'Sab' }, ...options, ...(unknown ? [{ value, label: 'Maloom nahi' }] : [])]} onChange={onChange} />;
}
