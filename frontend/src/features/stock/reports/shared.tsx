import { useCallback, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Button } from '../../../design-system/components';
import { DownloadIcon, PrinterIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useAuth, useCan } from '../../../lib/auth';
import type { PermissionCode } from '../../../lib/auth-types';
import { formatDateTime } from '../../../lib/format';
import { useCsvDownload } from '../../../lib/use-csv-download';
import { formatMoney } from '../../pos/money';
import { A4Print } from '../../pos/reports/DayReportPage';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeStockError } from '../format';
import { DAILY_VARIANCE_PATH, DEMAND_SHEET_PATH, ITEM_VARIANCE_PATH, LOW_STOCK_PATH } from './paths';
import { PERIODS, type PeriodState } from './periods';

export const REPORTS_PATH = '/stock/reports';
export const STOCK_VALUE_PATH = '/stock/reports/value';
export const COST_HISTORY_PATH = '/stock/reports/cost-history';
export const STOCK_REPORT_PATH = '/stock/reports/stock-report';
export const DAILY_MOVEMENT_PATH = '/stock/reports/daily-movement';
export const DAY_MOVEMENT_PATH = '/stock/reports/day-movement';
export const INGREDIENT_USAGE_PATH = '/stock/reports/ingredient-usage';
export const WHERE_USED_PATH = '/stock/reports/where-used';
export const PURCHASE_REPORTS_PATH = '/stock/reports/purchases';
export const FOOD_COST_PATH = '/stock/reports/food-cost';
export const FOOD_COST_TARGETS_PATH = '/stock/reports/food-cost/targets';

/** D-7: the permissions each report needs (the server checks the same). */
export const REPORT_PERMISSIONS: Record<string, PermissionCode[]> = {
  [STOCK_VALUE_PATH]: ['stock.view', 'item.cost.view'],
  [COST_HISTORY_PATH]: ['item.cost.view'],
  [STOCK_REPORT_PATH]: ['stock.view', 'item.cost.view'],
  [DAILY_MOVEMENT_PATH]: ['stock.view', 'item.cost.view'],
  [DAY_MOVEMENT_PATH]: ['stock.view', 'item.cost.view'],
  [INGREDIENT_USAGE_PATH]: ['stock.view', 'item.cost.view'],
  [WHERE_USED_PATH]: ['recipe.view'],
  /** Mahir 6.7 D-7: as the Purchase bills list. */
  [PURCHASE_REPORTS_PATH]: ['receipt.view', 'purchase.view'],
  [FOOD_COST_PATH]: ['item.cost.view'],
  [FOOD_COST_TARGETS_PATH]: ['item.cost.view'],
  /** Mahir 6.9 (contract 5): the sheet as the Reorder list. */
  [LOW_STOCK_PATH]: ['stock.view'],
  [DEMAND_SHEET_PATH]: ['stock.view', 'po.view'],
  /** Mahir 6.6 (contract V-10): as Din ka hisaab with Rs. */
  [DAILY_VARIANCE_PATH]: ['count.finalise', 'item.cost.view'],
  [ITEM_VARIANCE_PATH]: ['count.finalise', 'item.cost.view'],
};

export function useCanOpenReport(): (path: string) => boolean {
  const can = useCan();
  // Mahir 6.5: Food cost covers the whole menu, so never a Kitchen login, whatever is ticked (the server refuses it too).
  const isKitchen = useAuth().user?.role === 'KITCHEN';
  return path => !(isKitchen && path.startsWith(FOOD_COST_PATH)) && (REPORT_PERMISSIONS[path] ?? []).every(code => can(code));
}

