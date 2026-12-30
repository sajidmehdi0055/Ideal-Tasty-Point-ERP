import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, Input, LoadingState, NoAccessState, PageIntro, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatDateTime, karachiToday } from '../../lib/format';
import { newIdempotencyKey } from '../../lib/idempotency';
import { useAnswer, useRefetchOnFocus } from '../purchasing/supplier-ledger/hooks';
import { amountText } from '../purchasing/supplier-ledger/messages';
import { ExportButtons } from '../purchasing/supplier-ledger/parts';
import { downloadChecksCsv, getChecks, runPosting } from './api';
import { cellOf, cellText, CHECK_COLUMNS, dayName, differencePlaces, differs, headline, isLate, METHOD_LABELS, unwritten, type CheckColumn, type Place } from './checks';
import { ACCOUNTS_PATHS, balanceText, dayReportPath, describeAccountsError, figure, monthName, PENDING_LABELS } from './messages';
import { Block, Footnote, Notice, NotSetUp } from './parts';
import type { CheckedDay, Checks, Compared, PartyCheck, PendingDay } from './types';

const LATE_TEXT = 'Ab tak likh jana chahiye tha';
const num = 'text-right tabular-nums';
const NOT_COMPARED = 'Abhi nahi';

/**
 * Checks `/accounts/checks` (Mahir 10.3 contract 7, 9; picture Checks): the ledger against the counter's own report, one
 * row per business day of a month, computed by the server each time. It changes nothing; "Abhi chalayein"
 * (`accounts.chart.manage`) only writes the days that are missing.
 */
export function ChecksPage() {
  if (!useCan()('accounts.ledger.view')) return <NoAccessState title="You don't have access to Checks" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  return <ChecksView />;
}

