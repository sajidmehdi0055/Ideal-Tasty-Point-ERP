import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, Input, LoadingState, NoAccessState, PageIntro, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { addDays, formatDateTime, formatQuantity, karachiToday, unitLabel } from '../../lib/format';
import { newIdempotencyKey } from '../../lib/idempotency';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { useAnswer, useRefetchOnFocus } from '../purchasing/supplier-ledger/hooks';
import { amountText, shortDay } from '../purchasing/supplier-ledger/messages';
import { ExportButtons } from '../purchasing/supplier-ledger/parts';
import { downloadChecksCsv, getChecks, runPosting } from './api';
import { cellView, CHECK_COLUMNS, checkRows, dayName, differencePlaces, differs, headline, isLate, lateIn, METHOD_LABELS, needsMonthBefore, rowName, runningDifferences, stockParts, UNBOOKED_OPENING, unwritten, type CheckColumn, type CheckRow, type Place, type Running } from './checks';
import { ACCOUNTS_PATHS, balanceText, dayReportPath, describeAccountsError, eventName, EVENT_REASONS, figure, monthName, PENDING_LABELS } from './messages';
import { Block, Footnote, Hidden, Notice, NotSetUp } from './parts';
import type { Checks, Compared, LateEntry, PartyCheck, PendingDay, NamedPendingEvent, UnbookedOpening, UnratedWastage } from './types';

const LATE_TEXT = 'Ab tak likh jana chahiye tha';
const num = 'text-right tabular-nums';
const NOT_COMPARED = 'Abhi nahi';
const COUNTER_COLUMNS = CHECK_COLUMNS.length - 2;
/** Why a row has no counter figures, on screen and on paper; null: it has them. */
const noCounter = ({ day }: CheckRow) => (!day ? 'Koi business day nahi' : day.sales === null ? 'Abhi likha nahi gaya' : null);