/** `also`: other pages that belong to the same tab (Mahir 6.3: the day view is part of Daily movement). */
const TABS: { to: string; label: string; also?: string[] }[] = [
  { to: REPORTS_PATH, label: 'All reports' },
  { to: STOCK_VALUE_PATH, label: 'Stock value' },
  { to: COST_HISTORY_PATH, label: 'Average cost history' },
  { to: STOCK_REPORT_PATH, label: 'Stock report' },
  { to: DAILY_MOVEMENT_PATH, label: 'Daily movement', also: [DAY_MOVEMENT_PATH] },
  { to: INGREDIENT_USAGE_PATH, label: 'Ingredient usage' },
  { to: DAILY_VARIANCE_PATH, label: 'Daily variance', also: [ITEM_VARIANCE_PATH] },
  { to: WHERE_USED_PATH, label: 'Where used' },
  { to: PURCHASE_REPORTS_PATH, label: 'Purchase reports' },
  { to: FOOD_COST_PATH, label: 'Food cost' },
  { to: LOW_STOCK_PATH, label: 'Low stock' },
  { to: DEMAND_SHEET_PATH, label: 'Purchase demand sheet' },
];

/** The report tabs on top of every stock report page; only the ones the user may open. */
export function ReportTabs() {
  const canOpen = useCanOpenReport();
  const { pathname } = useLocation();
  return (
    <nav aria-label="Stock reports" className="flex gap-1 overflow-x-auto border-b border-line sm:flex-wrap sm:overflow-x-visible">
      {TABS.filter(tab => tab.to === REPORTS_PATH || canOpen(tab.to)).map(tab => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.to !== FOOD_COST_PATH}
          className={({ isActive }) =>
            `tab-3d -mb-px shrink-0 border-b-[3px] px-3.5 py-2.5 text-[13.5px] font-bold whitespace-nowrap ${isActive || tab.also?.includes(pathname) ? 'border-action text-info-700' : 'border-transparent text-ink-secondary hover:text-ink'}`
          }
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}

/** A Rs figure that may be below zero: "-9113.16" → "-9,113.16" (POS's formatMoney reads only amounts of zero or more). */
export function formatSignedMoney(value: string): string {
  const text = value.trim();
  return text.startsWith('-') ? `-${formatMoney(text.slice(1))}` : formatMoney(text);
}

export function describeReportError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'STOCK_REPORT_TOO_LARGE') return 'Report bohat bari hai. Filter laga kar dobara dekhen.';
  if (error instanceof ApiError && error.code === 'ISSUANCE_EXPORT_TOO_LARGE') return 'CSV bohat bari hai. Filter ya tareekh chhoti kar ke dobara banayen.';
  if (error instanceof ApiError && error.code === 'DATE_RANGE_INVALID') return 'Tareekh theek nahi: pehla din aakhri se pehle, aaj tak, zyada se zyada 366 din.';
  if (error instanceof ApiError && error.code === 'LOCATION_NOT_FOUND') return 'This location is not one you can see. Choose another location.';
  if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') return error.issues?.[0]?.message ?? error.message;
  return describeStockError(error);
}

interface ReportActionsProps {
  disabled: boolean;
  /** Mahir 6.9: nothing chosen for the paper (the CSV has every row). */
  printDisabled?: boolean;
  download: () => Promise<{ blob: Blob; filename: string }>;
  /** The printed page: heading, one line about the filters, the table. Absent: CSV only (Mahir 4.5 transfers, pending). */
  print?: {
    title: string;
    about: string;
    table: ReactNode;
    /** Mahir 6.9: a paper with its own heading (title and about are then not printed). */
    page?: ((printedAt: string) => ReactNode) | undefined;
  };
  /** The screen's own error texts (default: the stock reports'). */
  describe?: (error: unknown) => string;
}

/** Saves a report's CSV file (one hook for every screen, lib/use-csv-download); kept exported here for the sales reports. */
export { useCsvDownload };

/** CSV (Excel) and Print / PDF (the browser's print, PKQ-130) of a report. */
export function ReportActions({ disabled, printDisabled = false, download, print, describe = describeReportError }: ReportActionsProps) {
  const { downloading, exportCsv } = useCsvDownload(download, describe);
  const [printedAt, setPrintedAt] = useState<string | null>(null);
  const donePrinting = useCallback(() => setPrintedAt(null), []);

  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" size="sm" onClick={() => void exportCsv()} loading={downloading} disabled={disabled}>
        <DownloadIcon className="h-4 w-4" /> CSV (Excel)
      </Button>
      {print ? (
        <Button variant="secondary" size="sm" onClick={() => setPrintedAt(new Date().toISOString())} disabled={disabled || printDisabled}>
          <PrinterIcon className="h-4 w-4" /> Print / PDF
        </Button>
      ) : null}
      {print && printedAt ? (
        <A4Print onDone={donePrinting}>
          {print.page ? (
            print.page(printedAt)
          ) : (
            <>
              <h1 style={{ fontSize: '14px', fontWeight: 800 }}>{print.title}</h1>
              <p>
                {print.about} · printed {formatDateTime(printedAt)}
              </p>
              {print.table}
            </>
          )}
        </A4Print>
      ) : null}
    </div>
  );
}

