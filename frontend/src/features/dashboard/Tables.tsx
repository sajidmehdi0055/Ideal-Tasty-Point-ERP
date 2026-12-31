import { useState } from 'react';
import { paisaOf, sumMoney } from '../pos/money';
import { ORDER_TYPE_LABELS, type OrderType } from '../pos/order-types';
import type { PaymentKind, Sales } from './api';
import { amount, rupees } from './format';
import { CARD, CardHead, MUTED, RIGHT, ShareBar, TABLE } from './parts';

/** DASH-1: order types, how the money came, what is in progress and the items sold the most. */
const USUAL_TYPES: readonly OrderType[] = ['DINE_IN', 'TAKEAWAY', 'DELIVERY'];
const PAYMENTS: Record<PaymentKind, string> = {
  CASH: 'Cash', CARD: 'Card', BANK: 'Bank / JazzCash', CREDIT: 'Udhaar', WITH_RIDER: 'Rider ke paas',
  DUE: 'Due orders', WRITTEN_OFF: 'Rider write-off', CANCELLED_LATER: 'Baad mein cancel', EARLIER_ORDERS: 'Pichle dinon ke orders', TAX_DIFFERENCE: 'Tax ka farq (rider ya Due, digital payment)',
};

export function OrderTypes({ sales }: { sales: Sales }) {
  // A type the business does not use today (no order, no money) is left out, except the three usual ones.
  const rows = sales.by_order_type.filter(x => USUAL_TYPES.includes(x.order_type) || x.orders > 0 || paisaOf(x.amount) !== 0n);
  return (
    <section className={CARD}>
      <CardHead title="Order type se" />
      <table className={TABLE}>
        <thead>
          <tr><th className="w-[32%]">Type</th><th className={`w-[20%] ${RIGHT}`}>Orders</th><th className={`w-[24%] ${RIGHT}`}>Rs</th><th className="w-[24%]">Hissa</th></tr>
        </thead>
        <tbody>
          {rows.map(x => (
            <tr key={x.order_type}>
              <td>{ORDER_TYPE_LABELS[x.order_type]}</td>
              <td className={RIGHT}>{x.orders.toLocaleString('en-US')}</td>
              <td className={RIGHT}>{amount(x.amount)}</td>
              <td><ShareBar share={x.share} /></td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th>Kul</th><td className={RIGHT}>{sales.orders.toLocaleString('en-US')}</td><td className={RIGHT}>{amount(sales.total)}</td><td /></tr>
        </tfoot>
      </table>
    </section>
  );
}

export function OpenOrders({ counts }: { counts: { kitchen: number; ready: number; with_rider: number } }) {
  const parts = [
    { label: 'Kitchen mein', value: counts.kitchen, colour: 'bg-(--dash-kitchen)' },
    { label: 'Tayyar', value: counts.ready, colour: 'bg-(--dash-ready)' },
    { label: 'Rider ke saath', value: counts.with_rider, colour: 'bg-(--dash-rider)' },
  ];
  const total = parts.reduce((sum, x) => sum + x.value, 0);
  return (
    <section className={CARD}>
      <CardHead title="Abhi chal rahe orders" aside={<span className="text-[18px] font-extrabold tabular-nums">{total}</span>} />
      <div className="px-4 pb-4 pt-6 md:px-5">
        <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-canvas-hover">
          {parts.map(x => (x.value > 0 ? <span key={x.label} className={x.colour} style={{ flexGrow: x.value, flexBasis: 0 }} /> : null))}
        </div>
        <ul className="m-0 mt-3 flex list-none flex-wrap justify-between gap-3 p-0">
          {parts.map(x => (
            <li key={x.label}>
              <span className={`flex items-center gap-1.5 ${MUTED}`}><span aria-hidden="true" className={`h-2 w-2 rounded-full ${x.colour}`} />{x.label}</span>
              <span className="text-[20px] font-extrabold tabular-nums">{x.value}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function Payments({ sales }: { sales: Sales }) {
  const withRider = sales.payments.some(x => x.kind === 'WITH_RIDER' && paisaOf(x.amount) !== 0n);
  const { count, amount: notPaid } = sales.not_paid;
  return (
    <section className={`${CARD} flex flex-col`}>
      <CardHead title="Paisa kis tarah aaya" />
      <table className={TABLE}>
        <thead>
          <tr><th className="w-[44%]">Tareeqa</th><th className={`w-[26%] ${RIGHT}`}>Rs</th><th className="w-[30%]">Hissa</th></tr>
        </thead>
        <tbody>
          {sales.payments.map(x => (
            <tr key={x.kind}><td>{PAYMENTS[x.kind]}</td><td className={RIGHT}>{amount(x.amount)}</td><td><ShareBar share={x.share} /></td></tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th>Kul</th><td className={RIGHT}>{amount(sumMoney(sales.payments.map(x => x.amount)))}</td><td /></tr>
        </tfoot>
      </table>
      {withRider || count > 0 ? (
        <p className={`m-0 mt-auto border-t border-line px-4 py-3 md:px-5 ${MUTED}`}>
          {withRider ? 'Rider ke paas wala paisa abhi galle mein nahi aaya. ' : ''}
          {count > 0 ? `${count} ${count === 1 ? 'order' : 'orders'} ka bill baqi hai (${rupees(notPaid)}); woh bikri mein shamil nahi.` : ''}
        </p>
      ) : null}
    </section>
  );
}

export function TopItems({ items }: { items: Sales['top_items'] }) {
  const [all, setAll] = useState(false);
  return (
    <section className={CARD}>
      <CardHead title="Sab se zyada bikne wale" aside={<span className={MUTED}>Aaj</span>} />
      {items.length === 0 ? (
        <p className="m-0 px-4 py-6 text-ink-secondary md:px-5">Aaj abhi koi item nahi bika.</p>
      ) : (
        <table className={`${TABLE} [&_tbody_td]:!h-9`}>
          <thead>
            <tr><th className="w-[12%]">#</th><th className="w-[44%]">Item</th><th className={`w-[18%] ${RIGHT}`}>Bika</th><th className={`w-[26%] ${RIGHT}`}>Rs</th></tr>
          </thead>
          <tbody>
            {items.map((x, index) => (
              <tr key={`${x.name}|${x.size_name}|${index}`} className={index >= 5 && !all ? 'max-md:hidden' : ''}>
                <td className="text-ink-muted">{index + 1}</td>
                <td>{x.name}{x.size_name && x.size_name !== 'Regular' ? ` ${x.size_name}` : ''}</td>
                <td className={RIGHT}>{x.quantity.toLocaleString('en-US')}</td>
                <td className={RIGHT}>{amount(x.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {items.length > 5 && !all ? (
        <div className="p-4 md:hidden">
          <button type="button" className="min-h-11 w-full rounded-control border border-line-strong bg-canvas font-semibold" onClick={() => setAll(true)}>
            Poore {items.length} dekhein
          </button>
        </div>
      ) : null}
    </section>
  );
}
