import { Fragment } from 'react';
import { formatTime, MONTHS } from '../../../lib/format';
import { BANK_TEXT, TOP_BAR_TEXT } from '../messages';
import { bankRowsOf, formatMoney, paisaOf, sumMoney } from '../money';
import { ORDER_TYPE_LABELS } from '../order/shared';
import { cashOutSplit, Lines, Row, S } from '../pay/receipt/Receipts';
import type { DayReport, TaxGroup } from '../types';

/** "2026-12-13" → "13 Dec 2026". */
export function longDate(businessDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(businessDate);
  return match ? `${Number(match[3])} ${MONTHS[Number(match[2]) - 1] ?? match[2]} ${match[1]}` : businessDate;
}

/** "Cash rate 15%"; "16%" of a day with one rate for all (Mahir 11.3). */
export const taxRateName = ({ tax_group, rate }: { tax_group: TaxGroup | null; rate: string }) =>
  [tax_group === null ? null : tax_group === 'CASH' ? 'Cash rate' : 'Digital rate', `${formatMoney(rate)}%`].filter(Boolean).join(' ');

const m = (value: string) => (value.startsWith('-') ? `-${formatMoney(value.slice(1))}` : formatMoney(value));
export const Section = ({ title }: { title: string }) => <div style={{ fontWeight: 800, marginTop: '6px', borderBottom: '1px solid #000' }}>{title}</div>;

/**
 * The 80 mm day summary (docs/engineering/pos-5-contract.md 9.4; POS-3 10.1 mechanism): "DAY REPORT 13 Dec
 * 2026", opened / closed and by whom; Sales (orders, cancelled, gross, cancelled, discounts, delivery, tax,
 * SALES bold; by POS, by order type); Money (per method received / refunded / net; collections; tax collected);
 * Shifts ("POS 1 · Ali  exp 5,465 · cnt 5,465 · diff 0", a difference bold with its note); Actions (counts and
 * totals, how many after an unpaid-bill print, unused spares as wastage, refunds with card / JazzCash refunded
 * as cash, charge changes, write-offs); Outstanding (riders with debt, credit); "Printed 23:58 by Ahmed". No item
 * list (A4 / CSV have it).
 */