/**
 * Checks `/accounts/checks` (Mahir 10.3 contract 7, 9; picture Checks): the ledger against the counter's own report, one
 * row per day of a month, computed by the server each time; suppliers and stock (10.4b contract 5; picture Checks2) go by
 * calendar day. It changes nothing; "Abhi chalayein" (`accounts.chart.manage`) only writes what is missing.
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
      const { posted, nothing, pending, busy, posted_events: papers, nothing_events: empty, pending_events: waiting } = await runPosting(newIdempotencyKey());
      const written = [...(posted > 0 ? [`${posted} din`] : []), ...(papers > 0 ? [`${papers} kaghaz`] : [])].join(' aur ');
      const title = written ? `${written} likhe gaye` : busy ? 'Entries isi waqt likhi ja rahi hain' : 'Likhne ko kuch naya nahi tha';
      const left = unwritten(pending, waiting);
      const notes = [
        ...(nothing > 0 ? [`${nothing} din mein koi raqam nahi thi.`] : []),
        ...(empty > 0 ? [`${empty} kaghaz mein likhne ko koi raqam nahi thi.`] : []),
        ...(left ? [`${left} abhi baqi: wajah list mein hai.`] : []),
      ];
      toast.success({ title, ...(notes.length > 0 ? { detail: notes.join(' ') } : {}) });
      retry();
    } catch (error) {
      toast.error({ title: 'Abhi nahi chal saka', detail: describeAccountsError(error) });
    } finally {
      setRunning(false);
    }
  }

  const checks = value === 'NOT_SET_UP' ? null : value;
  const rows = checks ? checkRows(checks) : [];
  // A balance that differs on the first day: the month before says whether it is the same difference. Without that answer the page says only what it knows.
  const monthBefore = checks && needsMonthBefore(checks, rows) ? addDays(`${checks.month}-01`, -1).slice(0, 7) : null;
  const { load: before } = useKeyedLoad(monthBefore, () => getChecks(monthBefore!), describeAccountsError);
  const lasting = checks ? runningDifferences(checks, rows, before.status === 'live' ? before.data : null) : null;
  const places = lasting ? differencePlaces(rows, lasting) : [];
  const top = checks && lasting && checks.start_date ? headline(checks, rows, places, lasting) : null;
  const isPlace = (place: Place) => (rows.some(row => row.key === place.row) ? place : null);
  // The difference that began last is open, on its first day, until another one is chosen.
  const open = (chosen && isPlace(chosen)) ?? places[0] ?? null;
  const openRow = open && rows.find(row => row.key === open.row);

  let body: ReactNode;
  if (state.status === 'error') body = <ErrorState title="Checks nahi khul sake" message={state.message} onRetry={retry} />;
  else if (value === 'NOT_SET_UP') body = <Block><NotSetUp /></Block>;
  else if (!checks) body = <Block><LoadingState label="Hisaab counter ki report se milaya ja raha hai…" rows={6} /></Block>;
  else if (!top || !lasting) {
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
        <DaysTable rows={rows} checks={checks} running={lasting} open={open} onOpen={setChosen} />
        {openRow && open ? <Detail key={`${open.row}:${open.column}`} row={openRow} name={rowName(openRow, checks)} column={open.column} focus={chosen !== null} /> : null}
        <PendingBlock checks={checks} onRun={runs ? () => void run() : null} running={running} />
        <LinesBlock id="checks-papers" lines={paperLines(checks.pending_events)} />
        <LinesBlock id="checks-unrated" lines={unratedLines(checks.unrated_wastage)} />
        <LinesBlock id="checks-late" lines={lateLines(checks.late)} />
        <LinesBlock id="checks-opening" lines={openingLines(checks.unbooked_opening)} />
        {checks.closing_stock ? <ClosingBlock month={checks.month} value={checks.closing_stock} /> : null}
        <WholeBlock checks={checks} />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Checks"
        description="Accounting ka hisaab counter ki asal report, supplier ki list aur stock ke kaghazon se milta hai ya nahi."
        actions={<ExportButtons describe={describeAccountsError} download={() => downloadChecksCsv(month)} print={checks && lasting && top ? printOf(checks, rows, lasting, top.text) : null} />}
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
        Sab theek ho to upar sabz rang mein &quot;Sab barabar&quot; likha aata hai. Yeh page koi raqam nahi badalta. &quot;Abhi chalayein&quot; sirf woh din aur kaghaz likhta hai jo reh gaye hon.
        &quot;Wahi farq&quot;: pehle din ka hi farq jo abhi theek nahi hua, is liye ek hi dafa gina jata hai. Der se aaya kaghaz: jo band mahine ka ho aur baad mein likha gaya. Woh likhne ke din ki tareekh mein lagta hai, is liye laal nahi hota.
      </Footnote>
    </div>
  );
}

/* ---------- the days ---------- */

function DaysTable({ rows, checks, running, open, onOpen }: { rows: readonly CheckRow[]; checks: Checks; running: Running; open: Place | null; onOpen: (place: Place) => void }) {
  const seesReport = useCan()('pos.report.view');
  const partly = rows.some(row => (row.day !== null && row.day.sales !== null && row.day.counter_cash === null) || row.suppliers === null || row.stock?.purchases == null);
  return (
    <Block heading="Din ke hisab se" id="checks-days">
      {rows.length === 0 ? (
        <p className="px-4 pb-8 pt-4 text-center text-[13.5px] text-ink-secondary">{monthName(`${checks.month}-01`)} mein koi business day nahi.</p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-labelledby="checks-days" className="w-full min-w-[980px] text-left text-sm">
            <TableHead>
              <tr>
                <TableHeaderCell>Din</TableHeaderCell>
                {CHECK_COLUMNS.map(column => (
                  <TableHeaderCell key={column.id}>{column.label}</TableHeaderCell>
                ))}
              </tr>
            </TableHead>
            <TableBody>
              {rows.map(row => {
                const { day } = row;
                const name = rowName(row, checks);
                const cells = (columns: readonly (typeof CHECK_COLUMNS)[number][]) =>
                  columns.map(column => (
                    <TableCell key={column.id} className="py-2.5!">
                      <Cell row={row} running={running} name={name} column={column.id} label={column.label} open={open?.row === row.key && open.column === column.id} onOpen={onOpen} />
                    </TableCell>
                  ));
                return (
                  <TableRow key={row.key}>
                    <th scope="row" className="whitespace-nowrap px-4 py-2.5 text-left text-sm font-bold text-ink">
                      {seesReport && day ? (
                        <Link to={dayReportPath(day.day_id)} aria-label={`${name}: day report`} className="underline underline-offset-2">
                          {name}
                        </Link>
                      ) : (
                        name
                      )}
                      {day?.entry ? <span className="block text-xs font-medium text-ink-muted">{day.entry.number}</span> : null}
                    </th>
                    {noCounter(row) ? (
                      <TableCell colSpan={COUNTER_COLUMNS} className="py-2.5! text-ink-secondary">
                        {noCounter(row)}
                      </TableCell>
                    ) : (
                      cells(CHECK_COLUMNS.slice(0, COUNTER_COLUMNS))
                    )}
                    {cells(CHECK_COLUMNS.slice(COUNTER_COLUMNS))}
                  </TableRow>
                );
              })}
            </TableBody>
          </table>
        </div>
      )}
      {partly ? (
        <p className="border-t border-line px-4 py-3 text-[13px] text-ink-secondary">
          &quot;{NOT_COMPARED}&quot;: din ke aakhir ki raqam tab milti hai jab us tak ke sab din aur kaghaz likhe ja chuke hon. Ek tareekh ke do business days hon to yeh raqam aakhri wale par hoti hai.
        </p>
      ) : null}
    </Block>
  );
}

