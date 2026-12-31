import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore } from '../../../design-system/components';
import { usePagedList } from '../../../lib/paging';
import { listCrmMonthCustomers } from '../api';
import { LevelBadge } from '../customer-labels';
import { CATEGORY } from '../feedback/labels';
import { describePosError } from '../messages';
import { amount, count, dayMonth, monthText } from '../reports/sales-format';
import { Sheet, type Load, type SheetColumn } from '../reports/sales-parts';
import type { CallsReport, CrmCustomer, CrmMonth, CrmMonthCustomer, CrmTopRow, CrmWeek, FeedbackReport, ListCounts, ListsReport, MonthGroup, ReturningReport, TopReport } from './crm-report-types';
import { lastOrderText } from './CustomerFilters';
import { customerPath } from './CustomersPage';
import { ANSWER_TEXT } from './follow-up-labels';

/** CRM-5 (docs/engineering/crm-5-reports-contract.md 2; designs docs/design/crm/Crm5*.dc.html): the bodies of the five reports. */
const CARD = 'min-w-0 overflow-hidden rounded-card border border-line bg-canvas shadow-card';
function Panel({ title, about, children }: { title: string; about?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={CARD}>
      {about === undefined ? null : (
        <div className="px-3 pt-3 pb-2">
          <h3 className="text-[16px] font-bold text-ink">{title}</h3>
          <p className="text-[13px] text-ink-secondary">{about}</p>
        </div>
      )}
      {children}
    </section>
  );
}
const Note = ({ children }: { children: ReactNode }) => <p className="border-t border-line px-3 py-2.5 text-[13px] text-ink-secondary">{children}</p>;
const Under = ({ children }: { children: ReactNode }) => <span className="block text-[13px] text-ink-secondary">{children}</span>;

export function Loaded<T>({ load, retry, children }: { load: Load<T>; retry: () => void; children: (report: T) => ReactNode }) {
  if (load.status === 'loading') return <div className={CARD}><LoadingState label="Report ban rahi hai…" rows={5} /></div>;
  if (load.status === 'error') return <div className={CARD}><ErrorState title="Report nahi ban saki" message={load.message} onRetry={retry} /></div>;
  return children(load.report);
}

/** `backTo`: the page's own address keeps the report, so "back" from the customer shows it again. */
export function CustomerName({ customer }: { customer: Pick<CrmCustomer, 'id' | 'name' | 'phone'> & Partial<CrmCustomer> }) {
  return (
    <>
      <span className="flex flex-wrap items-center gap-2">
        <Link to={customerPath(customer.id)} state={{ fromList: true, backTo: 'CRM reports' }} className="font-bold break-words text-ink hover:underline">{customer.name}</Link>
        {customer.active === false ? <Badge>Band</Badge> : null}
        {customer.blacklisted ? <Badge tone="danger">Blacklist</Badge> : null}
      </span>
      <Under>{customer.phone}</Under>
    </>
  );
}

/* ---------- 1: new, returned, lost ---------- */

export interface MonthChoice { month: string; group: MonthGroup }
const GROUP_TEXT: Record<MonthGroup, string> = { NEW: 'Naye', RETURNED: 'Wapas aaye', LOST: 'Kho gaye' };

