import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, NoAccessState } from '../../../design-system/components';
import { DownloadIcon, PrinterIcon } from '../../../design-system/icons';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { isValidCalendarDate, karachiToday } from '../../../lib/format';
import { queryString } from '../../../lib/paging';
import { periodDays } from '../../stock/reports/periods';
import { useCsvDownload } from '../../stock/reports/shared';
import { listDays } from '../api';
import { describePosError } from '../messages';
import { ORDER_TYPE_LABELS, ORDER_TYPES, type OrderType } from '../order-types';
import { A4Print } from './DayReportPage';

/**
 * Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md): the parts the Z-report, Registers and Din ka pack
 * share: the permission gate, the range filter, the cards and tables of the approved design, Print / PDF and CSV.
 */
/** `withCost`: the report shows recipe costs too (Mahir 8.7): `item.cost.view` as well, never a kitchen login, as Food cost. */
export function ReportGate({ title, withCost = false, children }: { title: string; withCost?: boolean; children: ReactNode }) {
  const user = useCurrentUser();
  if (!can(user, 'pos.report.view') || (withCost && (!can(user, 'item.cost.view') || user.role === 'KITCHEN' || user.role === 'STATION'))) {
    return <NoAccessState title={`You don't have access to ${title}`} who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return children;
}

export const CARD = 'min-w-0 rounded-card border border-line bg-canvas px-[18px] py-4 shadow-card';
export const FIELD =
  'h-11 w-full rounded-control border border-line-strong bg-canvas px-2.5 text-[14px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-[150px] flex-1 flex-col gap-1 text-[12.5px] font-semibold text-ink-secondary sm:max-w-[200px]">
      {label}
      {children}
    </label>
  );
}
export function Choice({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  return (
    <Field label={label}>
      <select className={FIELD} value={value} onChange={event => onChange(event.target.value)}>
        {options.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

const COMPACT_FIELD = FIELD.replace('w-full', 'max-w-full');
/** A list without a visible label (Mahir 9.3): the label is for the screen reader. */
export function CompactChoice({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  return (
    <select aria-label={label} className={COMPACT_FIELD} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(option => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

// --- The range of business days ------------------------------------------------------------------------------

export const MAX_RANGE_DAYS = 31;
const PERIOD_OPTIONS = [
  { value: 'CUSTOM', label: 'Khud chunein' },
  { value: 'TODAY', label: 'Aaj (ab tak)' },
  { value: 'YESTERDAY', label: 'Kal' },
  { value: 'THIS_WEEK', label: 'Is hafte' },
  { value: 'THIS_MONTH', label: 'Is mahine' },
] as const;
export type RangePeriod = (typeof PERIOD_OPTIONS)[number]['value'];

/**
 * The date of the open (else the newest) business day: after midnight the open day is still "aaj". Null while it is
 * read; the calendar day when there is no business day or it cannot be read.
 */
export function useBusinessToday(): string | null {
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => {
    let ignore = false;
    listDays({ limit: 1 }).then(
      page => {
        if (!ignore) setToday(page.rows[0]?.business_date ?? karachiToday());
      },
      () => {
        if (!ignore) setToday(karachiToday());
      },
    );
    return () => {
      ignore = true;
    };
  }, []);
  return today;
}

export interface DayRange {
  /** Null while the business day is read, or when the range is wrong. */
  days: { from: string; to: string } | null;
  error: string | undefined;
  fields: ReactNode;
  /** The last day as it stands in its field, for a report of one day (Mahir 8.4); null while the business day is read. */
  day: string | null;
  /** Makes the range this one day. */
  pickDay: (date: string) => void;
}

interface DayRangeOptions {
  maxDays?: number;
  initial?: RangePeriod;
  /** Mahir 9.3: one unlabelled list (the days only for "Khud chunein"), with that design's words. */
  compact?: Partial<Record<RangePeriod, string>>;
}

/** `start`: the period the page opens with, the days a link asked for, or the options of a page with its own limits (Mahir 9.3). */
export function useDayRange(start: RangePeriod | { from: string; to: string } | DayRangeOptions = 'TODAY'): DayRange {
  const today = useBusinessToday();
  const asked = typeof start === 'object' && 'from' in start ? start : null;
  const options: DayRangeOptions = typeof start === 'string' ? { initial: start } : 'from' in start ? {} : start;
  const { maxDays = MAX_RANGE_DAYS, initial = 'TODAY', compact } = options;
  const [period, setPeriod] = useState<RangePeriod>(asked ? 'CUSTOM' : initial);
  const [custom, setCustom] = useState(asked ?? { from: '', to: '' });
  const chosen = period === 'CUSTOM' ? custom : today === null ? null : periodDays(period, today);
  const from = chosen?.from ?? '';
  const to = chosen?.to ?? '';
  let error: string | undefined;
  if (chosen && period === 'CUSTOM') {
    if (!isValidCalendarDate(from) || !isValidCalendarDate(to)) error = 'Dono din chunein.';
    else if (from > to) error = 'Pehla din aakhri din ke baad nahi ho sakta.';
    else if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= maxDays) error = `Zyada se zyada ${maxDays} din.`;
  }
  const ready = chosen !== null && error === undefined;
  const days = useMemo(() => (ready ? { from, to } : null), [ready, from, to]);
  const edit = (part: 'from' | 'to', value: string) => {
    setCustom({ from, to, [part]: value });
    setPeriod('CUSTOM');
  };
  const choose = (value: string) => {
    if (value === 'CUSTOM') setCustom({ from, to });
    setPeriod(value as RangePeriod);
  };
  const day = chosen ? to : null;
  const pickDay = (date: string) => {
    setCustom({ from: date, to: date });
    setPeriod('CUSTOM');
  };
  if (compact) {
    return {
      days,
      error,
      day,
      pickDay,
      fields: (
        <>
          <CompactChoice label="Muddat" value={period} options={PERIOD_OPTIONS.map(option => ({ ...option, label: compact[option.value] ?? option.label }))} onChange={choose} />
          {period === 'CUSTOM' ? (
            <>
              <input type="date" aria-label="Din se" className={COMPACT_FIELD} value={from} onChange={event => edit('from', event.target.value)} />
              <input type="date" aria-label="Din tak" className={COMPACT_FIELD} value={to} onChange={event => edit('to', event.target.value)} />
            </>
          ) : null}
        </>
      ),
    };
  }
  return {
    days,
    error,
    day,
    pickDay,
    fields: (
      <>
        <Choice label="Muddat" value={period} options={PERIOD_OPTIONS.map(option => ({ ...option }))} onChange={choose} />
        <Field label="Din se">
          <input type="date" className={FIELD} value={from} onChange={event => edit('from', event.target.value)} />
        </Field>
        <Field label="Din tak">
          <input type="date" className={FIELD} value={to} onChange={event => edit('to', event.target.value)} />
        </Field>
      </>
    ),
  };
}

export function FilterBar({ children, error }: { children: ReactNode; error?: string | undefined }) {
  return (
    <section aria-label="Filters" className={`${CARD} flex flex-wrap items-end gap-3`}>
      {children}
      {error ? (
        <p role="alert" className="w-full text-[13px] font-medium text-danger-700">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Mahir 8.3: the address follows the filters the reader changes, so that a reload and Back show what was on the screen.
 * Call the returned function on every change; until then the address stays as it was opened (a bookmark of "Aaj" stays
 * "Aaj"). The history entry is replaced in place, with its state, so the page is not started afresh.
 */
export function useFilterAddress(filters: Record<string, string | undefined> | null): () => void {
  const changed = useRef(false);
  const query = filters ? queryString(filters) : null;
  useEffect(() => {
    if (changed.current && query !== null) window.history.replaceState(window.history.state, '', `${window.location.pathname}${query}`);
  }, [query]);
  return useCallback(() => {
    changed.current = true;
  }, []);
}

/** The filters of a report with a choice of view above them, as in the designs of 8.2 and 8.3; `tabs`: the views stand above the card, as in the design of 8.6. */
export function ViewFilters<V extends string>({ label, view, options, onView, onChange, error, tabs = false, children }: {
  label: string;
  view: V;
  options: readonly { value: V; label: string }[];
  onView: (view: V) => void;
  /** Any change of the view or of a filter. */
  onChange: () => void;
  error: string | undefined;
  tabs?: boolean;
  children: ReactNode;
}) {
  const fields = (
    <>
      <div className="flex flex-wrap items-end gap-3">{children}</div>
      {error ? (
        <p role="alert" className="text-[13px] font-medium text-danger-700">
          {error}
        </p>
      ) : null}
    </>
  );
  return (
    <section aria-label="Filters" className={tabs ? 'flex flex-col gap-4' : `${CARD} flex flex-col gap-3.5`} onChange={onChange}>
      <div role="group" aria-label={label} className={`flex flex-wrap items-center ${tabs ? 'gap-2' : 'gap-1.5'}`}>
        {tabs ? null : <span className="pr-2 font-bold">{label}:</span>}
        {options.map(option => (
          <button
            key={option.value}
            type="button"
            aria-pressed={view === option.value}
            onClick={() => {
              onChange();
              onView(option.value);
            }}
            className={`h-11 rounded-control px-[18px] font-bold outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${view === option.value ? 'bg-primary-600 text-white' : 'border border-line bg-canvas-muted text-ink-secondary hover:bg-canvas-hover'}`}
          >
            {option.label}
          </button>
        ))}
      </div>
      {tabs ? <div className={`${CARD} flex flex-col gap-3.5`}>{fields}</div> : fields}
    </section>
  );
}

// --- Loading -------------------------------------------------------------------------------------------------

export type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; report: T };

/** The report of `key` (null: nothing to read yet); an answer for an older key is dropped. */
export function useReport<T>(key: string | null, read: () => Promise<T>): { load: Load<T>; retry: () => void } {
  const [answer, setAnswer] = useState<{ key: string; load: Load<T> } | null>(null);
  const [token, setToken] = useState(0);
  useEffect(() => {
    if (key === null) return undefined;
    let ignore = false;
    read().then(
      report => {
        if (!ignore) setAnswer({ key, load: { status: 'live', report } });
      },
      (error: unknown) => {
        if (!ignore) setAnswer({ key, load: { status: 'error', message: describePosError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
    // `key` names everything `read` depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, token]);
  return {
    load: answer && answer.key === key ? answer.load : { status: 'loading' },
    retry: () => {
      setAnswer(null);
      setToken(value => value + 1);
    },
  };
}

// --- Page header with Print / PDF and CSV ---------------------------------------------------------------------

interface ReportHeaderProps {
  title: string;
  about: ReactNode;
  disabled: boolean;
  download: () => Promise<{ blob: Blob; filename: string }>;
  printLabel?: string;
  /** The printed page under its heading. */
  print: { about: string; body: ReactNode };
  lead?: ReactNode;
}
export function ReportHeader({ title, about, disabled, download, printLabel = 'Print / PDF', print, lead }: ReportHeaderProps) {
  const { downloading, exportCsv } = useCsvDownload(download, describePosError);
  const [printing, setPrinting] = useState(false);
  const donePrinting = useCallback(() => setPrinting(false), []);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-[24px] leading-tight font-extrabold text-ink">{title}</h2>
        <p className="mt-1 text-[14px] text-ink-secondary">{about}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {lead}
        <Button variant="secondary" onClick={() => setPrinting(true)} disabled={disabled}>
          <PrinterIcon className="h-4 w-4" /> {printLabel}
        </Button>
        <Button variant="secondary" onClick={() => void exportCsv()} loading={downloading} disabled={disabled}>
          <DownloadIcon className="h-4 w-4" /> CSV (Excel)
        </Button>
      </div>
      {printing ? (
        <A4Print onDone={donePrinting}>
          <h1 style={{ fontSize: '18px', fontWeight: 800 }}>{title}</h1>
          <p style={{ fontSize: '11px', marginBottom: '8px', overflowWrap: 'anywhere' }}>{print.about}</p>
          <div className="flex flex-col gap-3">{print.body}</div>
        </A4Print>
      ) : null}
    </div>
  );
}

// --- Cards and tables ----------------------------------------------------------------------------------------

export function Kpi({ label, value, tone, children }: { label: string; value: string; tone?: 'bad' | undefined; children?: ReactNode }) {
  return (
    <div className={CARD} data-testid={`kpi-${label}`}>
      <div className="font-semibold text-ink-secondary">{label}</div>
      <div className={`text-[26px] leading-snug font-extrabold [overflow-wrap:anywhere] print:text-[14px] ${tone === 'bad' ? 'text-danger-700' : 'text-ink'}`}>{value}</div>
      {children}
    </div>
  );
}
export const KpiGrid = ({ children }: { children: ReactNode }) => (
  <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3 text-[14px] print:grid-cols-4 print:text-[10px]">{children}</div>
);

export interface SheetColumn<T> {
  label: string;
  numeric?: boolean;
  width?: string;
  /** Extra classes of a row's cell, e.g. its colour. */
  cellClass?: (row: T) => string;
  render: (row: T) => ReactNode;
}
/** A table of the design: the first column names the row, the total row is tinted. Wide ones scroll inside their card on a phone. */
export function Sheet<T>({ label, columns, rows, rowKey, total, minWidth = '', printClass = '', onRow, isSubtotal, isSelected }: {
  label: string;
  columns: SheetColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  total?: ReactNode[] | undefined;
  /** A Tailwind min-width class for a wide table; never on paper. */
  minWidth?: string;
  /** Extra print classes, for a table with more columns than A4 holds at the usual size. */
  printClass?: string;
  /** A tap anywhere on a row; the row also holds a link for the keyboard. */
  onRow?: ((row: T) => void) | undefined;
  /** A subtotal row: tinted and bold. */
  isSubtotal?: (row: T) => boolean;
  /** The row open beside the table (Mahir 9.1). */
  isSelected?: ((row: T) => boolean) | undefined;
}) {
  const align = (column: SheetColumn<T>) => (column.numeric ? 'text-right' : 'text-left');
  const cellOf = (row: T) => `border-b border-line px-2 py-[9px] print:px-1 print:py-[3px] ${isSubtotal?.(row) ? 'bg-canvas-muted font-extrabold' : 'font-medium'}`;
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className={`w-full border-separate border-spacing-0 text-[14px] tabular-nums text-ink print:min-w-0 ${printClass || 'print:text-[9.5px]'} ${minWidth}`} aria-label={label}>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={index} scope="col" style={{ width: column.width }} className={`border-b border-line bg-canvas-sunken px-2 py-[9px] align-bottom text-[12.5px] font-bold text-ink-secondary print:px-1 print:py-[3px] print:text-[9px] ${align(column)}`}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={rowKey(row)} className={isSelected?.(row) ? 'cursor-pointer bg-info-50' : onRow ? 'cursor-pointer hover:bg-canvas-hover' : undefined} onClick={onRow ? () => onRow(row) : undefined}>
              {columns.map((column, index) =>
                index === 0 ? (
                  <th key={index} scope="row" className={`${cellOf(row)} text-left`}>
                    {column.render(row)}
                  </th>
                ) : (
                  <td key={index} className={`${cellOf(row)} ${align(column)} ${column.cellClass?.(row) ?? ''}`}>
                    {column.render(row)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
        {total ? (
          <tfoot>
            <tr className="bg-info-50 font-extrabold">
              {columns.map((column, index) =>
                index === 0 ? (
                  <th key={index} scope="row" className="px-2 py-[9px] text-left font-extrabold print:px-1 print:py-[3px]">
                    {total[index]}
                  </th>
                ) : (
                  <td key={index} className={`px-2 py-[9px] print:px-1 print:py-[3px] ${align(column)}`}>
                    {total[index]}
                  </td>
                ),
              )}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
/** `long`: on paper it starts right after what is above it and runs over the pages (a table longer than a page), with its total once, at its end. `aside`: figures beside the title. */
export function Card({ title, aside, long = false, children }: { title: string; aside?: string; long?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title} className={`${CARD} print:p-2 ${long ? 'print:[&_tfoot]:table-row-group' : ''}`} style={long ? { breakInside: 'auto' } : undefined}>
      {aside ? (
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="text-[16px] font-extrabold text-ink print:text-[12px]">{title}</h3>
          <span className="font-semibold text-ink-secondary print:text-[9.5px]">{aside}</span>
        </div>
      ) : (
        <h3 className="mb-2.5 text-[16px] font-extrabold text-ink print:mb-1 print:text-[12px]">{title}</h3>
      )}
      {children}
    </section>
  );
}
export const Note = ({ children, testId }: { children: ReactNode; testId?: string }) => (
  <p className="mt-2.5 text-[14px] leading-normal text-ink-secondary print:mt-1 print:text-[9.5px]" data-testid={testId}>
    {children}
  </p>
);
/** The order type filter of the Sale report and Bill wise (Mahir 8.2). */
export const OrderTypeChoice = ({ value, onChange }: { value: OrderType | ''; onChange: (value: OrderType | '') => void }) => (
  <Choice
    label="Order type"
    value={value}
    options={[{ value: '', label: 'Sab' }, ...ORDER_TYPES.map(type => ({ value: type, label: ORDER_TYPE_LABELS[type] }))]}
    onChange={next => onChange(next as OrderType | '')}
  />
);
/** The order type a link asked for ("" for none, or one that does not exist). */
export const orderTypeOf = (text: string | null): OrderType | '' => ORDER_TYPES.find(type => type === text) ?? '';
/** A difference: short in red, with its sign. */
export const Signed = ({ value, text }: { value: string | null; text: string }) => (
  <span className={value?.startsWith('-') ? 'font-extrabold text-danger-700' : ''}>{text}</span>
);
