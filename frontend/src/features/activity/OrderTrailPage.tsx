import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, EmptyState, ErrorState, Input, LoadingState, NoAccessState, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../../design-system/components';
import { HistoryIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCurrentUser } from '../../lib/auth';
import { can } from '../../lib/auth-types';
import { formatDate, karachiDayKey } from '../../lib/format';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { useMediaQuery } from '../../lib/use-media-query';
import { formatRs, isBillNumber } from '../pos/money';
import { clock } from '../pos/reports/sales-format';
import { ORDER_TYPE_LABELS } from '../pos/order-types';
import { describeActivityError, readOrderTrail } from './api';
import { PAYMENT_WORDS, spanText, trailLine, type TrailLine } from './trail-text';
import type { OrderTrail } from './types';

/**
 * Users → Activity → Order trail (`/admin/activity/order-trail?number=`, docs/design/mahir-11.1/OrderTrail.dc.html,
 * contract 8): one order by its order or bill number, from its first to its last event. Read only. Needs
 * `activity.view` and `pos.order.view`.
 */
const TONE: Record<TrailLine['tone'], string> = { normal: 'text-ink', danger: 'text-danger-700', warning: 'text-warning-700' };
/** "#15240"; with its mark as it was typed, "ITP-15240" (Mahir 11.3). */
const named = (number: string) => (/^[0-9]/.test(number) ? `#${number}` : number.toUpperCase());
const trailPath = (number: number) => `/admin/activity/order-trail?number=${number}`;

export function OrderTrailPage() {
  const user = useCurrentUser();
  if (!can(user, 'activity.view') || !can(user, 'pos.order.view') || user.role === 'KITCHEN' || user.role === 'STATION') {
    return <NoAccessState title="You don't have access to the Order trail" who="an Owner" />;
  }
  return <TrailContent />;
}