export function DaySummary80({ report, printedBy, printedAt, header = null, footer = null }: { report: DayReport; printedBy: string; printedAt: string; header?: string | null; footer?: string | null }) {
  const { day, sales, money, actions, outstanding } = report;
  const total = sales.total;
  const totals = actions.totals;
  const banks = bankRowsOf(money.by_method);
  return (
    <div style={S.page} data-testid="day-summary-80">
      <Lines text={header} title />
      <div style={{ ...S.center, fontSize: '16px', fontWeight: 800 }}>DAY REPORT {longDate(day.business_date)}</div>
      <div style={S.center}>
        Opened {formatTime(day.opened_at)} by {day.opened_by_name}
      </div>
      <div style={S.center}>{day.closed_at ? `Closed ${formatTime(day.closed_at)} by ${day.closed_by_name ?? ''}` : `So far · as at ${formatTime(day.as_at)}`}</div>

      <Section title="Sales" />
      <Row left="Orders" right={String(total.orders)} />
      <Row left="Orders cancelled" right={String(total.orders_cancelled)} />
      <Row left="Gross items" right={m(total.gross_items)} />
      <Row left="Cancelled" right={`-${m(total.cancelled)}`} />
      <Row left="Discounts" right={`-${m(total.discounts)}`} />
      <Row left="Delivery" right={m(total.delivery_charges)} />
      <Row left="Tax" right={m(total.tax)} />
      <Row left={<strong>SALES</strong>} right={<strong>{m(total.sales_total)}</strong>} style={{ fontSize: '14px' }} />
      {sales.by_counter.map(row => (
        <Row key={row.counter_id} left={`  ${row.counter_name}`} right={m(row.sales_total)} />
      ))}
      {sales.by_order_type.map(row => (
        <Row key={row.order_type} left={`  ${ORDER_TYPE_LABELS[row.order_type]}`} right={m(row.sales_total)} />
      ))}
      <Row left="Refunds made today" right={`-${m(sales.refunds_today)}`} />
      <Row left="Sales less refunds" right={m(sales.sales_less_refunds)} />

      <Section title="Money" />
      {money.by_method.map(method => (
        <Row key={method.method_id} left={method.method_name} right={`${m(method.received)} / -${m(method.refunded)} / ${m(method.net)}`} />
      ))}
      {banks.length > 0 ? (
        // Mahir 1.9 (F-9): the subtotal of the per-bank lines.
        <Row
          left={<strong>{BANK_TEXT.bankTotal}</strong>}
          right={`${m(sumMoney(banks.map(row => row.received)))} / -${m(sumMoney(banks.map(row => row.refunded)))} / ${m(sumMoney(banks.map(row => row.net)))}`}
        />
      ) : null}
      {money.refunded_as_cash.map(entry => (
        <Row key={entry.method_name} left={`${entry.method_name} refunded as cash`} right={m(entry.amount)} />
      ))}
      {money.collections.map(entry => (
        <Row key={entry.method_name} left={`Collections ${entry.method_name}`} right={m(entry.amount)} />
      ))}
      {money.rider_debt_received.map(entry => (
        <Row key={entry.rider_id} left={`Rider debt paid · ${entry.name}`} right={m(entry.amount)} />
      ))}
      <Row left="Tax collected" right={m(money.tax_collected)} />
      {/* Mahir 11.3: per rate the sale before tax and the tax. */}
      {(money.tax_by_rate ?? []).map(row => (
        <Row key={`${row.tax_group}:${row.rate}`} left={`  ${taxRateName(row)} (${m(row.sale_before_tax)} par)`} right={m(row.tax)} />
      ))}

      <Section title="Shifts" />
      {money.shifts.map(shift => {
        const off = shift.difference !== null && paisaOf(shift.difference) !== 0n;
        const split = cashOutSplit(shift);
        return (
          <Fragment key={shift.shift_id}>
            <div style={{ fontWeight: off ? 800 : 400 }} data-testid="summary-shift">
              {shift.counter_name} · {shift.cashier_name} exp {m(shift.expected_cash)} · cnt {shift.counted_cash !== null ? m(shift.counted_cash) : '—'} · diff{' '}
              {shift.difference !== null ? m(shift.difference) : '—'}
              {off && shift.close_note ? <div style={{ fontWeight: 400 }}>“{shift.close_note}”</div> : null}
            </div>
            {/* Mahir 1.10 (F-8, section 8): the shift's cash in and its cash out split (expense / handover / other). */}
            <div style={{ fontSize: '11px', paddingLeft: '8px' }} data-testid="summary-shift-cash">
              in {m(shift.cash_in)} · expense {m(split.expense)} · handover {m(split.handover)} · other out {m(split.other)}
            </div>
          </Fragment>
        );
      })}

      {(money.expenses_by_head ?? []).length > 0 ? <Section title={TOP_BAR_TEXT.expensesByHead} /> : null}
      {(money.expenses_by_head ?? []).map(entry => (
        <Row key={entry.head_id} left={`${entry.head_name} (${entry.count})`} right={m(entry.net)} />
      ))}
      {(money.handovers_by_receiver ?? []).length > 0 ? <Section title={TOP_BAR_TEXT.handedOver} /> : null}
      {(money.handovers_by_receiver ?? []).map(entry => (
        <Row key={entry.user_id} left={`${entry.name} (${entry.count})`} right={m(entry.amount)} />
      ))}

      <Section title="Actions" />
      <Row left={`Discounts ${actions.discounts.length}${totals.discounts_after_unpaid_print ? ` (${totals.discounts_after_unpaid_print} after unpaid bill)` : ''}`} right={m(totals.discounts)} />
      <Row
        left={`Cancellations ${actions.cancellations.length}${totals.cancellations_after_unpaid_print ? ` (${totals.cancellations_after_unpaid_print} after unpaid bill)` : ''}`}
        right={m(totals.cancelled_before_payment)}
      />
      <Row left="Unused spares (wastage)" right={m(totals.unused_spares)} />
      <Row left={`Refunds ${actions.refunds.length}`} right={m(totals.refunds)} />
      {paisaOf(totals.refunded_as_cash) > 0n ? <Row left="  Card/JazzCash refunded as cash" right={m(totals.refunded_as_cash)} /> : null}
      <Row
        left={`Charge changes ${actions.delivery_charge_changes.length}${totals.charge_reductions_after_unpaid_print ? ` (${totals.charge_reductions_after_unpaid_print} after unpaid bill)` : ''}`}
        right={`-${m(totals.charge_reductions)}`}
      />
      <Row left={`Write-offs ${actions.rider_writeoffs.length}`} right={m(totals.written_off)} />

      <Section title="Outstanding" />
      <Row left="Riders" right={m(outstanding.riders_total)} />
      {outstanding.riders.map(rider => (
        <Row key={rider.rider_id} left={`  ${rider.name}${paisaOf(rider.debt) > 0n ? ` (debt ${m(rider.debt)})` : ''}`} right={m(rider.total)} />
      ))}
      <Row left={`Credit owing (${outstanding.credit.customers_owing})`} right={m(outstanding.credit.outstanding)} />
      <Row left={`Advance (${outstanding.credit.customers_advance})`} right={m(outstanding.credit.advance)} />
      <hr style={S.rule} />
      <div style={S.center}>
        Printed {formatTime(printedAt)} by {printedBy}
      </div>
      <Lines text={footer} />
    </div>
  );
}
