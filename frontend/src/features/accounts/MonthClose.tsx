import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, ErrorBox, ErrorState, LoadingState, Modal, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { formatDateTime, formatQuantity, unitLabel } from '../../lib/format';
import { useRequestKeys } from '../../lib/use-request-keys';
import { useAnswer } from '../purchasing/supplier-ledger/hooks';
import { shortDay } from '../purchasing/supplier-ledger/messages';
import { getClosePreview, lockMonth } from './api';
import { ACCOUNTS_PATHS, andList, balanceText, describeAccountsError, DUE_ORDERS_PATH, eventName, figure, isStale, monthName, PENDING_LABELS } from './messages';
import { Hidden, Notice } from './parts';
import type { ClosePreview, DueOrdersLeft, FoodFigures, Month, MonthBlocker, UncountedPlace, UnvaluedItem } from './types';

/** Refusals after which the figures and the places are read again; TRY_AGAIN and a copy of the server change nothing on screen. */
const READ_AGAIN: readonly string[] = ['MONTH_COUNT_MISSING', 'MONTH_HAS_UNPOSTED', 'MONTH_HAS_WAITING', 'EARLIER_MONTH_OPEN', 'MONTH_NOT_OVER', 'YEAR_CLOSED'];
const num = 'text-right tabular-nums';
const card = 'overflow-hidden rounded-card border border-line';

