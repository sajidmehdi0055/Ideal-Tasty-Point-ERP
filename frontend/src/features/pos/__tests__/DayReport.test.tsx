import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { CASHIER_CODES } from '../../../test/permissions';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { DayReportPage } from '../reports/DayReportPage';
import { DaySummary80 } from '../reports/DaySummary80';
import { DAY } from './pos2-fixtures';
import { NO_TAX } from './pos3-fixtures';
import { dayReport } from './pos5-fixtures';

/* The day-close report (pos-5-contract 9, 14.1; PKQ-11). */

/** What each window.print() printed (the print roots are removed right after printing). */
let printed: string[] = [];
beforeEach(() => {
  printed = [];
  vi.spyOn(window, 'print').mockImplementation(() => {
    const root = document.getElementById('pos-receipt-print') ?? document.getElementById('pos-a4-print');
    printed.push(root ? [...root.children].filter(node => node.tagName !== 'STYLE').map(node => node.textContent).join('') : '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function routes(report = dayReport()) {
  return {
    'GET /api/pos/reports/day': () => json(report),
    'GET /api/pos/days': () => json([{ ...DAY, status: 'CLOSED' as const, closed_at: '2026-12-13T18:41:00.000Z', closed_by_name: 'Bilal Khan' }]),
    'GET /api/pos/bill-settings': () => json(NO_TAX),
  };
}

describe('Day report page (9.4)', () => {
  it('shows the four sections as at the close, with the totals and the flags', async () => {
    stubApi(routes());
    renderWithAuth(<DayReportPage />, { role: 'MANAGER', route: '/pos/reports/day' });
    expect(await screen.findByRole('heading', { name: 'Day report · 13 Dec 2026' })).toBeInTheDocument();
    expect(screen.getByText(/As at the close 23:41 — a closed day's report never changes/)).toBeInTheDocument();
    const sales = screen.getByTestId('report-sales');
    expect(within(sales).getByRole('table', { name: 'Sales by POS' })).toHaveTextContent('POS 1');
    expect(within(sales).getByTestId('sales-less-refunds')).toHaveTextContent('Refunds made today (of bills up to 7 days old): −500 · Sales less refunds made today: 50,145');
    const money = screen.getByTestId('report-money');
    expect(within(money).getByTestId('refunded-as-cash')).toHaveTextContent('Card refunded as cash: 200 (1)');
    expect(within(money).getByRole('table', { name: 'Shifts' })).toHaveTextContent('-50“Short change”');
    const actions = screen.getByTestId('report-actions');
    expect(within(actions).getByRole('table', { name: 'Discounts' })).toHaveTextContent('after unpaid bill printed 21:05 for Rs 2,550');
    expect(within(actions).getByRole('table', { name: 'Spares' })).toHaveTextContent('Unused spare (counted as wastage)');
    expect(within(actions).getByRole('table', { name: 'Refunds' })).toHaveTextContent('Card 200 → paid in cash');
    expect(within(screen.getByTestId('report-items')).getByRole('table', { name: 'Item sales' })).toHaveTextContent('Fajita Pizza · Medium (in deals)');
    expect(within(screen.getByTestId('report-items')).getByRole('table', { name: 'Credit today by customer' })).toHaveTextContent('Ali Traders');
  });

  it('the OPEN day reads "so far"; tables sort by a column', async () => {
    const report = dayReport();
    stubApi(routes({ ...report, day: { ...report.day, status: 'OPEN', closed_at: null, closed_by_name: null, as_at: '2026-12-13T12:00:00.000Z' } }));
    renderWithAuth(<DayReportPage />, { role: 'OWNER', route: '/pos/reports/day' });
    expect(await screen.findByText(/So far — as at 17:00/)).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Sales by POS' });
    const firstCell = () => within(table).getAllByRole('row')[1]?.querySelector('td')?.textContent;
    expect(firstCell()).toBe('POS 1');
    await userEvent.click(within(table).getByRole('button', { name: 'Sales' }));
    expect(firstCell()).toBe('POS 1');
    await userEvent.click(within(table).getByRole('button', { name: /Sales ▼/ }));
    expect(firstCell()).toBe('POS 2');
  });

  it('without customer.view: totals only, no customer names', async () => {
    stubApi(routes());
    renderWithAuth(<DayReportPage />, { permissions: ['pos.order.view', 'pos.report.view'], role: 'MANAGER', route: '/pos/reports/day' });
    await screen.findByTestId('report-items');
    expect(screen.queryByRole('table', { name: 'Credit today by customer' })).not.toBeInTheDocument();
    expect(screen.getByText(/Customer names need/)).toBeInTheDocument();
    expect(screen.getByTestId('credit-totals')).toHaveTextContent('3 customers owe 12,500');
  });

  it('prints the 80 mm summary and the A4 detail, and downloads a section CSV with the token', async () => {
    const stub = stubApi({
      ...routes(),
      'GET /api/pos/reports/day.csv': () => new Response('﻿item,sold\r\n', { status: 200, headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="day-2026-12-13-items.csv"' } }),
    });
    const createUrl = vi.fn(() => 'blob:csv');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderWithAuth(<DayReportPage />, { role: 'MANAGER', route: '/pos/reports/day?day=day1' });
    await screen.findByTestId('report-sales');
    await userEvent.click(screen.getByRole('button', { name: /Print summary \(80 mm\)/ }));
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    expect(printed[0]).toContain('DAY REPORT 13 Dec 2026');
    await userEvent.click(screen.getByRole('button', { name: /Print \(A4\)/ }));
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(2));
    expect(printed[1]).toMatch(/Day report · 13 Dec 2026.*1 · Sales/);
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV: Items' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    const csv = stub.calls('GET', '/api/pos/reports/day.csv')[0]!;
    expect(csv.url.searchParams.get('day_id')).toBe('day1');
    expect(csv.url.searchParams.get('section')).toBe('items');
    expect(stub.calls('GET', '/api/pos/reports/day')[0]?.url.searchParams.get('day_id')).toBe('day1');
  });

  it('a Cashier (no pos.report.view) sees "no access"; a 403 answer too', async () => {
    renderWithAuth(<DayReportPage />, { permissions: CASHIER_CODES, role: 'CASHIER' });
    expect(screen.getByText("You don't have access to the day report")).toBeInTheDocument();
  });

  it('a 403 from the server shows the no-access page', async () => {
    stubApi({ ...routes(), 'GET /api/pos/reports/day': () => apiError(403, 'FORBIDDEN') });
    renderWithAuth(<DayReportPage />, { role: 'MANAGER' });
    expect(await screen.findByText("You don't have access to the day report")).toBeInTheDocument();
  });
});

describe('80 mm day summary (9.4)', () => {
  it('matches the snapshot', () => {
    const { container } = render(<DaySummary80 report={dayReport()} printedBy="Bilal Khan" printedAt="2026-12-13T18:58:00.000Z" header="Ideal Tasty Point" footer="Shukriya" />);
    expect(screen.getByTestId('day-summary-80')).toHaveTextContent('DAY REPORT 13 Dec 2026');
    expect(screen.getAllByTestId('summary-shift')[0]).toHaveTextContent('POS 1 · Sana Riaz exp 43,000 · cnt 42,950 · diff -50“Short change”');
    expect(screen.getByTestId('day-summary-80')).toHaveTextContent('Printed 23:58 by Bilal Khan');
    expect(container.firstChild).toMatchSnapshot();
  });
});