function Cell({ row, running, name, column, label, open, onOpen }: { row: CheckRow; running: Running; name: string; column: CheckColumn; label: string; open: boolean; onOpen: (place: Place) => void }) {
  const cell = cellView(row, column, running);
  const late = lateIn(row, column);
  const lateNote = late > 0 ? <span className="mt-1 block whitespace-nowrap text-xs font-medium text-ink-secondary">{late} kaghaz der se aaya</span> : null;
  if (!cell) {
    return (
      <>
        <span className="text-[13px] text-ink-muted">{NOT_COMPARED}</span>
        {lateNote}
      </>
    );
  }
  const { text, note } = cell;
  const later = column === 'sales' ? figure(row.day!.sales!.cancelled_later) : '';
  return (
    <>
      {cell.state === 'EQUAL' ? (
        <Badge tone="success">{text}</Badge>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${name}, ${label}: ${text}${note ? `, ${note}` : ''}, tafseel dekhein`}
          onClick={() => onOpen({ row: row.key, column })}
          className="inline-flex min-h-8 items-center rounded-full underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <Badge tone={cell.state === 'NEW' ? 'danger' : 'neutral'}>{text}</Badge>
        </button>
      )}
      {note ? <span className="mt-1 block text-xs font-medium text-ink-secondary">{note}</span> : null}
      {later ? <span className="mt-1 block text-xs font-medium text-ink-secondary">Baad mein cancel: {later}</span> : null}
      {lateNote}
    </>
  );
}

/* ---------- one difference with both figures ---------- */

const gapClass = (value: Compared) => (differs(value) ? 'text-danger-700' : '');

function Detail({ row, name, column, focus }: { row: CheckRow; name: string; column: CheckColumn; focus: boolean }) {
  const can = useCan();
  const ref = useRef<HTMLDivElement>(null);
  // Only after a press: the page itself opens with a difference and must not move by itself.
  useEffect(() => {
    if (!focus) return;
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focus]);
  const label = CHECK_COLUMNS.find(entry => entry.id === column)!.label;

  let body: ReactNode = null;
  const { day } = row;
  const stock = stockParts(row.stock);
  if (column === 'suppliers' && row.suppliers) {
    body = (
      <Compare
        head="Supplier"
        source="Supplier ki list mein"
        ledgerFirst
        rows={row.suppliers.differing.map((entry, index) => ({ key: entry.id, name: entry.name ?? `Supplier ${index + 1}`, value: entry }))}
        foot={row.suppliers}
        footName="Kul, sab suppliers"
      />
    );
  } else if (column === 'stock' && stock) {
    body = <Compare head="Stock, us din ka" source="Kaghazon mein" ledgerFirst rows={stock.map(({ id, name: part, value }) => ({ key: id, name: part, value }))} />;
  } else if (!day) {
    body = null;
  } else if (column === 'sales' && day.sales) {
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
  } else if (column === 'due_orders' && day.due_orders) {
    body = <TwoFigures head="Due orders ka paisa, din ke aakhir mein" rows={[['Due orders ki list mein', day.due_orders.source]]} value={day.due_orders} />;
  }
  return (
    <div ref={ref} tabIndex={-1} className="rounded-card outline-none focus-visible:outline-2 focus-visible:outline-focus">
      <Block heading={`${name}, ${label.toLowerCase()}`} id="checks-detail">
        {body}
      </Block>
    </div>
  );
}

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
interface CompareProps {
  head: string;
  source: string;
  rows: CompareRow[];
  foot?: Compared;
  footName?: string;
  /** Picture Checks2 has the ledger's figure first, picture Checks the counter's. */
  ledgerFirst?: boolean;
}
function Compare({ head, source, rows, foot, footName = 'Kul, sab naam', ledgerFirst = false }: CompareProps) {
  const cells = (value: Compared) => (
    <>
      <TableCell className={`${num} py-2.5!`}>{balanceText(ledgerFirst ? value.ledger : value.source)}</TableCell>
      <TableCell className={`${num} py-2.5!`}>{balanceText(ledgerFirst ? value.source : value.ledger)}</TableCell>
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
            <TableHeaderCell className="text-right">{ledgerFirst ? 'Hisaab mein' : source}</TableHeaderCell>
            <TableHeaderCell className="text-right">{ledgerFirst ? source : 'Hisaab mein'}</TableHeaderCell>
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
                {footName}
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

/* ---------- purchase and stock: papers without an entry, without a rate, written late (10.4b) ---------- */

/** The same words on screen and on paper; no rows: nothing is shown. */
interface Lines {
  heading: string;
  columns: string[];
  rows: { key: string; cells: string[]; to?: string }[];
  /** What to do, under the heading. */
  note?: string;
}
const paperLines = (events: readonly NamedPendingEvent[]): Lines => ({
  heading: 'Kharid ke kaghaz jo abhi nahi likhe gaye',
  columns: ['Kaghaz', 'Tareekh', 'Kyun nahi likha'],
  rows: events.map(event => ({ key: `${event.kind}:${event.source_id}:${event.step}`, cells: [eventName(event), shortDay(event.event_date), EVENT_REASONS[event.reason]] })),
});
const unratedLines = (list: readonly UnratedWastage[]): Lines => ({
  heading: 'Zaya maal jis ka rate nahi',
  columns: ['Item', 'Kaghaz', 'Tareekh', 'Kitna', 'Hisaab mein', 'Kya karein'],
  rows: list.flatMap(waste => waste.items.map((item, index) => ({ key: `${waste.number}:${index}`, cells: [item.name, waste.number, shortDay(waste.date), `${formatQuantity(item.quantity).text} ${unitLabel(item.unit)}`, waste.partly ? 'Baqi items likhe gaye' : 'Kuch nahi likha', 'Is ki kharid ka rate likhein'] }))),
});
const lateLines = (list: readonly LateEntry[]): Lines => ({
  heading: 'Kaghaz jo der se aaye',
  columns: ['Entry', 'Kaghaz', 'Kaghaz ki tareekh', 'Hisaab mein laga'],
  rows: list.map(entry => ({ key: entry.id, cells: [entry.number, entry.narration, shortDay(entry.event_date), shortDay(entry.entry_date)], to: `${ACCOUNTS_PATHS.entries}?open=${encodeURIComponent(entry.id)}` })),
});
/** Of a month closed before its late opening stock went to the Owner's capital (late-opening-stock-contract.md 6, 7). */
const openingLines = (list: readonly UnbookedOpening[]): Lines => ({
  heading: UNBOOKED_OPENING,
  columns: ['Item', 'Jagah', 'Din', 'Kitna'],
  rows: list.map((row, index) => ({ key: String(index), cells: [row.item_name, row.location_name, shortDay(row.date), `${formatQuantity(row.quantity).text} ${unitLabel(row.unit)}`] })),
  note: 'Owner yeh mahina dobara khol kar band kare, phir theek ho jayega.',
});

function LinesBlock({ id, lines }: { id: string; lines: Lines }) {
  if (lines.rows.length === 0) return null;
  return (
    <Block heading={lines.heading} id={id}>
      {lines.note ? <p className="px-4 pb-3 text-[13.5px] text-ink-secondary">{lines.note}</p> : null}
      <div className="overflow-x-auto">
        <table aria-labelledby={id} className="w-full min-w-[560px] text-left text-sm">
          <TableHead>
            <tr>
              {lines.columns.map(column => (
                <TableHeaderCell key={column}>{column}</TableHeaderCell>
              ))}
            </tr>
          </TableHead>
          <TableBody>
            {lines.rows.map(row => (
              <TableRow key={row.key}>
                <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
                  {row.to ? (
                    <Link to={row.to} className="underline underline-offset-2">
                      {row.cells[0]}
                    </Link>
                  ) : (
                    row.cells[0]
                  )}
                </th>
                {row.cells.slice(1).map((cell, index) => (
                  <TableCell key={index} className="py-2.5!">
                    {cell}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </table>
      </div>
    </Block>
  );
}

const closingRows = (value: NonNullable<Checks['closing_stock']>): [string, string][] => [
  ['Hisaab mein, stock ka khata', balanceText(value.ledger)],
  ['Mahina band karte waqt stock', balanceText(value.source)],
  ['Farq', balanceText(value.difference)],
  ['Stock value report (sirf maloomat)', balanceText(value.report_value)],
];
const closingHeading = (month: string) => `${monthName(`${month}-01`)} ke aakhir ka stock`;
/** S-9b, a locked month. The report beside it is no check: it also holds what was written after midnight for that day. */
function ClosingBlock({ month, value }: { month: string; value: NonNullable<Checks['closing_stock']> }) {
  return (
    <Block heading={closingHeading(month)} id="checks-closing">
      <table aria-labelledby="checks-closing" className="w-full text-left text-sm">
        <TableBody>
          {closingRows(value).map(([name, amount], index) => (
            <TableRow key={name} className={index === 2 ? 'bg-canvas-sunken font-bold' : ''}>
              <th scope="row" className={`w-[70%] px-4 py-2.5 text-left text-sm text-ink ${index === 2 ? 'font-bold' : 'font-semibold'}`}>
                {name}
              </th>
              <TableCell className={`${num} py-2.5!`}>
                <span className={index === 2 ? gapClass(value) : index === 3 ? 'text-ink-secondary' : ''}>{amount}</span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </table>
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

function printOf(checks: Checks, rows: readonly CheckRow[], running: Running, top: string) {
  const purchase = [paperLines(checks.pending_events), unratedLines(checks.unrated_wastage), lateLines(checks.late), openingLines(checks.unbooked_opening)].filter(lines => lines.rows.length > 0);
  return {
    title: 'Checks',
    lines: [monthName(`${checks.month}-01`), top, ...(unwritten(checks.pending, checks.pending_events) ? [`Abhi likhe nahi gaye: ${unwritten(checks.pending, checks.pending_events)}.`] : [])],
    tables: [
      {
        heading: 'Din ke hisab se',
        columns: [{ label: 'Din' }, { label: 'Entry' }, ...CHECK_COLUMNS.map(column => ({ label: column.label }))],
        rows: rows.map(row => [
          rowName(row, checks),
          row.day?.entry?.number ?? '',
          ...CHECK_COLUMNS.map((column, index) => {
            const missing = index < COUNTER_COLUMNS && noCounter(row);
            if (missing) return missing;
            const cell = cellView(row, column.id, running);
            const late = lateIn(row, column.id);
            return `${cell ? [cell.text, cell.note].filter(Boolean).join('; ') : NOT_COMPARED}${late > 0 ? ` (${late} der se)` : ''}`;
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
      ...purchase.map(lines => ({ heading: [lines.heading, lines.note].filter(Boolean).join('. '), columns: lines.columns.map(label => ({ label })), rows: lines.rows.map(row => row.cells) })),
      ...(checks.closing_stock ? [{ heading: closingHeading(checks.month), columns: [{ label: 'Kya' }, { label: 'Rs', right: true }], rows: closingRows(checks.closing_stock) }] : []),
      { heading: 'Poore hisaab ki jaanch', columns: [{ label: 'Kya' }, { label: 'Halat' }], rows: wholeRows(checks) },
    ],
  };
}