/** Picture MonthClose. The part of returned goods the supplier did not credit and opening stock written late are shown only when there is some: without them the sum would not be right. */
export function FoodTable({ figures, name }: { figures: FoodFigures; name: string }) {
  const lost = figure(figures.returned_lost) !== '';
  const rows: [text: string, amount: string, look?: 'sum' | 'part'][] = [
    ['Mahine ke shuru mein stock', figures.opening_stock],
    ['+ Kharid (tax ke baghair)', figures.purchases],
    ...(figure(figures.late_opening) !== '' ? [['+ Shuru ka stock jo baad mein likha', figures.late_opening] as [string, string]] : []),
    ['− Supplier ko wapas', figures.returned],
    ...(lost ? [['+ Wapsi mein jo supplier ne kam diya', figures.returned_lost] as [string, string]] : []),
    ['− Zaya maal', figures.wasted],
    ['− Mahine ke aakhir mein stock (ginti)', figures.closing_stock],
    ['Khane mein istemal', figures.food_used, 'sum'],
    ['Istemal hua', figures.other_used, 'part'],
    ['Stock adjustments', figures.adjusted, 'part'],
    ['Ginti ke farq', figures.count_difference, 'part'],
    ...(lost ? [['Wapsi mein jo supplier ne kam diya', figures.returned_lost, 'part'] as [string, string, 'part']] : []),
    ['+ Zaya maal', figures.wasted],
    ['Khane ki kul laagat', figures.food_cost, 'sum'],
  ];
  return (
    <div className={card}>
      <table aria-label={`Khane ki laagat, ${name}`} className="w-full text-left text-sm">
        <TableHead>
          <tr>
            <TableHeaderCell>Khane ki laagat, {name}</TableHeaderCell>
            <TableHeaderCell className="text-right">Rs</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {rows.map(([text, amount, look], index) => (
            <TableRow key={index} className={look === 'sum' ? 'bg-canvas-sunken' : ''}>
              <th scope="row" className={`py-2 pr-4 text-left text-sm text-ink ${look === 'part' ? 'pl-8 font-medium' : 'pl-4'} ${look === 'sum' ? 'font-bold' : 'font-medium'}`}>
                {text}
              </th>
              <TableCell className={`${num} py-2! ${look === 'sum' ? 'font-bold' : ''}`}>{balanceText(amount)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </table>
    </div>
  );
}

/** PKQ-267: the food used came out below zero (the server's figure, its sign only). A warning: it never keeps the month open. */
export const foodBelowZero = (figures: FoodFigures) => figures.food_used.startsWith('-');
const BELOW_ZERO_REASONS = ['Kisi supplier ka bill nahi likha gaya', 'Ginti mein maal zyada likha gaya', 'Stock adjustment se maal barhaya gaya', 'Kisi item ka rate badla'];
function BelowZeroNotice({ reasons = BELOW_ZERO_REASONS, children }: { reasons?: readonly string[]; children: ReactNode }) {
  return (
    <Notice tone="warning">
      <p>Khane ka kharcha minus mein hai. Aakhri stock, shuru ke stock aur kharid se zyada nikal raha hai.</p>
      <p>Aam wajah:</p>
      <ul aria-label="Khane ka kharcha minus mein kyun" className="list-disc pl-5">
        {reasons.map(reason => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      <p>{children}</p>
    </Notice>
  );
}

function PlacesTable({ places, end }: { places: readonly UncountedPlace[]; end: string }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label="Jagah jin ki ginti poori nahi" className="w-full text-left text-sm">
        <TableHead>
          <tr>
            <TableHeaderCell>Jagah</TableHeaderCell>
            <TableHeaderCell className="text-right">Kitne items nahi gine</TableHeaderCell>
            <TableHeaderCell>Halat</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {places.map(place => (
            <TableRow key={place.location_id}>
              <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
                {place.name}
              </th>
              <TableCell className={`${num} py-2.5!`}>{place.items}</TableCell>
              <TableCell className="py-2.5!">
                <Badge tone="warning" className="whitespace-normal!">{place.open_counts > 0 ? 'Ginti khuli hai, post nahi hui' : `${shortDay(end)} ki ginti nahi hui`}</Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </table>
    </div>
  );
}

function UnvaluedTable({ items }: { items: readonly UnvaluedItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className={`${card} overflow-x-auto`}>
      <table aria-label="Stock jis ka rate nahi" className="w-full min-w-[480px] text-left text-sm">
        <TableHead>
          <tr>
            <TableHeaderCell>Stock jis ka rate nahi</TableHeaderCell>
            <TableHeaderCell>Jagah</TableHeaderCell>
            <TableHeaderCell className="text-right">Kitna</TableHeaderCell>
            <TableHeaderCell>Asar</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {items.map(item => (
            <TableRow key={`${item.item_id}:${item.location_id ?? ''}`}>
              <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
                {item.item_name}
              </th>
              <TableCell className="py-2.5!">{item.location_name ?? 'Raste mein'}</TableCell>
              <TableCell className={`${num} py-2.5!`}>{formatQuantity(item.quantity).text}{item.unit ? ` ${unitLabel(item.unit)}` : ''}</TableCell>
              <TableCell className="py-2.5!">{item.reason === 'MINUS' ? 'Stock minus mein hai, laagat mein nahi gina' : 'Laagat mein nahi gina'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </table>
    </div>
  );
}

const dueLeftText = ({ count }: DueOrdersLeft) => `${count} Due ${count === 1 ? 'order' : 'orders'} ke paise abhi baqi hain`;

/**
 * PKQ-265 (docs/engineering/month-close-due-orders-contract.md 5; picture MonthDue): a warning with nothing to tick. About ten
 * orders are seen at once; the rest scroll between the headings and the total.
 */
function DueOrdersSection({ due, blocked }: { due: DueOrdersLeft; blocked: boolean }) {
  const can = useCan();
  const seesOrders = can('customer.view') && can('pos.order.view');
  const heading = `${dueLeftText(due)}: Rs ${balanceText(due.total)}`;
  return (
    <section aria-labelledby="month-due" className="flex flex-col gap-3 rounded-card border border-warning-700 pb-3.5">
      <h3 id="month-due" className="px-4 pt-3.5 text-[15px] font-bold text-warning-700">
        {heading}
      </h3>
      <div>
        <div tabIndex={0} role="region" aria-label="Due orders, list" className="max-h-[490px] overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus">
          <table aria-labelledby="month-due" className="w-full min-w-[680px] text-left text-sm">
            <TableHead>
              <tr>
                <TableHeaderCell>Order ka din</TableHeaderCell>
                <TableHeaderCell>Order</TableHeaderCell>
                <TableHeaderCell>Naam</TableHeaderCell>
                <TableHeaderCell>Phone</TableHeaderCell>
                <TableHeaderCell>Due mein kis ne dala</TableHeaderCell>
                <TableHeaderCell className="text-right">Baqi Rs</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {due.rows.map(order => (
                <TableRow key={order.order_id}>
                  <th scope="row" className="whitespace-nowrap px-4 py-2.5 text-left text-sm font-semibold text-ink">
                    {shortDay(order.business_date)}
                  </th>
                  <TableCell className="py-2.5!">#{order.order_number}</TableCell>
                  <TableCell className="py-2.5!">{order.customer_name}</TableCell>
                  <TableCell className="whitespace-nowrap py-2.5!">{order.customer_phone}</TableCell>
                  <TableCell className="py-2.5!">{order.due_by_name}</TableCell>
                  <TableCell className={`${num} py-2.5!`}>{balanceText(order.due)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <tfoot className="sticky bottom-0 bg-canvas-sunken font-bold text-ink shadow-[0_-1px_0_var(--color-line-strong)]">
              <tr>
                <th scope="row" colSpan={5} className="px-4 py-3 text-left text-sm">
                  Kul
                </th>
                <TableCell className={num}>{balanceText(due.total)}</TableCell>
              </tr>
            </tfoot>
          </table>
        </div>
        {seesOrders ? null : <Hidden who="Customers" />}
      </div>
      <p className="px-4">{blocked ? '' : 'Mahina phir bhi band ho sakta hai. '}Yeh orders Due mein hi rahenge. Jab paisa aayega to usi mahine ke hisaab mein lagega jis mein aaya.</p>
      {seesOrders ? (
        <Link to={DUE_ORDERS_PATH} className="self-start px-4 font-semibold text-info-700 underline underline-offset-2">
          Due orders kholein
        </Link>
      ) : null}
    </section>
  );
}

const placesHeading = (places: readonly UncountedPlace[]) => `${places.length} jagah ki ginti poori nahi`;

/** What keeps the month open, in words (`blocked_by`), with the way to it where there is one. */
function blockerText(preview: ClosePreview, blocker: MonthBlocker): ReactNode {
  switch (blocker) {
    case 'MONTH_LOCKED':
      return 'Yeh mahina pehle hi band hai.';
    case 'YEAR_CLOSED':
      return 'Is mahine ka financial saal band hai.';
    case 'MONTH_NOT_OVER':
      return `Mahina abhi khatam nahi hua: aakhri din ${shortDay(preview.end_date)} hai.`;
    case 'EARLIER_MONTH_OPEN':
      return preview.earlier_month ? `Mahine tarteeb se band hote hain: pehle ${monthName(preview.earlier_month)} band karein.` : 'Mahine tarteeb se band hote hain: pehle pichla mahina band karein.';
    case 'MONTH_HAS_WAITING':
      return (
        <>
          {preview.waiting_entries} entry Owner ki OK ke intezar mein.{' '}
          <Link to={`${ACCOUNTS_PATHS.entries}?state=WAITING`} className="underline underline-offset-2">
            Entries dekhein
          </Link>
        </>
      );
    case 'MONTH_HAS_UNPOSTED':
      return (
        <>
          Yeh abhi hisaab mein nahi laga:
          <ul className="list-disc pl-5">
            {preview.unposted_days.map(day => (
              <li key={day.day_id}>
                Din {shortDay(day.business_date)}: {PENDING_LABELS[day.reason]}
              </li>
            ))}
            {preview.unposted_events.map(event => (
              <li key={`${event.source_id}:${event.step}`}>
                {eventName(event)}, {shortDay(event.event_date)}
              </li>
            ))}
          </ul>
        </>
      );
  }
}

/**
 * "January 2027 band karein" (Mahir 10.4b contract 4, PKQ-255, PKQ-261; picture MonthClose): the food cost the lock would
 * write, the places not counted, and the lock. With a place not counted only the Owner locks, after his tick; the tick holds
 * for exactly the places he saw. The server decides again.
 */
export function MonthCloseDialog({ month, onClose, onLocked, onStale }: { month: Pick<Month, 'id' | 'start_date'>; onClose: () => void; onLocked: () => void; onStale: () => void }) {
  const owner = useCan()('accounts.period.reopen');
  const toast = useToast();
  const keyFor = useRequestKeys();
  const { state, value: preview, retry } = useAnswer(`close:${month.id}`, () => getClosePreview(month.id), describeAccountsError);
  const [acceptedFor, setAcceptedFor] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const name = monthName(month.start_date);

  const places = preview?.uncounted.map(place => place.location_id) ?? [];
  const placesKey = [...places].sort().join(',');
  const showsDue = preview?.status === 'OPEN' && preview.due_orders.count > 0;
  const accepted = placesKey !== '' && acceptedFor === placesKey;

  async function lock() {
    if (submitting) return;
    setSubmitting(true);
    setError(undefined);
    try {
      await lockMonth(month.id, places, keyFor(`${month.id}:${placesKey}`));
      toast.success({ title: `${name} band ho gaya`, ...(places.length > 0 ? { detail: 'Mahine par "Ginti poori nahi" likha rahega.' } : {}) });
      onLocked();
      return;
    } catch (failure) {
      if (isStale(failure)) {
        toast.error({ title: 'Pehle hi ho chuka', detail: describeAccountsError(failure) });
        onStale();
        return;
      }
      setError(describeAccountsError(failure));
      if (failure instanceof ApiError && READ_AGAIN.includes(failure.code)) {
        // Another place may be missing now: the tick is given again for the new list.
        setAcceptedFor('');
        retry();
      }
    }
    setSubmitting(false);
  }

  /** Under the figures, in the place of the button when it cannot be pressed by this login. */
  let refusal: string | null = null;
  if (preview && preview.blocked_by.length > 0) refusal = 'Abhi band nahi ho sakta: wajah upar likhi hai.';
  else if (preview?.needs_owner && !owner) refusal = 'Sirf Owner band kar sakta hai';
  else if (preview && !preview.can_lock) refusal = 'Mahina sirf restaurant ke asal server par band hota hai, is copy par nahi.';

  let body: ReactNode;
  if (state.status === 'error') body = <ErrorState title="Mahine ki laagat nahi khul saki" message={state.message} onRetry={retry} />;
  else if (!preview) body = <LoadingState label="Khane ki laagat ban rahi hai…" rows={8} />;
  else {
    body = (
      <>
        {showsDue ? <Notice tone="warning">{dueLeftText(preview.due_orders)}. List neeche hai.</Notice> : null}
        {preview.blocked_by.length > 0 ? (
          <Notice tone="warning">
            <ul aria-label="Mahina abhi kyun band nahi hota" className="flex flex-col gap-1.5">
              {preview.blocked_by.map(blocker => (
                <li key={blocker}>{blockerText(preview, blocker)}</li>
              ))}
            </ul>
          </Notice>
        ) : null}
        {preview.figures ? (
          <>
            <p>Band karne se pehle software khane ki laagat dikhata hai.</p>
            {/* With an entry missing or an earlier month open the figure is not complete, and that reason stands above. */}
            {foodBelowZero(preview.figures) && !preview.blocked_by.some(blocker => blocker === 'EARLIER_MONTH_OPEN' || blocker === 'MONTH_HAS_UNPOSTED') ? (
              <BelowZeroNotice>Pehle yeh dekh lein.{refusal === null ? ' Mahina phir bhi band ho sakta hai.' : ''}</BelowZeroNotice>
            ) : null}
            <FoodTable figures={preview.figures} name={name} />
          </>
        ) : (
          <p>Yeh mahina purane baqaye se pehle ka hai: is ki khane ki laagat nahi banti.</p>
        )}
        {preview.uncounted.length > 0 ? (
          <section aria-labelledby="month-uncounted" className="flex flex-col gap-3 rounded-card border border-warning-700 pb-3.5">
            <h3 id="month-uncounted" className="px-4 pt-3.5 text-[15px] font-bold text-warning-700">
              {placesHeading(preview.uncounted)}
            </h3>
            <PlacesTable places={preview.uncounted} end={preview.end_date} />
            {owner ? (
              <label className="flex cursor-pointer items-start gap-3 px-4 text-sm font-semibold text-ink">
                <input
                  type="checkbox"
                  checked={accepted}
                  disabled={submitting}
                  onChange={event => setAcceptedFor(event.target.checked ? placesKey : '')}
                  className="mt-0.5 h-5 w-5 shrink-0 accent-action focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                />
                <span>
                  Mujhe pata hai ke {andList(preview.uncounted.map(place => place.name))} ki ginti poori nahi. In ke liye software ka andaza lagao aur mahina band karo.
                </span>
              </label>
            ) : null}
            <p className="px-4">{owner ? 'Yeh nishan sirf Owner laga sakta hai.' : 'Pehle in jaghon ki ginti poori karein. Ginti ke baghair sirf Owner band kar sakta hai.'}</p>
          </section>
        ) : null}
        <UnvaluedTable items={preview.unvalued} />
        {showsDue ? <DueOrdersSection due={preview.due_orders} blocked={refusal !== null} /> : null}
        <p>Band hone ke baad is mahine mein entry nahi hogi. Owner chahe to wajah likh kar dobara khol sakta hai.</p>
      </>
    );
  }

  return (
    <Modal
      open
      size={showsDue ? 'wide' : 'medium'}
      title={`${name} band karein`}
      onClose={onClose}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          {!preview ? null : refusal ? (
            <p className="self-center text-[13px] font-semibold text-ink-secondary">{refusal}</p>
          ) : (
            <Button onClick={() => void lock()} loading={submitting} disabled={preview.uncounted.length > 0 && !accepted}>
              Mahina band karein
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4 text-[13.5px] leading-relaxed text-ink-secondary">
        {error ? <ErrorBox>{error}</ErrorBox> : null}
        {body}
      </div>
    </Modal>
  );
}

/** A month as it was locked: its figures of that moment, or the word that there are none yet (reopened). */
export function MonthFiguresDialog({ month, onClose }: { month: Month; onClose: () => void }) {
  const { close } = month;
  const name = monthName(month.start_date);
  return (
    <Modal
      open
      size="medium"
      title={`${name}: khane ki laagat`}
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Wapas
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-[13.5px] leading-relaxed text-ink-secondary">
        {close ? (
          <>
            <p>
              {close.closed_by ?? 'Owner'} ne {formatDateTime(close.closed_at)} par band kiya.{' '}
              {close.entry ? (
                <>
                  Entry:{' '}
                  <Link to={`${ACCOUNTS_PATHS.entries}?open=${encodeURIComponent(close.entry.id)}`} className="font-semibold underline underline-offset-2">
                    {close.entry.number}
                  </Link>
                </>
              ) : null}
            </p>
            {foodBelowZero(close.figures) ? (
              <BelowZeroNotice reasons={figure(close.figures.late_opening) === '' ? [...BELOW_ZERO_REASONS, 'Shuru ka stock hisaab shuru hone ke baad likha gaya tha'] : BELOW_ZERO_REASONS}>Pehle wajah theek karein, phir Owner mahina dobara khole aur band kare.</BelowZeroNotice>
            ) : null}
            <FoodTable figures={close.figures} name={name} />
            {close.uncounted.length > 0 ? (
              <section aria-labelledby="month-uncounted" className="rounded-card border border-warning-700 pb-1">
                <h3 id="month-uncounted" className="px-4 py-3.5 text-[15px] font-bold text-warning-700">
                  {placesHeading(close.uncounted)}
                </h3>
                <PlacesTable places={close.uncounted} end={month.end_date} />
                <p className="px-4 py-2.5">In ke liye software ka andaza laga hai.</p>
              </section>
            ) : null}
            <UnvaluedTable items={close.unvalued} />
          </>
        ) : (
          <p>{month.status === 'OPEN' ? 'Yeh mahina khula hai: khane ki laagat mahina band karte waqt banti hai.' : 'Yeh mahina purane baqaye se pehle ka hai: is ki khane ki laagat nahi banti.'}</p>
        )}
      </div>
    </Modal>
  );
}
