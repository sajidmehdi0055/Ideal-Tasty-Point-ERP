import { ORDER_TYPE_LABELS } from '../order-types';
import { fromPaisa, paisaOf } from '../money';
import { Row, S } from '../pay/receipt/Receipts';
import { Section } from './DaySummary80';
import { amount, clock, count, dayMonth, isZero, rangeText } from './sales-format';
import type { ZReport } from './sales-types';
import { cashLines, departmentName, paymentName } from './z-lines';

const BOLD = { fontWeight: 800 };

/** The Z-report's 80 mm slip (Mahir 8.1; design docs/design/mahir-8.1/Slip.dc.html), printed like the POS receipts. */
export function ZSlip80({ report, shift, cashier, printedBy, printedAt }: { report: ZReport; shift: string; cashier: string; printedBy: string; printedAt: string }) {
  const { total, cash, cancelled } = report;
  const only = report.days.length === 1 ? report.days[0] : undefined;
  const minus = (value: string) => (isZero(value) ? '0' : `−${amount(value)}`);
  // Tax inside the prices is part of the items already: only the rest is added, so that the block adds up.
  const inside =
    paisaOf(total.items_sent) - paisaOf(total.cancelled) - paisaOf(total.discounts) + paisaOf(total.delivery_charges) + paisaOf(total.tax) - paisaOf(report.not_paid?.amount) - paisaOf(total.sale);
  const taxInside = inside > 0n && inside <= paisaOf(total.tax) ? inside : 0n;
  return (
    <div style={S.page} data-testid="z-slip-80">
      <div style={S.center}>
        <div style={{ fontWeight: 800, fontSize: '15px' }}>IDEAL TASTY POINT</div>
        <div style={{ fontWeight: 800, fontSize: '16px' }}>Z-REPORT</div>
        <div>{rangeText(report.from, report.to)}</div>
        <div>
          Shift: {shift === 'sab' ? `sab (${report.shift_count})` : shift} · Cashier: {cashier}
        </div>
        {only ? (
          <div>
            Khula {clock(only.opened_at)} · {only.closed_at ? `Band ${clock(only.closed_at)}` : `Ab tak ${clock(report.server_time)}`}
          </div>
        ) : (
          <div>{report.days.length} din</div>
        )}
      </div>

      <Section title="SALE" />
      <Row left="Items" right={amount(total.items_sent)} />
      <Row left="Cancel" right={minus(total.cancelled)} />
      <Row left="Discount" right={minus(total.discounts)} />
      <Row left="Delivery charges" right={isZero(total.delivery_charges) ? '0' : `+${amount(total.delivery_charges)}`} />
      <Row left="Tax" right={amount(fromPaisa(paisaOf(total.tax) - taxInside))} />
      {report.not_paid ? <Row left={`Abhi paid nahi (${count(report.not_paid.orders)})`} right={minus(report.not_paid.amount)} /> : null}
      <Row left="TOTAL SALE" right={amount(total.sale)} style={BOLD} />
      {taxInside > 0n ? <Row left="Qeemat mein shamil tax" right={amount(fromPaisa(taxInside))} /> : null}
      <Row left="Orders" right={count(total.orders)} />
      <Row left="Refund" right={minus(report.refunds)} />

      <Section title="ORDER TYPE" />
      {report.by_order_type
        .filter(row => row.orders > 0)
        .map(row => (
          <Row key={row.order_type} left={`${ORDER_TYPE_LABELS[row.order_type]} (${count(row.orders)})`} right={amount(row.sale)} />
        ))}

      <Section title="PAISA" />
      {report.payments.map(row => (
        <Row key={`${row.kind}:${row.method_kind}:${row.name}`} left={`${row.kind === 'WITH_RIDER' ? 'Rider ke paas' : paymentName(row)} (${count(row.count)})`} right={amount(row.amount)} />
      ))}

      <Section title="GALLA" />
      {cashLines(cash, false).map(line => (
        <Row key={line.key} left={line.label.replace(' (cash)', '').replace('Cash handover', 'Handover')} right={amount(line.value)} style={line.strong ? BOLD : {}} />
      ))}
      <Row left="FARQ" right={amount(cash.difference)} style={BOLD} />
      {cash.open_shifts > 0 ? <div>{count(cash.open_shifts)} shift abhi khuli, ginti baqi</div> : null}

      <Section title={`CANCEL (${count(cancelled.total.orders)} orders)`} />
      <Row left="Bana hua khana" right={amount(cancelled.total.made)} />
      <Row left="Nahi bana" right={amount(cancelled.total.not_made)} />

      <Section title="DEPARTMENT" />
      {report.departments.map(row => (
        <Row key={row.department_id ?? 'deals'} left={`${departmentName(row)} (${count(row.quantity)})`} right={amount(row.amount)} />
      ))}
      <div style={{ ...S.center, borderTop: '1px solid #000', marginTop: '10px', paddingTop: '6px' }}>
        Print {dayMonth(printedAt)}, {clock(printedAt)} · {printedBy}
      </div>
    </div>
  );
}
