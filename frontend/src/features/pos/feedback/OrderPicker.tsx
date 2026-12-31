import { useRef, useState } from 'react';
import { Button, Input, Spinner } from '../../../design-system/components';
import { addDays, karachiToday } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { getOrder, listOrderRows } from '../api';
import { describePosError } from '../messages';
import { billNumberText, isBillNumber } from '../money';
import { PHONE_PATTERN } from '../order/cart';
import { ORDER_TYPE_LABELS } from '../order-types';
import { rangeQuery } from '../time-range';
import type { PosOrder, PosOrderListRow } from '../types';
import { cleanText, textError, whenInText } from './labels';

const FOUND_LIMIT = 10;

/**
 * The orders of the last 31 days (the list API's limit) for what was typed (contract 6): letters or 7 or more digits
 * are a customer; a shorter number is a bill number or an order number, both asked and merged, newest first.
 */
export async function searchOrders(query: string): Promise<PosOrderListRow[]> {
  const today = karachiToday();
  const range = rangeQuery({ from: `${addDays(today, -30)}T00:00`, to: `${today}T23:59` });
  const digits = query.replace(/[^0-9]/g, '');
  const named = /\p{L}/u.test(query);
  if ((named && !isBillNumber(query)) || (!named && digits.length >= 7)) return (await listOrderRows({ ...range, customer: query }, { limit: FOUND_LIMIT })).rows;
  if (digits === '') return [];
  const [bills, orders] = await Promise.all([
    // Mahir 11.3: "ITP-15240" is a bill with its mark, or part of a customer's name.
    listOrderRows({ ...range, bill_no: named ? query : digits }, { limit: FOUND_LIMIT }),
    listOrderRows({ ...range, ...(named ? { customer: query } : { order_no: digits }) }, { limit: FOUND_LIMIT }),
  ]);
  const found = new Map([...bills.rows, ...orders.rows].map(row => [row.id, row]));
  return [...found.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export const orderLine = (order: Pick<PosOrder, 'order_number' | 'order_type' | 'created_at'>) =>
  `Order ${order.order_number} · ${ORDER_TYPE_LABELS[order.order_type]} · ${whenInText(order.created_at)}`;

function OrderPicker({ order, onPick, locked }: { order: PosOrder | null; onPick: (order: PosOrder | null) => void; locked: boolean }) {
  const [search, setSearch] = useState('');
  const [picking, setPicking] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string>();
  const query = useDebouncedValue(search.trim(), 300);
  const { state, retry } = usePagedList<PosOrderListRow>(`orders-${query}`, async () => ({ rows: query === '' ? [] : await searchOrders(query), nextCursor: null }), describePosError);

  async function pick(id: string) {
    setPicking(id);
    setPickError(undefined);
    try {
      onPick(await getOrder(id));
      setSearch('');
    } catch (error) {
      setPickError(describePosError(error));
    } finally {
      setPicking(null);
    }
  }

  if (order) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold text-ink">Order</span>
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-canvas-sunken px-3 py-1.5 text-[13px] text-ink">
          <strong data-testid="chosen-order">{orderLine(order)}</strong>
          {locked ? null : (
            <Button size="xs" variant="secondary" onClick={() => onPick(null)}>
              Hatayein
            </Button>
          )}
        </div>
      </div>
    );
  }
  // A complaint from a review: its order is the review's, so none can be looked for here.
  if (locked) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        label="Order (zaroori nahi)"
        type="search"
        placeholder="Bill number, naam ya phone se talash"
        hint="Sirf pichle 31 din ke orders."
        maxLength={60}
        value={search}
        onChange={event => setSearch(event.target.value)}
        onKeyDown={event => {
          // Enter looks for an order; it must not save the form.
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
      {pickError ? <p role="alert" className="text-xs font-medium text-danger-600">{pickError}</p> : null}
      {query === '' ? null : state.status === 'loading' ? (
        <span className="flex items-center gap-2 text-[12.5px] text-ink-muted">
          <Spinner size="sm" /> Talash ho rahi hai…
        </span>
      ) : state.status === 'error' ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] text-danger-700">
          {state.message}
          <Button size="xs" variant="secondary" onClick={retry}>
            Dobara dekhein
          </Button>
        </div>
      ) : state.rows.length === 0 ? (
        <p role="status" className="text-[12.5px] text-ink-muted">Koi order nahi mila.</p>
      ) : (
        <ul aria-label="Mile hue orders" className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {state.rows.map(row => (
            <li key={row.id}>
              <button
                type="button"
                disabled={picking !== null}
                onClick={() => void pick(row.id)}
                className="min-h-11 w-full rounded-control border border-line-strong px-3 py-2 text-left text-[13px] text-ink hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
              >
                <strong>{orderLine(row)}</strong>
                <span className="block text-[12px] text-ink-secondary">
                  {[row.customer_name, row.bill_number !== null ? `Bill ${billNumberText(row, 'B-')}` : null].filter(Boolean).join(' · ') || 'Naam nahi likha'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The order, name and phone of a complaint or review (R-7): choosing an order fills the name and phone, which staff
 * may change; what they typed themselves is never replaced.
 */
export function useOrderContact(start: { name: string; phone: string } = { name: '', phone: '' }) {
  const [order, setOrder] = useState<PosOrder | null>(null);
  const [name, setName] = useState(start.name);
  const [phone, setPhone] = useState(start.phone);
  const filled = useRef({ name: '', phone: '' });

  function pick(next: PosOrder | null) {
    const old = filled.current;
    const now = { name: next?.customer_name ?? '', phone: next?.customer_phone ?? '' };
    filled.current = now;
    setOrder(next);
    setName(typed => (typed.trim() === '' || typed === old.name ? now.name : typed));
    setPhone(typed => (typed.trim() === '' || typed === old.phone ? now.phone : typed));
  }
  const errors = {
    name: textError(name, 1, 60),
    phone: phone.trim() !== '' && !PHONE_PATTERN.test(phone.trim()) ? 'Phone aise likhein: 0300-1234567.' : undefined,
  };
  return { order, pick, name, setName, phone, setPhone, errors, body: { order_id: order?.id, contact_name: cleanText(name), contact_phone: cleanText(phone) } };
}

export function OrderContactFields({ contact, showErrors, locked = false }: { contact: ReturnType<typeof useOrderContact>; showErrors: boolean; locked?: boolean }) {
  return (
    <>
      <OrderPicker order={contact.order} onPick={contact.pick} locked={locked} />
      <div className="grid gap-3.5 sm:grid-cols-2">
        <Input label="Customer ka naam" placeholder="Order se khud aa jata hai" value={contact.name} onChange={event => contact.setName(event.target.value)} error={showErrors ? contact.errors.name : undefined} />
        <Input label="Phone" type="tel" placeholder="Order se khud aa jata hai" value={contact.phone} onChange={event => contact.setPhone(event.target.value)} error={showErrors ? contact.errors.phone : undefined} />
      </div>
    </>
  );
}
