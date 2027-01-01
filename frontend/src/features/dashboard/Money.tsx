import { ClockIcon } from '../../design-system/icons';
import { formatTime } from '../../lib/format';
import { paisaOf } from '../pos/money';
import type { Money as Amount } from '../pos/types';
import type { Dashboard, Drawers, Riders, Sales } from './api';
import { amount, averageRs, differenceWords, rupees, shortDay, unsignedRs } from './format';
import { CARD, CardHead, LINK, MUTED, RIGHT, ScreenLink, TABLE } from './parts';

/** DASH-1: the cash in the drawers, the riders who are out, the previous day and who owes whom. */
const EMPTY = 'm-0 px-4 py-6 text-ink-secondary md:px-5';
const PILL = 'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-semibold';
const WIDE = 'max-md:hidden';

export function DrawerCard({ drawers, quiet }: { drawers: Drawers; quiet: boolean }) {
  const { shifts, totals, collections, closed_today: closed } = drawers;
  const notes = [
    paisaOf(collections) !== 0n ? `Cash aaya mein wapas mila udhaar ${rupees(collections)} shamil hai.` : '',
    closed.count > 0
      ? `Aaj ${closed.count} ${closed.count === 1 ? 'shift' : 'shifts'} band hui; farq ${differenceWords(closed.difference)}.`
      : quiet ? '' : 'Aaj abhi koi shift band nahi hui; band hone par us ka farq yahan aayega.',
  ].filter(Boolean);
  return (
    <section className={`${CARD} flex flex-[5_1_560px] flex-col`}>
      <CardHead
        title="Galle mein cash"
        aside={shifts.length > 0 ? <span className={`${PILL} bg-canvas-hover text-ink-secondary`}>{shifts.length} {shifts.length === 1 ? 'shift' : 'shifts'} khuli</span> : null}
      />
      {shifts.length === 0 ? (
        <p className={EMPTY}>Koi shift khuli nahi hai.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className={`${TABLE} md:min-w-[600px]`}>
            <thead>
              <tr>
                <th className="w-[30%]"><span className="max-md:hidden">Counter aur cashier</span><span className="md:hidden">Counter</span></th>
                <th className={RIGHT}>Bikri</th><th className={`${RIGHT} ${WIDE}`}>Shuru</th><th className={`${RIGHT} ${WIDE}`}>Cash aaya</th>
                <th className={`${RIGHT} ${WIDE}`}>Cash gaya</th><th className={RIGHT}>Hona chahiye</th>
              </tr>
            </thead>
            <tbody>
              {shifts.map(x => (
                <tr key={x.shift_id}>
                  <td>
                    <ScreenLink to="/pos/shifts" className={LINK} plain="font-semibold">
                      <span>{x.counter_name}<span className="max-md:hidden">, {x.cashier_name}</span></span>
                    </ScreenLink>
                    <span className={`block md:hidden ${MUTED}`}>{x.cashier_name}</span>
                  </td>
                  <td className={RIGHT}>{amount(x.sales)}</td>
                  <td className={`${RIGHT} ${WIDE}`}>{amount(x.opening)}</td>
                  <td className={`${RIGHT} ${WIDE}`}>{amount(x.cash_in)}</td>
                  <td className={`${RIGHT} ${WIDE}`}>{amount(x.cash_out)}</td>
                  <td className={`${RIGHT} !font-extrabold`}>{amount(x.expected)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>Kul</th><td className={RIGHT}>{amount(totals.sales)}</td><td className={`${RIGHT} ${WIDE}`}>{amount(totals.opening)}</td>
                <td className={`${RIGHT} ${WIDE}`}>{amount(totals.cash_in)}</td><td className={`${RIGHT} ${WIDE}`}>{amount(totals.cash_out)}</td>
                <td className={RIGHT}>{amount(totals.expected)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {notes.length > 0 ? <p className={`m-0 mt-auto border-t border-line px-4 py-3 md:px-5 ${MUTED}`}>{notes.join(' ')}</p> : null}
    </section>
  );
}

/** "12 min late" / "22 min se bahar", from the server's clock (`now` = server time, counted on screen). */
export function riderState(rider: Riders['out'][number], now: number): { text: string; late: boolean } {
  const minutes = (since: string) => Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (rider.next_due_at && now > Date.parse(rider.next_due_at)) return { text: `${minutes(rider.next_due_at)} min late`, late: true };
  if (rider.returned_at) return { text: `Wapas ${formatTime(rider.returned_at)}`, late: false };
  return { text: rider.oldest_handed_at ? `${minutes(rider.oldest_handed_at)} min se bahar` : '—', late: false };
}
export const lateRiders = (riders: Riders, now: number) => riders.out.filter(x => riderState(x, now).late).length;

export function RidersCard({ riders, now }: { riders: Riders; now: number }) {
  const late = lateRiders(riders, now);
  const orders = riders.out.reduce((sum, x) => sum + x.out_orders, 0);
  return (
    <section className={`${CARD} flex flex-[3_1_340px] flex-col`}>
      <CardHead
        title="Riders bahar"
        aside={late > 0 ? <span className={`${PILL} bg-danger-50 text-danger-700`}><ClockIcon className="h-3 w-3" />{late} late</span> : null}
      />
      {riders.out.length === 0 ? (
        <p className={EMPTY}>Koi rider bahar nahi hai.</p>
      ) : (
        <table className={TABLE}>
          <thead>
            <tr><th className="w-[24%]">Rider</th><th className={`${RIGHT} ${WIDE}`}>Orders</th><th className={RIGHT}>Lana hai</th><th>Haal</th></tr>
          </thead>
          <tbody>
            {riders.out.map(x => {
              const state = riderState(x, now);
              return (
                <tr key={x.rider_id}>
                  <td>
                    <ScreenLink to="/pos/riders" className={LINK} plain="font-semibold">{x.name}</ScreenLink>
                    <span className={`block md:hidden ${MUTED}`}>{x.out_orders} {x.out_orders === 1 ? 'order' : 'orders'}</span>
                  </td>
                  <td className={`${RIGHT} ${WIDE}`}>{x.out_orders}</td>
                  <td className={RIGHT}>{amount(x.outstanding)}</td>
                  <td>
                    <span className={`${PILL} ${state.late ? 'bg-danger-50 text-danger-700' : 'bg-canvas-hover text-ink-secondary'}`}>
                      {state.late ? <ClockIcon className="h-3 w-3" /> : null}
                      {state.text}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr><th>Kul</th><td className={`${RIGHT} ${WIDE}`}>{orders}</td><td className={RIGHT}>{amount(riders.total_out)}</td><td /></tr>
          </tfoot>
        </table>
      )}
      {paisaOf(riders.total_debt) !== 0n ? (
        <p className={`m-0 mt-auto border-t border-line px-4 py-3 md:px-5 ${MUTED}`}>Pehle ka baqaya mila kar riders par kul {rupees(riders.total)}.</p>
      ) : null}
    </section>
  );
}

export function PreviousDay({ day }: { day: NonNullable<Sales['previous_day']> }) {
  const difference = day.cash_difference;
  const figures = [
    { label: 'Bikri', value: rupees(day.total), tone: '' },
    { label: 'Orders', value: day.orders.toLocaleString('en-US'), tone: '' },
    { label: 'Average bill', value: averageRs(day.average), tone: '' },
    {
      label: 'Shifts band hone par farq', value: difference === null ? '—' : differenceWords(difference),
      tone: difference !== null && paisaOf(difference) < 0n ? 'text-danger-700' : '',
    },
  ];
  return (
    <section className={CARD}>
      <CardHead
        title={`Pichla din, ${shortDay(day.business_date)}`}
        aside={<ScreenLink to={`/pos/reports/pack?date=${day.business_date}`} className="inline-flex min-h-8 items-center text-[13px] font-semibold text-action underline">Us din ka pack dekhein</ScreenLink>}
      />
      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-3 px-4 py-4 md:px-5">
        {figures.map(x => (
          <div key={x.label}>
            <dt className={MUTED}>{x.label}</dt>
            <dd className={`m-0 text-[22px] font-extrabold tabular-nums ${x.tone}`}>{x.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

interface Owed { title: string; amount: Amount; note: string | null; link: string; to: string }

/** "Lena / dena": three cards on a computer, one card with rows on a phone. */
export function OwedCards({ data }: { data: Dashboard }) {
  const credit = data.sales?.credit;
  const { riders, supplier } = data;
  const cards: Owed[] = [];
  if (credit) {
    const none = paisaOf(credit.given_today) === 0n && paisaOf(credit.received_today) === 0n;
    cards.push({
      title: 'Customers se lena hai', amount: credit.outstanding,
      note: none ? 'Aaj abhi koi udhaar nahi diya' : `Aaj diya ${amount(credit.given_today)}, wapas mila ${amount(credit.received_today)}`,
      link: 'Udhaar ki list', to: '/pos/customers',
    });
  }
  if (riders) {
    cards.push({
      title: 'Riders se lena hai', amount: riders.total,
      note: paisaOf(riders.total_out) === 0n ? 'Pehle ka baqaya' : `Bahar ${amount(riders.total_out)}, pehle ka ${amount(riders.total_debt)}`,
      link: 'Riders ka hisaab', to: '/pos/riders',
    });
  }
  if (supplier) {
    const waiting = supplier.waiting;
    cards.push({
      title: 'Suppliers ko dena hai', amount: supplier.we_owe,
      note: !waiting ? null : waiting.count > 0 ? `${waiting.count} payment manzoori par, ${unsignedRs(waiting.amount)}` : 'Koi payment manzoori par nahi',
      link: 'Supplier balances', to: '/supplier-balances',
    });
  }
  if (cards.length === 0) return null;
  return (
    <div className="grid grid-cols-1 divide-y divide-line rounded-card border border-line bg-canvas shadow-card md:grid-cols-[repeat(auto-fit,minmax(260px,1fr))] md:gap-4 md:divide-y-0 md:border-0 md:bg-transparent md:shadow-none">
      {cards.map(x => (
        <section key={x.title} className="flex items-center justify-between gap-3 px-4 py-3 md:block md:rounded-card md:border md:border-line md:bg-canvas md:px-[18px] md:py-4 md:shadow-card">
          <div className="min-w-0">
            <h2 className="m-0 text-[14px] font-semibold md:text-[13px] md:text-ink-muted">{x.title}</h2>
            <p className="m-0 hidden text-[26px] font-extrabold tabular-nums md:block">{rupees(x.amount)}</p>
            {x.note ? <p className={`m-0 ${MUTED}`}>{x.note}</p> : null}
            <div className="hidden md:block">
              <ScreenLink to={x.to} className="inline-flex min-h-8 items-center text-[13px] font-semibold text-action underline">{x.link}</ScreenLink>
            </div>
          </div>
          <ScreenLink to={x.to} className="flex min-h-11 shrink-0 items-center text-[16px] font-extrabold tabular-nums text-ink md:hidden" plain="shrink-0 text-[16px] font-extrabold tabular-nums md:hidden">
            {rupees(x.amount)}
          </ScreenLink>
        </section>
      ))}
    </div>
  );
}