export interface PrintColumn<Row> {
  label: string;
  numeric?: boolean;
  /** A fixed width, e.g. for a column filled in by hand. */
  width?: string;
  text: (row: Row) => string;
}

/** `grid`: lines around every cell and a larger text, for a paper that is written on. `totalOnce`: the total only at the end, not on every page. */
export function PrintTable<Row>({ label, columns, rows, total, totalOnce = false, grid = false }: { label: string; columns: PrintColumn<Row>[]; rows: Row[]; total?: string[] | undefined; totalOnce?: boolean; grid?: boolean }) {
  const cell = grid ? { border: '1px solid #444', padding: '6px 8px' } : { padding: '2px 4px' };
  const align = (column: PrintColumn<Row>) => (column.numeric ? 'right' : 'left') as 'right' | 'left';
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: grid ? '12px' : '10px' }} aria-label={label}>
      <thead>
        <tr>
          {columns.map(column => (
            <th key={column.label} style={{ textAlign: align(column), borderBottom: '1px solid #000', ...cell, ...(column.width ? { width: column.width } : {}) }}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index} style={grid ? { breakInside: 'avoid' } : undefined}>
            {columns.map(column => (
              <td key={column.label} style={{ textAlign: align(column), ...cell }}>
                {column.text(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      {total ? (
        <tfoot style={totalOnce ? { display: 'table-row-group' } : undefined}>
          <tr>
            {columns.map((column, index) => (
              <td key={column.label} style={{ textAlign: align(column), borderTop: '1px solid #000', fontWeight: 800, padding: '2px 4px' }}>
                {total[index] ?? ''}
              </td>
            ))}
          </tr>
        </tfoot>
      ) : null}
    </table>
  );
}

/** The cards above a report's table (6.9, 6.6). */
export function ReportCards({ cards, testid }: { cards: { title: string; value: ReactNode; note: string }[]; testid: string }) {
  return (
    <section aria-label="Khulasa" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(card => (
        <div key={card.title} className="flex flex-col gap-1 rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
          <h2 className="text-[13px] font-bold text-ink-secondary">{card.title}</h2>
          <p className="text-[26px] leading-tight font-extrabold tabular-nums text-ink" data-testid={`${testid}-${card.title}`}>
            {card.value}
          </p>
          <p className="text-[12.5px] text-ink-muted">{card.note}</p>
        </div>
      ))}
    </section>
  );
}
/** The head and the cells of a report's table (6.9, 6.6). */
export const REPORT_HEAD = 'border-b border-line-strong bg-canvas-sunken px-3 py-2 align-bottom text-[12px] font-bold text-ink-muted';
export const REPORT_CELL = 'border-b border-line px-3 py-2.5';

/** The look of a report's date field. */
export const DAY_FIELD = 'h-9 rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';

/** The period select of a report, and the two days when "Custom…" is chosen (6.2, 6.3, 6.7). */
export function PeriodFields({ state, label = 'Period' }: { state: PeriodState; label?: string }) {
  return (
    <>
      <ToolbarSelect label={label} value={state.period} options={PERIODS.map(entry => ({ ...entry }))} onChange={state.choose} className="w-[160px]" />
      {state.period === 'CUSTOM' ? (
        <>
          <input type="date" aria-label="From day" value={state.from} max={state.today} onChange={event => state.setFrom(event.target.value)} className={DAY_FIELD} />
          <input type="date" aria-label="To day" value={state.to} max={state.today} onChange={event => state.setTo(event.target.value)} className={DAY_FIELD} />
        </>
      ) : null}
    </>
  );
}