function TrailContent() {
  const [params, setParams] = useSearchParams();
  const number = isBillNumber(params.get('number') ?? '') ? params.get('number')! : '';
  // `asked` follows the address: a link from the log, or Back, brings its number into the field.
  const [typed, setTyped] = useState({ asked: number, value: number });
  if (typed.asked !== number) setTyped({ asked: number, value: number });
  const [error, setError] = useState<string>();
  const trail = useKeyedLoad<OrderTrail | null>(
    number || null,
    () => readOrderTrail(number).catch((reason: unknown) => {
      if (reason instanceof ApiError && reason.code === 'POS_ORDER_NOT_FOUND') return null;
      throw reason;
    }),
    describeActivityError,
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = typed.value.trim().replace(/^#/, '');
    if (!isBillNumber(value)) {
      setError('Number likhein, jaise 1042 ya ITP-15240.');
      return;
    }
    setError(undefined);
    if (value === number) trail.retry();
    else setParams({ number: value });
  }

  return (
    <div className="flex flex-col gap-[18px]">
      <form onSubmit={submit} noValidate className="flex items-start gap-3">
        <div className="min-w-0 max-w-[320px] flex-1">
          <Input
            label="Order ya bill number"
            type="search"
            autoFocus={number === ''}
            className="w-full bg-canvas text-[15px] font-semibold"
            value={typed.value}
            error={error}
            onChange={event => setTyped({ asked: number, value: event.target.value })}
          />
        </div>
        <Button type="submit" className="mt-[22px] shrink-0">
          Dikhao
        </Button>
      </form>
      {number === '' ? (
        <EmptyState icon={<HistoryIcon />} title="Order ya bill ka number likhein" message="Order banne se aakhir tak jo hua, sab aik jagah aa jayega." />
      ) : trail.load.status === 'loading' ? (
        <LoadingState label="Order aa raha hai…" />
      ) : trail.load.status === 'error' ? (
        <ErrorState title="Order nahi aa saka" message={trail.load.message} onRetry={trail.retry} />
      ) : trail.load.data === null ? (
        <EmptyState icon={<HistoryIcon />} title={`${named(number)} nahi mila`} message="Is number ka koi order ya bill nahi. Token number yahan nahi chalta: woh roz naya shuru hota hai." />
      ) : (
        <Trail trail={trail.load.data} number={number} />
      )}
    </div>
  );
}

function Trail({ trail, number }: { trail: OrderTrail; number: string }) {
  const wide = useMediaQuery('(min-width: 768px)');
  const { order, events } = trail;
  const summary: [string, string][] = [
    ['Order', [`#${order.order_number}`, order.token_no === null ? null : `Token ${order.token_no}`].filter(Boolean).join(' · ')],
    ['Qism', [ORDER_TYPE_LABELS[order.order_type], order.table_name].filter(Boolean).join(' · ')],
    ['Total', formatRs(order.total)],
    ['Haal', PAYMENT_WORDS[order.payment_state] ?? order.payment_state],
    ['Shuru se aakhir tak', spanText(events)],
  ];
  const lines = events.map((event, index) => {
    // The day stands with the first event and wherever a new day begins.
    const newDay = index === 0 || karachiDayKey(events[index - 1]!.at) !== karachiDayKey(event.at);
    return { ...trailLine(event, events), time: clock(event.at), day: newDay ? formatDate(event.at) : null };
  });
  return (
    <>
      {trail.matched_by === 'BILL' ? (
        <p className="text-[13px] text-ink-secondary">
          Bill {named(number)} order #{order.order_number} ka hai.
        </p>
      ) : null}
      {trail.bill_match ? (
        <p className="text-[13px] text-ink-secondary">
          Bill {named(number)} order{' '}
          <Link to={trailPath(trail.bill_match.order_number)} className="font-semibold text-info-700 underline-offset-2 hover:underline">
            #{trail.bill_match.order_number}
          </Link>{' '}
          ka hai.
        </p>
      ) : null}
      <section aria-label="Order" className="rounded-card border border-line bg-canvas px-[18px] py-4">
        <dl className="flex flex-wrap gap-x-10 gap-y-3">
          {summary.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-ink-muted">{label}</dt>
              <dd className="text-lg font-bold text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      {wide ? (
        <Table ariaLabel="Order trail">
          <TableHead>
            <TableRow>
              <TableHeaderCell className="w-[11%] normal-case! tracking-normal!">Waqt</TableHeaderCell>
              <TableHeaderCell className="w-[17%] normal-case! tracking-normal!">Kis ne</TableHeaderCell>
              <TableHeaderCell className="w-[40%] normal-case! tracking-normal!">Kya hua</TableHeaderCell>
              <TableHeaderCell className="w-[32%] normal-case! tracking-normal!">Tafseel</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {lines.map((line, index) => (
              <tr key={index} className="align-top">
                <th scope="row" className="whitespace-nowrap px-4 py-3 text-left text-sm font-bold tabular-nums text-ink">
                  {line.time}
                  {line.day ? <span className="block text-[12px] font-medium text-ink-muted">{line.day}</span> : null}
                </th>
                <TableCell>
                  {line.who ?? '—'}
                  {line.whoNote ? <span className="block text-ink-muted">{line.whoNote}</span> : null}
                </TableCell>
                <TableCell>
                  <strong className={`font-bold ${TONE[line.tone]}`}>{line.what}</strong>
                </TableCell>
                <TableCell>{line.detail}</TableCell>
              </tr>
            ))}
          </TableBody>
        </Table>
      ) : (
        <ol aria-label="Order trail" className="divide-y divide-line rounded-card border border-line bg-canvas">
          {lines.map((line, index) => (
            <li key={index} className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 px-4 py-2.5 text-sm">
              <span className="font-bold tabular-nums text-ink">
                {line.time}
                {line.day ? <span className="block text-[12px] font-medium text-ink-muted">{line.day}</span> : null}
              </span>
              <span className="min-w-0 break-words">
                <strong className={`block font-bold ${TONE[line.tone]}`}>{line.what}</strong>
                {line.detail ? <span className="block text-ink">{line.detail}</span> : null}
                <span className="block text-ink-muted">{[line.who, line.whoNote].filter(Boolean).join(' · ')}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