function ChecksView() {
  const runs = useCan()('accounts.chart.manage');
  const toast = useToast();
  const [month, setMonth] = useState(() => karachiToday().slice(0, 7));
  const [typed, setTyped] = useState(month);
  const { state, value, retry } = useAnswer<Checks | 'NOT_SET_UP'>(
    month,
    () =>
      getChecks(month).catch((error: unknown) => {
        if (error instanceof ApiError && error.code === 'NOT_SET_UP') return 'NOT_SET_UP' as const;
        throw error;
      }),
    describeAccountsError,
  );
  useRefetchOnFocus(retry);
  const [chosen, setChosen] = useState<Place | null>(null);
  const [running, setRunning] = useState(false);

  async function run() {
    if (running) return;
    setRunning(true);
    try {
      const { posted, nothing, pending, busy } = await runPosting(newIdempotencyKey());
      const left = pending.filter(day => day.reason !== 'DAY_OPEN').length;
      const title = posted > 0 ? `${posted} din likhe gaye` : busy ? 'Entries isi waqt likhi ja rahi hain' : 'Likhne ko koi naya din nahi tha';
      const notes = [...(nothing > 0 ? [`${nothing} din mein koi raqam nahi thi.`] : []), ...(left > 0 ? [`${left} din abhi baqi: wajah list mein hai.`] : [])];
      toast.success({ title, ...(notes.length > 0 ? { detail: notes.join(' ') } : {}) });
      retry();
    } catch (error) {
      toast.error({ title: 'Abhi nahi chal saka', detail: describeAccountsError(error) });
    } finally {
      setRunning(false);
    }
  }

  const checks = value === 'NOT_SET_UP' ? null : value;
  // Newest first, as the picture.
  const days = checks ? [...checks.days].reverse() : [];
  const places = differencePlaces(days);
  const top = checks && checks.start_date ? headline(checks, places) : null;
  const isPlace = (place: Place) => (days.some(day => day.day_id === place.dayId) ? place : null);
  // The newest difference is open until another one is chosen.
  const open = (chosen && isPlace(chosen)) ?? places[0] ?? null;
  const openDay = open && days.find(day => day.day_id === open.dayId);

  let body: ReactNode;
  if (state.status === 'error') body = <ErrorState title="Checks nahi khul sake" message={state.message} onRetry={retry} />;
  else if (value === 'NOT_SET_UP') body = <Block><NotSetUp /></Block>;
  else if (!checks) body = <Block><LoadingState label="Hisaab counter ki report se milaya ja raha hai…" rows={6} /></Block>;
  else if (!top) {
    body = (
      <Block>
        <EmptyState
          title="Purane baqaye abhi save nahi hue"
          message="Khud banne wali entries un ke save hone ke baad shuru hoti hain; us se pehle milane ko kuch nahi."
          action={
            <Link to={ACCOUNTS_PATHS.years} className="text-[13px] font-semibold text-info-700 underline underline-offset-2">
              Years & months kholein
            </Link>
          }
        />
      </Block>
    );
  } else {
    body = (
      <>
        <div role="status" className="text-base">
          <Notice tone={top.tone}>
            <span className="text-[16px] font-bold">{top.text}</span>
          </Notice>
        </div>
        <DaysTable days={days} month={month} open={open} onOpen={setChosen} />
        {openDay && open ? <Detail key={`${open.dayId}:${open.column}`} day={openDay} name={dayName(openDay, checks.days)} column={open.column} focus={chosen !== null} /> : null}
        <PendingBlock checks={checks} onRun={runs ? () => void run() : null} running={running} />
        <WholeBlock checks={checks} />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Checks"
        description="Accounting ka hisaab counter ki asal report se milta hai ya nahi."
        actions={<ExportButtons describe={describeAccountsError} download={() => downloadChecksCsv(month)} print={checks && top ? printOf(checks, days, top.text) : null} />}
      />
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="max-w-[220px]">
        <Input
          label="Mahina"
          type="month"
          value={typed}
          onChange={event => {
            setTyped(event.target.value);
            // A half typed month asks the server nothing.
            if (/^\d{4}-\d{2}$/.test(event.target.value)) {
              setMonth(event.target.value);
              setChosen(null);
            }
          }}
          className="bg-canvas"
        />
      </form>
      {body}
      <Footnote>
        Sab theek ho to upar sabz rang mein &quot;Sab barabar&quot; likha aata hai. Yeh page koi raqam nahi badalta. &quot;Abhi chalayein&quot; sirf woh din likhta hai jo reh gaya ho.
      </Footnote>
    </div>
  );
}

/* ---------- the days ---------- */

function DaysTable({ days, month, open, onOpen }: { days: readonly CheckedDay[]; month: string; open: Place | null; onOpen: (place: Place) => void }) {
  const seesReport = useCan()('pos.report.view');
  const partly = days.some(day => day.sales !== null && day.counter_cash === null);
  return (
    <Block heading="Din ke hisab se" id="checks-days">
      {days.length === 0 ? (
        <p className="px-4 pb-8 pt-4 text-center text-[13.5px] text-ink-secondary">{monthName(`${month}-01`)} mein koi business day nahi.</p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-labelledby="checks-days" className="w-full min-w-[820px] text-left text-sm">
            <TableHead>
              <tr>
                <TableHeaderCell>Din</TableHeaderCell>
                {CHECK_COLUMNS.map(column => (
                  <TableHeaderCell key={column.id}>{column.label}</TableHeaderCell>
                ))}
              </tr>
            </TableHead>
            <TableBody>
              {days.map(day => {
                const name = dayName(day, [...days].reverse());
                return (
                  <TableRow key={day.day_id}>
                    <th scope="row" className="whitespace-nowrap px-4 py-2.5 text-left text-sm font-bold text-ink">
                      {seesReport ? (
                        <Link to={dayReportPath(day.day_id)} aria-label={`${name}: day report`} className="underline underline-offset-2">
                          {name}
                        </Link>
                      ) : (
                        name
                      )}
                      {day.entry ? <span className="block text-xs font-medium text-ink-muted">{day.entry.number}</span> : null}
                    </th>
                    {day.sales === null ? (
                      <TableCell colSpan={CHECK_COLUMNS.length} className="py-2.5! text-ink-secondary">
                        Abhi likha nahi gaya
                      </TableCell>
                    ) : (
                      CHECK_COLUMNS.map(column => (
                        <TableCell key={column.id} className="py-2.5!">
                          <Cell day={day} name={name} column={column.id} label={column.label} open={open?.dayId === day.day_id && open.column === column.id} onOpen={onOpen} />
                        </TableCell>
                      ))
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </table>
        </div>
      )}
      {partly ? (
        <p className="border-t border-line px-4 py-3 text-[13px] text-ink-secondary">
          &quot;{NOT_COMPARED}&quot;: din ke aakhir ki raqam tab milti hai jab us tak ke sab din likhe ja chuke hon. Ek tareekh ke do business days hon to yeh raqam aakhri wale par hoti hai.
        </p>
      ) : null}
    </Block>
  );
}

function Cell({ day, name, column, label, open, onOpen }: { day: CheckedDay; name: string; column: CheckColumn; label: string; open: boolean; onOpen: (place: Place) => void }) {
  const cell = cellOf(day, column);
  if (!cell) return <span className="text-[13px] text-ink-muted">{NOT_COMPARED}</span>;
  const text = cellText(cell.gaps);
  const later = column === 'sales' ? figure(day.sales!.cancelled_later) : '';
  return (
    <>
      {cell.gaps.length === 0 ? (
        <Badge tone="success">{text}</Badge>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${name}, ${label}: ${text}, tafseel dekhein`}
          onClick={() => onOpen({ dayId: day.day_id, column })}
          className="inline-flex min-h-8 items-center rounded-full underline decoration-danger-700 underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <Badge tone="danger">{text}</Badge>
        </button>
      )}
      {later ? <span className="mt-1 block text-xs font-medium text-ink-secondary">Baad mein cancel: {later}</span> : null}
    </>
  );
}

/* ---------- one difference with both figures ---------- */

const gapClass = (value: Compared) => (differs(value) ? 'text-danger-700' : '');

function Detail({ day, name, column, focus }: { day: CheckedDay; name: string; column: CheckColumn; focus: boolean }) {
  const can = useCan();
  const ref = useRef<HTMLDivElement>(null);
  // Only after a press: the page itself opens with the newest difference and must not move by itself.
  useEffect(() => {
    if (!focus) return;
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focus]);
  const label = CHECK_COLUMNS.find(entry => entry.id === column)!.label;

  let body: ReactNode = null;
  if (column === 'sales' && day.sales) {
    body = <TwoFigures head="Sale, us din ki" rows={[['Day report mein', day.sales.source]]} value={day.sales} />;
  } else if (column === 'counter_cash' && day.counter_cash) {
    const { counters, source } = day.counter_cash;
    body = <TwoFigures head="Counter ka cash, din ke aakhir mein" rows={[...counters.map((counter): [string, string] => [`${counter.name} ki ginti`, counter.counted]), ['Asal ginti, kul', source]]} value={day.counter_cash} />;
  } else if (column === 'methods' && day.methods) {
    body = <Compare head="Tareeqa" source="Day report" rows={day.methods.map(value => ({ key: value.kind, name: METHOD_LABELS[value.kind], value }))} />;
  } else if (column === 'riders' && day.rider_cash && day.rider_debt) {
    const seen = can('pos.rider.view');
    body = (
      <>
        {day.rider_cash.equal ? null : <Party head="Rider ke paas cash" one="Rider" part={day.rider_cash} />}
        {day.rider_debt.equal ? null : <Party head="Rider ke zimme" one="Rider" part={day.rider_debt} />}
        {seen ? null : <Hidden who="Riders" />}
      </>
    );
  } else if (column === 'customers' && day.customers) {
    body = (
      <>
        <Party head="Customer" one="Customer" part={day.customers} />
        {can('customer.view') ? null : <Hidden who="Customers" />}
      </>
    );
  }
  return (
    <div ref={ref} tabIndex={-1} className="rounded-card outline-none focus-visible:outline-2 focus-visible:outline-focus">
      <Block heading={`${name}, ${label.toLowerCase()}`} id="checks-detail">
        {body}
      </Block>
    </div>
  );
}

const Hidden = ({ who }: { who: string }) => (
  <p className="border-t border-line px-4 py-3 text-[13px] text-ink-secondary">{who} ke naam yahan nahi dikhte: aap ke login ko {who.toLowerCase()} dekhne ki ijazat nahi.</p>
);

/** Picture Checks: the counter's figures one under the other, then the ledger's and the difference. */
function TwoFigures({ head, rows, value }: { head: string; rows: [string, string][]; value: Compared }) {
  return (
    <table aria-labelledby="checks-detail" className="w-full text-left text-sm">
      <TableHead>
        <tr>
          <TableHeaderCell className="w-[70%]">{head}</TableHeaderCell>
          <TableHeaderCell className="text-right">Rs</TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        {[...rows, ['Hisaab mein', value.ledger] as [string, string]].map(([name, amount], index) => (
          <TableRow key={index}>
            <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
              {name}
            </th>
            <TableCell className={`${num} py-2.5!`}>{balanceText(amount)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
      <tfoot className="border-t border-line-strong bg-canvas-sunken font-bold text-ink">
        <tr>
          <th scope="row" className="px-4 py-3 text-left text-sm">
            Farq
          </th>
          <TableCell className={num}>
            <span className={gapClass(value)}>{balanceText(value.difference)}</span>
          </TableCell>
        </tr>
      </tfoot>
    </table>
  );
}

interface CompareRow {
  key: string;
  name: string;
  value: Compared;
}
function Compare({ head, source, rows, foot }: { head: string; source: string; rows: CompareRow[]; foot?: Compared }) {
  const cells = (value: Compared) => (
    <>
      <TableCell className={`${num} py-2.5!`}>{balanceText(value.source)}</TableCell>
      <TableCell className={`${num} py-2.5!`}>{balanceText(value.ledger)}</TableCell>
      <TableCell className={`${num} py-2.5! font-bold`}>
        <span className={gapClass(value)}>{balanceText(value.difference)}</span>
      </TableCell>
    </>
  );
  return (
    <div className="overflow-x-auto">
      <table aria-label={head} className="w-full min-w-[480px] text-left text-sm">
        <TableHead>
          <tr>
            <TableHeaderCell className="w-[40%]">{head}</TableHeaderCell>
            <TableHeaderCell className="text-right">{source}</TableHeaderCell>
            <TableHeaderCell className="text-right">Hisaab mein</TableHeaderCell>
            <TableHeaderCell className="text-right">Farq</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {rows.map(row => (
            <TableRow key={row.key}>
              <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
                {row.name}
              </th>
              {cells(row.value)}
            </TableRow>
          ))}
        </TableBody>
        {foot ? (
          <tfoot className="border-t border-line-strong bg-canvas-sunken font-bold text-ink">
            <tr>
              <th scope="row" className="px-4 py-3 text-left text-sm">
                Kul, sab naam
              </th>
              {cells(foot)}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
/** Only the names that differ; without the right to see names they are numbered. */
const Party = ({ head, one, part }: { head: string; one: string; part: PartyCheck }) => (
  <Compare head={head} source="Asal" rows={part.differing.map((row, index) => ({ key: row.id, name: row.name ?? `${one} ${index + 1}`, value: row }))} foot={part} />
);

/* ---------- days without an entry, the whole books ---------- */

const reasonText = (day: PendingDay, checkedAt: string) => (isLate(day, checkedAt) ? LATE_TEXT : PENDING_LABELS[day.reason]);

function PendingBlock({ checks, onRun, running }: { checks: Checks; onRun: (() => void) | null; running: boolean }) {
  return (
    <Block
      heading="Abhi likha nahi gaya"
      id="checks-pending"
      actions={
        onRun ? (
          <Button variant="secondary" onClick={onRun} loading={running}>
            Abhi chalayein
          </Button>
        ) : null
      }
    >
      {checks.pending.length === 0 ? (
        <p className="px-4 pb-4 text-[13.5px] text-ink-secondary">Har band din ki entry likhi ja chuki hai.</p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-labelledby="checks-pending" className="w-full text-left text-sm">
            <TableHead>
              <tr>
                <TableHeaderCell className="w-[18%]">Din</TableHeaderCell>
                <TableHeaderCell className="w-[26%]">Band hua</TableHeaderCell>
                <TableHeaderCell>Kyun nahi likha</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {checks.pending.map(day => (
                <TableRow key={day.day_id}>
                  <th scope="row" className="px-4 py-2.5 text-left text-sm font-bold text-ink">
                    {dayName(day, checks.pending)}
                  </th>
                  <TableCell className="py-2.5!">{day.closed_at ? formatDateTime(day.closed_at) : 'Abhi khula hai'}</TableCell>
                  <TableCell className="py-2.5!">{isLate(day, checks.checked_at) ? <Badge tone="danger" className="whitespace-normal!">{LATE_TEXT}</Badge> : PENDING_LABELS[day.reason]}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </table>
        </div>
      )}
    </Block>
  );
}

const TO_SORT_NAMES = { CASH: 'cash', BANK: 'bank' } as const;
const wholeText = (values: readonly { name?: string; value: Compared }[]) => {
  const wrong = values.filter(({ value }) => differs(value));
  return wrong.length === 0 ? 'Barabar' : `Farq ${wrong.map(({ name, value }) => `${name ? `${name} ` : ''}${amountText(value.difference)}`).join(', ')}`;
};
const wholeRows = (checks: Checks): [string, string][] => [
  ['To sort ki list aur us ke khate', wholeText(checks.to_sort.map(value => ({ name: TO_SORT_NAMES[value.account], value })))],
  ['Har entry ke dono taraf ka total', wholeText([{ value: checks.both_sides }])],
];

function WholeBlock({ checks }: { checks: Checks }) {
  return (
    <Block>
      <table aria-label="Poore hisaab ki jaanch" className="w-full text-left text-sm">
        <TableHead>
          <tr>
            <TableHeaderCell className="w-[60%]">Poore hisaab ki jaanch</TableHeaderCell>
            <TableHeaderCell>Halat</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {wholeRows(checks).map(([name, text]) => (
            <TableRow key={name}>
              <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
                {name}
              </th>
              <TableCell className="py-2.5!">
                <Badge tone={text === 'Barabar' ? 'success' : 'danger'}>{text}</Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </table>
    </Block>
  );
}

function printOf(checks: Checks, days: readonly CheckedDay[], top: string) {
  return {
    title: 'Checks',
    lines: [monthName(`${checks.month}-01`), top, ...(unwritten(checks).length > 0 ? ['Kuch din abhi likhe nahi gaye.'] : [])],
    tables: [
      {
        heading: 'Din ke hisab se',
        columns: [{ label: 'Din' }, { label: 'Entry' }, ...CHECK_COLUMNS.map(column => ({ label: column.label }))],
        rows: days.map(day => [
          dayName(day, checks.days),
          day.entry?.number ?? '',
          ...CHECK_COLUMNS.map(column => {
            const cell = cellOf(day, column.id);
            return cell ? cellText(cell.gaps) : NOT_COMPARED;
          }),
        ]),
      },
      ...(checks.pending.length > 0
        ? [{
            heading: 'Abhi likha nahi gaya',
            columns: [{ label: 'Din' }, { label: 'Band hua' }, { label: 'Kyun nahi likha' }],
            rows: checks.pending.map(day => [dayName(day, checks.pending), day.closed_at ? formatDateTime(day.closed_at) : 'Abhi khula hai', reasonText(day, checks.checked_at)]),
          }]
        : []),
      { heading: 'Poore hisaab ki jaanch', columns: [{ label: 'Kya' }, { label: 'Halat' }], rows: wholeRows(checks) },
    ],
  };
}