export function ReturningBody({ report, phone, chosen, onChoose }: { report: ReturningReport; phone: boolean; chosen: MonthChoice | null; onChoose: (choice: MonthChoice) => void }) {
  const figure = (row: CrmMonth, group: MonthGroup, value: number) => (value === 0 ? '0' : (
    <button
      type="button" aria-pressed={chosen?.month === row.month && chosen.group === group} aria-label={`${GROUP_TEXT[group]}, ${monthText(row.month)}: ${count(value)}`}
      onClick={() => onChoose({ month: row.month, group })}
      className={`-my-2 inline-flex min-h-11 min-w-11 items-center font-bold text-info-700 underline outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${phone ? '' : 'justify-end'}`}
    >
      {count(value)}
    </button>
  ));
  const share = (row: CrmMonth) => (row.total === 0 ? null : Math.round((row.returned / row.total) * 100));
  return (
    <Panel title="Naye aur wapas">
      {phone ? (
        <ul aria-label="Mahine" className="flex flex-col divide-y divide-line">
          {[...report.months].reverse().map(row => (
            <li key={row.month} className="flex flex-col gap-2 p-3">
              <strong className="text-[16px]">{monthText(row.month)}{row.running ? <span className="font-normal text-ink-secondary"> · chal raha hai</span> : null}</strong>
              <dl className="grid grid-cols-4 gap-2 text-[17px]">
                {([['Naye', figure(row, 'NEW', row.new)], ['Wapas', figure(row, 'RETURNED', row.returned)], ['Kul', count(row.total)], ['Kho gaye', figure(row, 'LOST', row.lost)]] as const).map(([label, value]) => (
                  <div key={label}><dt className="text-[13px] text-ink-secondary">{label}</dt><dd>{value}</dd></div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <Sheet<CrmMonth>
          label="Naye aur wapas" minWidth="min-w-[760px]" rows={report.months} rowKey={row => row.month}
          columns={[
            { label: 'Mahina', width: '16%', render: row => <>{monthText(row.month)}{row.running ? <Under>mahina chal raha hai</Under> : null}</> },
            { label: 'Naye', width: '12%', numeric: true, render: row => figure(row, 'NEW', row.new) },
            { label: 'Wapas aaye', width: '14%', numeric: true, render: row => figure(row, 'RETURNED', row.returned) },
            { label: 'Kul order karne wale', width: '18%', numeric: true, render: row => count(row.total) },
            { label: `Kho gaye (${report.lost_days} din)`, width: '16%', numeric: true, render: row => figure(row, 'LOST', row.lost) },
            { label: 'Kul mein wapas aane wale', width: '24%', render: row => {
              const part = share(row);
              return part === null ? '—' : (
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className="h-2.5 flex-1 overflow-hidden rounded bg-canvas-sunken"><span className="block h-full rounded bg-primary-600" style={{ width: `${part}%` }} /></span>
                  <span className="w-11 text-right">{part}%</span>
                </span>
              );
            } },
          ]}
        />
      )}
      <Note>
        <strong>Naye:</strong> pehla order is mahine. <strong>Wapas aaye:</strong> pehle bhi order kiya tha. <strong>Kho gaye:</strong> is mahine un ke aakhri order ko {report.lost_days} din poore hue; baad mein wapas aa
        jayein to bhi us mahine ki ginti nahi badalti. Hamesha poore mahine ginte hain. Adad dabane se un customers ki list khulti hai.
      </Note>
    </Panel>
  );
}

const CUSTOMERS_PAGE = 50;
/** The customers behind a number (`total`) of report 1. `token` reads them again after a call was made. On a phone the button comes right after the name. */
export function MonthCustomers({ choice, total, phone, token, onCall }: { choice: MonthChoice; total: number | undefined; phone: boolean; token: number; onCall: (customer: CrmMonthCustomer) => void }) {
  const { state, loadMore, retry } = usePagedList<CrmMonthCustomer>(`${choice.month}-${choice.group}-${token}`, cursor => listCrmMonthCustomers({ ...choice, limit: CUSTOMERS_PAGE, cursor }), describePosError);
  const title = `${GROUP_TEXT[choice.group]}, ${monthText(choice.month)}`;
  const action: SheetColumn<CrmMonthCustomer> = { label: '', width: '22%', render: row => (row.follow_up.no_contact ? <Badge tone="danger">Rabta na karein</Badge>
    : row.follow_up.open ? <Badge tone="info">Call pehle se baqi hai</Badge>
    : row.active ? <Button size="sm" variant="secondary" aria-label={`Call banayein: ${row.name}`} onClick={() => onCall(row)}>Call banayein</Button> : null) };
  return (
    <Panel title={title} about={`${total === undefined ? '' : `${count(total)} customers · `}Aakhri order aur orders aaj tak ke hain.`}>
      {state.status === 'loading' ? <LoadingState label="Customers aa rahe hain…" rows={4} />
        : state.status === 'error' ? <ErrorState title="Customers nahi aa sake" message={state.message} onRetry={retry} />
        : (
          <>
            <Sheet<CrmMonthCustomer>
              label={title} minWidth="min-w-[640px]" rows={state.rows} rowKey={row => row.id}
              columns={[
                { label: 'Customer', width: phone ? '30%' : '34%', render: row => <CustomerName customer={row} /> },
                ...(phone ? [action] : []),
                { label: 'Level', width: '14%', render: row => (row.level ? <LevelBadge level={row.level} /> : '—') },
                { label: 'Aakhri order', width: '18%', render: row => (row.last_order_at ? lastOrderText(row.last_order_at) : '—') },
                { label: 'Orders', width: '12%', numeric: true, render: row => count(row.order_count) },
                ...(phone ? [] : [action]),
              ]}
            />
            {state.nextCursor ? <LoadMore noun="customers" state={state.more} onLoadMore={loadMore} /> : null}
          </>
        )}
    </Panel>
  );
}

/* ---------- 2: top customers ---------- */

/** On a phone the figures come right after the name, the level last. */
export function TopBody({ report, seesSpend, phone }: { report: TopReport; seesSpend: boolean; phone: boolean }) {
  if (report.rows.length === 0) return <div className={CARD}><EmptyState title="Is muddat mein kisi customer ka order nahi" message="Koi aur muddat chunein." /></div>;
  const level: SheetColumn<CrmTopRow> = { label: 'Level', width: '14%', render: row => (row.level ? <LevelBadge level={row.level} /> : '—') };
  const orders: SheetColumn<CrmTopRow> = { label: 'Orders', width: '11%', numeric: true, render: row => count(row.order_count) };
  const columns: SheetColumn<CrmTopRow>[] = [
    { label: '#', width: '6%', render: row => report.rows.indexOf(row) + 1 },
    { label: 'Customer', width: '28%', render: row => <CustomerName customer={row} /> },
    ...(phone ? [] : [level]),
    ...(phone ? [] : [orders]),
    ...(seesSpend ? [
      { label: 'Khareedari (Rs)', width: '15%', numeric: true, render: (row: CrmTopRow) => amount(row.spend) },
      ...(phone ? [orders] : []),
      { label: 'Ausat bill (Rs)', width: '14%', numeric: true, render: (row: CrmTopRow) => (row.average ? amount(row.average) : '—') },
    ] : phone ? [orders] : []),
    { label: 'Aakhri order', width: '12%', render: row => (row.last_order_at ? lastOrderText(row.last_order_at) : '—') },
    ...(phone ? [level] : []),
  ];
  return (
    <Panel title="Zyada khareedne wale">
      <Sheet<CrmTopRow> label="Zyada khareedne wale" minWidth={phone ? 'min-w-[640px]' : 'min-w-[760px]'} rows={report.rows} rowKey={row => row.id} columns={columns} />
      <Note>{seesSpend ? 'Khareedari = ada hue bill, wapsi (refund) nikal kar. ' : ''}Upar ke 100 customers. Orders is muddat ke hain, aakhri order aaj tak ka.</Note>
    </Panel>
  );
}

/* ---------- 3: follow-up calls ---------- */

export function CallsBody({ report: { answers, people, total } }: { report: CallsReport }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Panel title="Jawab ke hisaab se" about="Har likha hua jawab ek dafa">
          <Sheet<CallsReport['answers'][number]>
            label="Jawab ke hisaab se" rows={answers} rowKey={row => row.answer}
            columns={[
              { label: 'Jawab', width: '46%', render: row => ANSWER_TEXT[row.answer].label },
              { label: 'Kitne', width: '22%', numeric: true, render: row => count(row.count) },
              { label: '7 din mein order', width: '32%', numeric: true, render: row => count(row.ordered) },
            ]}
            total={['Kul', count(total.count), count(total.ordered)]}
          />
        </Panel>
        <Panel title="Kis ne ki" about="Jis ne jawab likha">
          {people.length === 0 ? <EmptyState title="Is muddat mein koi jawab nahi likha gaya" message="Koi aur muddat chunein." /> : (
            <Sheet<CallsReport['people'][number]>
              label="Kis ne ki" minWidth="min-w-[460px]" rows={people} rowKey={row => row.id}
              columns={[
                { label: 'Naam', width: '26%', render: row => <span className="break-words">{row.name}</span> },
                { label: 'Kitne', width: '14%', numeric: true, render: row => count(row.count) },
                { label: 'Baat hui', width: '16%', numeric: true, render: row => count(row.talked) },
                { label: 'Nahi uthaya', width: '20%', numeric: true, render: row => count(row.no_answer) },
                { label: '7 din mein order', width: '24%', numeric: true, render: row => count(row.ordered) },
              ]}
              total={['Kul', count(total.count), count(total.talked), count(total.no_answer), count(total.ordered)]}
            />
          )}
        </Panel>
      </div>
      <p className={`${CARD} px-3 py-2.5 text-[13px] text-ink-secondary`}>
        <strong>7 din mein order:</strong> jawab ke baad 7 din ke andar customer ne order kiya. Do dafa call hui ho to order sirf aakhri call ke saath ginta hai. Yeh andaza hai, saboot nahi ke order call ki wajah se aaya.
        Pichle 7 din ki calls ka adad abhi barh sakta hai.
      </p>
    </div>
  );
}

/* ---------- 4: complaints and reviews ---------- */

/** "45 minute", "3 ghante", "2 din". */
export function timeText(minutes: number | null): string {
  if (minutes === null) return '—';
  if (minutes < 60) return `${minutes} minute`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} ${hours === 1 ? 'ghanta' : 'ghante'}` : `${count(Math.round(minutes / 1440))} din`;
}

export function FeedbackBody({ report: { complaints, reviews } }: { report: FeedbackReport }) {
  if (!complaints && !reviews) return <div className={CARD}><EmptyState title="Aap ko shikayat aur reviews dekhne ka haq nahi" /></div>;
  type Row = NonNullable<FeedbackReport['complaints']>['categories'][number];
  return (
    <div className="flex flex-col gap-4">
      {reviews ? (
        <div className="grid gap-4 sm:grid-cols-3">
          {([['Khana', reviews.food], ['Delivery', reviews.delivery], ['Staff', reviews.staff]] as const).map(([label, stars]) => (
            <div key={label} role="group" aria-label={label} className={`${CARD} px-3.5 py-3`}>
              <div className="text-[13px] text-ink-secondary">{label}</div>
              <div className="text-[22px] font-bold">{stars.average ?? '—'}{stars.average === null ? null : <span className="text-[13px] font-normal text-ink-secondary"> / 5</span>}</div>
              <div className="text-[13px] text-ink-secondary">{count(stars.count)} reviews</div>
            </div>
          ))}
        </div>
      ) : null}
      {complaints ? (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Panel title="Shikayat" about="Is muddat mein aayi hui, cancel wali nahi">
            {complaints.categories.length === 0 ? <EmptyState title="Is muddat mein koi shikayat nahi" /> : (
              <Sheet<Row>
                label="Shikayat" minWidth="min-w-[520px]" rows={complaints.categories} rowKey={row => row.category}
                columns={[
                  { label: 'Qisam', width: '34%', render: row => CATEGORY[row.category] },
                  { label: 'Aayi', width: '12%', numeric: true, render: row => count(row.count) },
                  { label: 'Hal hui', width: '14%', numeric: true, render: row => count(row.solved) },
                  { label: 'Baqi', width: '12%', numeric: true, render: row => count(row.open) },
                  { label: 'Hal hone ka ausat waqt', width: '28%', numeric: true, render: row => timeText(row.minutes) },
                ]}
                total={['Kul', count(complaints.total.count), count(complaints.total.solved), count(complaints.total.open), timeText(complaints.total.minutes)]}
              />
            )}
          </Panel>
          <Panel title="Bar bar shikayat karne wale" about="Is muddat mein 2 ya zyada">
            {complaints.repeated.length === 0 ? <EmptyState title="Koi nahi" /> : (
              <Sheet<NonNullable<FeedbackReport['complaints']>['repeated'][number]>
                label="Bar bar shikayat karne wale" rows={complaints.repeated} rowKey={row => row.id}
                columns={[
                  { label: 'Customer', width: '50%', render: row => <CustomerName customer={row} /> },
                  { label: 'Shikayat', width: '22%', numeric: true, render: row => count(row.count) },
                  { label: 'Aakhri', width: '28%', render: row => dayMonth(row.last_at) },
                ]}
              />
            )}
          </Panel>
        </div>
      ) : null}
    </div>
  );
}

/* ---------- 5: the lists over time ---------- */

export type ListPart = keyof ListCounts;
export const LIST_PARTS: readonly ListPart[] = ['regular', 'new', 'not_seen', 'lost'];
const partText = (part: ListPart, limits: ListsReport['limits']) =>
  ({ new: 'Naye', regular: 'Rozana wale', not_seen: `${limits.crm_not_seen_days} din se nahi aaye`, lost: `${limits.crm_lost_days} din se nahi aaye` })[part];
const weekText = (day: string) => dayMonth(`${day}T07:00:00.000Z`);

/** More new and regular customers are good, more who stay away are not. */
function Change({ value, part }: { value: number; part: ListPart }) {
  const good = value > 0 === (part === 'new' || part === 'regular');
  return (
    <span className={`inline-block w-11 text-[13px] ${value === 0 ? 'text-ink-secondary' : good ? 'text-success-700' : 'text-danger-700'}`}>
      {value > 0 ? '+' : value < 0 ? '−' : ''}{count(Math.abs(value))}
    </span>
  );
}

const BAR_HEIGHT = 120;
/** Where the weeks do not fit, the last ones show first. */
const showNewest = (chart: HTMLElement | null) => { if (chart) chart.scrollLeft = chart.scrollWidth; };
export function ListsBody({ report: { weeks, limits }, part, onPart }: { report: ListsReport; part: ListPart; onPart: (part: ListPart) => void }) {
  if (weeks.length === 0) return <div className={CARD}><EmptyState title="Is muddat mein koi hafta poora nahi hua" message="Hafta Itwar ki raat ko khatam hota hai. Lambi muddat chunein." /></div>;
  const highest = Math.max(1, ...weeks.map(week => week[part]));
  const name = partText(part, limits);
  return (
    <div className="flex flex-col gap-4">
      <Panel title={name}>
        <div className="flex flex-wrap items-center justify-between gap-2 p-3">
          <h3 className="text-[16px] font-bold">{name}</h3>
          <select aria-label="Kaunsi list" value={part} onChange={event => onPart(event.target.value as ListPart)} className="h-11 max-w-full rounded-control border border-line-strong bg-canvas px-2.5 text-[14px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100">
            {LIST_PARTS.map(code => <option key={code} value={code}>{partText(code, limits)}</option>)}
          </select>
        </div>
        {/* Every figure is in the table below. */}
        <div role="img" aria-label={`${name}, har hafte: ${weekText(weeks.at(-1)!.day)} ko ${weeks.at(-1)![part]}, ${weekText(weeks[0]!.day)} ko ${weeks[0]![part]}`} className="overflow-x-auto px-3 pb-3" ref={showNewest}>
          <div className="flex items-end gap-1.5" style={{ minWidth: weeks.length * 46 }}>
            {[...weeks].reverse().map(week => (
              <div key={week.day} className="min-w-0 flex-1 text-center">
                <div className="text-[13px] font-bold">{count(week[part])}</div>
                <div className="mx-auto mt-1 max-w-16 rounded-t bg-primary-600" style={{ height: Math.round((week[part] / highest) * BAR_HEIGHT) }} />
                <div className="border-t border-line-strong pt-1.5 text-[12px] whitespace-nowrap text-ink-secondary">{weekText(week.day)}</div>
              </div>
            ))}
          </div>
        </div>
      </Panel>
      <Panel title="Har hafta">
        <Sheet<CrmWeek>
          label="Har hafta" minWidth="min-w-[680px]" rows={weeks} rowKey={row => row.day}
          columns={[
            { label: 'Hafta khatam (Itwar)', width: '24%', render: row => weekText(row.day) },
            ...(['new', 'regular', 'not_seen', 'lost'] as const).map((code): SheetColumn<CrmWeek> => (
              { label: partText(code, limits), width: '19%', numeric: true, render: row => <>{count(row[code])} <Change value={row.change[code]} part={code} /></> })),
          ]}
        />
        <Note>
          Har Itwar ki raat ko list mein kitne log thay, aur pichle hafte se farq. Hisaab aaj ki CRM hadon se hota hai, jo POS setup mein Customer lists par badalti hain (naye: {limits.crm_new_days} din mein pehla order; Rozana wale: {limits.crm_regular_days} din mein{' '}
          {limits.crm_regular_orders}+ orders): had badlein to purane hafte bhi nayi had se bante hain.
        </Note>
      </Panel>
    </div>
  );
}
