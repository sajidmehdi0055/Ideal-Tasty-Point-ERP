import { csvCell, moment } from '../../src/platform/text/csv.js';
import { describe, expect, it } from 'vitest';
import { REPORT_SQL } from '../../src/pos/persistence/report-sql.js';
import { RANGE_SALES_CHANGES, RANGE_SALES_SQL } from '../../src/pos/persistence/sales-list-store.js';
import { monthEnd, monthsBetween, saleReportQuerySchema } from '../../src/pos/domain/sales-list.js';
import { BILL_COLUMNS, billsCsv } from '../../src/pos/domain/sales-list-csv.js';

/** Mahir 8.2 (docs/engineering/mahir-8.2-sale-report-contract.md 2): S-1 the derived statement, S-4 the months. */
describe('the many-days sales statement is R1_sales (S-1)', () => {
  it('undoing its changes gives the day report\'s text back, to the letter', () => {
    const back = [...RANGE_SALES_CHANGES].reverse().reduce((text, [from, to]) => {
      expect(text.split(to)).toHaveLength(2);
      return text.replace(to, () => from);
    }, RANGE_SALES_SQL);
    expect(back).toBe(REPORT_SQL.R1_sales);
  });
  it('no change touches a figure; the branch is filtered', () => {
    expect(RANGE_SALES_CHANGES).toHaveLength(5);
    for (const text of RANGE_SALES_CHANGES.flat()) expect(text).not.toMatch(/sum\(|count\(|COALESCE|FILTER|CASE/);
    expect(RANGE_SALES_SQL).toContain('WHERE d.branch_id = $1 AND d.id = ANY($2::uuid[])');
  });
});

describe('months (S-4)', () => {
  it('over the year end, the last day with leap years', () => {
    expect(monthsBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(['2026-02', '2028-02', '2026-12', '2026-04'].map(monthEnd)).toEqual(['2026-02-28', '2028-02-29', '2026-12-31', '2026-04-30']);
  });
  it('12 months are allowed, 13 are not', () => {
    const ok = (from: string, to: string) => saleReportQuerySchema.safeParse({ by: 'month', from, to }).success;
    expect([ok('2026-01', '2026-12'), ok('2025-02', '2026-01'), ok('2025-12', '2026-12')]).toEqual([true, true, false]);
  });
});

it('Bill wise CSV: a name is never run as a formula, no customer column', () => {
  const csv = billsCsv({ from: '', to: '', next_cursor: null, cashier_options: [], method_options: [], server_time: '', total: { bills: 1, items: '1.00', discounts: '0.00', delivery_charges: '0.00', tax: '0.00', total: '1.00' },
    rows: [{ id: 'b', order_id: 'o', bill_number: 7, bill_label: 'ITP-7', business_date: '2026-12-20', paid_at: '2026-12-20T21:26:05.123456Z', order_number: 9, token_no: null, order_type: 'DINE_IN', cashier_name: '=Ali',
      payments: [{ name: 'Cash', kind: 'CASH', amount: '1.00' }], items: '1.00', discounts: '0.00', delivery_charges: '0.00', tax: '0.00', total: '1.00' }] });
  expect(csv).toContain("\r\n7,2026-12-20,2026-12-21 02:26:05,9,,DINE_IN,'=Ali,Cash,1.00,0.00,0.00,0.00,1.00,ITP-7\r\nTOTAL,,,,,,,1 bills,1.00,0.00,0.00,0.00,1.00,\r\n");
  expect(BILL_COLUMNS.join()).not.toMatch(/customer|phone|address/);
});

it('a time in a CSV file is Karachi time, also after midnight; none is an empty cell', () => {
  expect([moment('2026-12-30T21:26:05.123456Z'), moment(null)].map(csvCell)).toEqual(['2026-12-31 02:26:05', '']);
});
