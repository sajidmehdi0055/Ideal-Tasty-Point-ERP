import { useState, type ReactNode } from 'react';
import { Badge, type BadgeTone } from '../../../design-system/components';
import { formatTime, karachiDayKey } from '../../../lib/format';
import type { GroupRow, Person, Totals } from './cancel-discount-types';
import { averageText, FilterChoice, percent, wholePercent } from './item-sales-parts';
import { amount, count, dayShort } from './sales-format';
import { Card, CARD, Note, Sheet, type SheetColumn } from './sales-parts';

/** The parts "Cancellations" and "Discounts" share (Mahir 8.6; designs docs/design/mahir-8.6). */

/** On a phone the Rs stand right after the name; on paper there are no links. */
export type Layout = 'desktop' | 'phone' | 'paper';
/** A mark inside a cell or a line; on paper as small as the text beside it. */
export const Mark = ({ tone, children }: { tone?: BadgeTone; children: ReactNode }) => (
  <Badge {...(tone ? { tone } : {})} className="print:px-0 print:py-0 print:text-[length:inherit]">
    {children}
  </Badge>
);
export const KHUD = 'Khud';
/**
 * A name or a reason as somebody typed it. One with a word too long for a column (a reason has up to 200 letters) breaks
 * anywhere, so it never pushes the figures off the screen or the paper; any other keeps its words whole.
 */
export const FreeText = ({ children }: { children: string }) =>
  /\S{17,}/.test(children) ? <span className="inline-block min-w-[8em] [overflow-wrap:anywhere]">{children}</span> : children;
export const Strong = ({ children }: { children: ReactNode }) => <strong className="font-extrabold">{children}</strong>;
export const Under = ({ children }: { children: ReactNode }) => <div className="mt-0.5 text-ink-secondary">{children}</div>;
export const ordersText = (orders: number) => `${count(orders)} ${orders === 1 ? 'order' : 'orders'}`;
export const sized = (name: string, size: string | null) => (size ? `${name} · ${size}` : name);

/** "Sun 20, 21:35": the calendar day and the time in Asia/Karachi; a range of 31 days has no such day twice. */
export const Moment = ({ at }: { at: string }) => (
  <span className="whitespace-nowrap">
    {dayShort(karachiDayKey(at)).replace(/ \w+$/, '')}, {formatTime(at)}
  </span>
);

const tokenText = (row: { token_no: number | null; order_number: number }) => (row.token_no === null ? `Order ${row.order_number}` : String(row.token_no));
/** The token, or the number of an order without one; it opens the order for a reader who may see it. */
export function tokenColumn<T extends { order_id: string; token_no: number | null; order_number: number }>(onOpen: ((orderId: string) => void) | undefined): SheetColumn<T> {
  return {
    label: 'Token',
    render: row =>
      onOpen ? (
        <span className="whitespace-nowrap">
          <button
            type="button"
            className="font-bold text-info-700 hover:underline"
            onClick={() => onOpen(row.order_id)}
            aria-label={row.token_no === null ? `Order ${row.order_number} kholein` : `Token ${row.token_no} kholein`}
          >
            {tokenText(row)}
          </button>
        </span>
      ) : (
        tokenText(row)
      ),
  };
}

/** A line of its own between the cards, with its mark in front. */
export const MarkedLine = ({ mark, testId, children }: { mark: ReactNode; testId: string; children: ReactNode }) => (
  <div className={`${CARD} py-3 leading-[1.55] print:p-2 print:text-[9.5px]`} data-testid={testId}>
    {mark ? <span className="mr-1.5">{mark}</span> : null}
    {children}
  </div>
);

/** `Rs`, `%` and `Orders` of a table by one thing. `counted` names the column of items; `perOrder` adds "Fi order". */
export function GroupCard({ title, first, rows, total, nameOf, counted, perOrder = false, layout, children }: {
  title: string;
  /** The heading of the first column. */
  first: string;
  rows: readonly GroupRow[];
  total: Totals;
  nameOf: (row: GroupRow) => string;
  counted?: string;
  perOrder?: boolean;
  layout: Layout;
  children?: ReactNode;
}) {
  const phone = layout === 'phone';
  const rs: SheetColumn<GroupRow> = { label: 'Rs', numeric: true, render: row => <Strong>{amount(row.amount)}</Strong> };
  const summed = rows.reduce((sum, row) => sum + row.orders, 0);
  return (
    <Card title={title}>
      <Sheet<GroupRow>
        label={title}
        minWidth="min-w-[440px]"
        rows={rows}
        rowKey={row => row.key}
        columns={[
          { label: first, render: row => <FreeText>{nameOf(row)}</FreeText> },
          ...(phone ? [rs] : []),
          { label: 'Orders', numeric: true, render: row => count(row.orders) },
          ...(counted ? [{ label: counted, numeric: true, render: (row: GroupRow) => count(row.count) }] : []),
          ...(phone ? [] : [rs]),
          { label: '%', numeric: true, render: row => percent(row.share) },
          ...(perOrder ? [{ label: 'Fi order', numeric: true, render: (row: GroupRow) => averageText(row.per_order) }] : []),
        ]}
        total={[
          'Total', ...(phone ? [amount(total.amount)] : []), count(total.orders), ...(counted ? [count(total.count)] : []), ...(phone ? [] : [amount(total.amount)]), wholePercent(total.share),
          ...(perOrder ? [averageText(total.per_order)] : []),
        ]}
      />
      {children}
      {summed > total.orders ? (
        <Note>
          Rows ke orders jama karein to {count(summed)} bante hain: kuch orders ek se zyada rows mein hain. Total mein har order ek dafa gina gaya hai.
        </Note>
      ) : null}
    </Card>
  );
}
export const GroupGrid = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,440px),1fr))] items-start gap-4 print:grid-cols-2 print:gap-2">{children}</div>
);

type Option = { value: string; label: string };
/**
 * The people of the last answer, so that they stay while the next one loads. A chosen person who is not in the new days
 * keeps the name an earlier answer had; one never seen (an old link) is "Maloom nahi".
 */
export function usePeople() {
  const [known, setKnown] = useState<{ now: Person[]; names: Record<string, string> }>({ now: [], names: {} });
  return {
    keep: (people: Person[]) => setKnown(old => ({ now: people, names: { ...old.names, ...Object.fromEntries(people.map(x => [x.id, x.name])) } })),
    nameOf: (id: string) => known.names[id],
    options: (chosen: string): Option[] => {
      const options = known.now.map(x => ({ value: x.id, label: x.name }));
      const name = known.names[chosen];
      return name === undefined || options.some(x => x.value === chosen) ? options : [...options, { value: chosen, label: name }];
    },
  };
}
export const PeopleChoice = ({ label, value, options, onChange }: { label: string; value: string; options: Option[]; onChange: (value: string) => void }) => (
  <FilterChoice label={label} value={value} options={options} onChange={onChange} />
);
