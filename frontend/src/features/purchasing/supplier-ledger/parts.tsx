import { useCallback, useState, type ReactNode } from 'react';
import { Badge, Button } from '../../../design-system/components';
import { CircleAlertIcon, DownloadIcon, PrinterIcon } from '../../../design-system/icons';
import { formatDateTime } from '../../../lib/format';
import { A4Print } from '../../pos/reports/DayReportPage';
import { useCsvDownload } from './hooks';
import { STATE_CHIP } from './messages';
import type { PaymentState } from './types';

/** A cell's main text with a small line under it (picture: every table). */
export function TwoLine({ main, sub, wrap = false }: { main: ReactNode; sub?: ReactNode; wrap?: boolean }) {
  const fit = wrap ? 'whitespace-normal break-words' : 'truncate';
  return (
    <span className="flex min-w-0 flex-col gap-0.5 py-1.5">
      <span className={fit}>{main}</span>
      {sub ? <span className={`${fit} text-xs font-medium text-ink-muted`}>{sub}</span> : null}
    </span>
  );
}

export function StateChip({ state }: { state: PaymentState }) {
  const chip = STATE_CHIP[state];
  return <Badge tone={chip.tone}>{chip.label}</Badge>;
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
      <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
      {children}
    </p>
  );
}

/** A visible label over a filter that has its own accessible name (SearchField). */
export function FilterLabel({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <span aria-hidden="true" className="text-xs font-semibold text-ink">
        {label}
      </span>
      {children}
    </div>
  );
}

/** A tile's number that opens its list: the whole tile is the button (the tile is the positioned box). */
export function TileButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="text-left after:absolute after:inset-0 after:rounded-card hover:underline hover:underline-offset-4 focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-focus"
    >
      {children}
    </button>
  );
}

/** Pressed / not pressed buttons of the payment form ("Kya hua", "Tareeqa"). */
export function ChoiceGroup<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1.5">
      <span aria-hidden="true" className="text-xs font-semibold text-ink">
        {label}
      </span>
      <div className="flex flex-wrap gap-2">
        {options.map(option => (
          <button
            key={option.value}
            type="button"
            aria-pressed={value === option.value}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={`min-h-10 rounded-control border px-4 text-[13px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50 ${
              value === option.value ? 'border-info-700 bg-info-50 text-info-700' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export interface PrintTable {
  heading?: string;
  columns: { label: string; right?: boolean }[];
  rows: string[][];
  foot?: string[];
}

const printCell = (right: boolean | undefined) => ({ textAlign: right ? ('right' as const) : ('left' as const), padding: '3px 5px', borderBottom: '1px solid #999' });

/** The two buttons every ledger page has: CSV of the filters, and the browser print (Save as PDF, PKQ-130) of what is on screen. */
export function ExportButtons({
  download,
  print,
  describe,
}: {
  download: () => Promise<{ blob: Blob; filename: string }>;
  /** Null while nothing is loaded. */
  print: { title: string; lines: string[]; tables: PrintTable[] } | null;
  /** Another module's error texts for a failed CSV (Mahir 10.1); default: the supplier ledger's. */
  describe?: (error: unknown) => string;
}) {
  const csv = useCsvDownload(download, describe);
  const [printedAt, setPrintedAt] = useState<string | null>(null);
  const done = useCallback(() => setPrintedAt(null), []);
  return (
    <>
      <Button variant="secondary" onClick={() => void csv.run()} loading={csv.downloading}>
        <DownloadIcon className="h-4 w-4" /> CSV (Excel)
      </Button>
      <Button variant="secondary" onClick={() => setPrintedAt(new Date().toISOString())} disabled={!print || printedAt !== null}>
        <PrinterIcon className="h-4 w-4" /> Print / PDF
      </Button>
      {print && printedAt ? (
        <A4Print onDone={done}>
          <h1 style={{ fontSize: '17px', fontWeight: 800 }}>{print.title}</h1>
          {[`Ideal Tasty Point · print: ${formatDateTime(printedAt)}`, ...print.lines].map(line => (
            <p key={line}>{line}</p>
          ))}
          {print.tables.map((table, index) => (
            <div key={index} style={{ marginTop: '10px' }}>
              {table.heading ? <h2 style={{ fontSize: '13px', fontWeight: 800 }}>{table.heading}</h2> : null}
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    {table.columns.map(column => (
                      <th key={column.label} style={printCell(column.right)}>
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row, at) => (
                    <tr key={at} style={{ breakInside: 'avoid' }}>
                      {row.map((text, cell) => (
                        <td key={cell} style={printCell(table.columns[cell]?.right)}>
                          {text}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {table.foot ? (
                    <tr style={{ fontWeight: 800 }}>
                      {table.foot.map((text, cell) => (
                        <td key={cell} style={printCell(table.columns[cell]?.right)}>
                          {text}
                        </td>
                      ))}
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ))}
        </A4Print>
      ) : null}
    </>
  );
}
