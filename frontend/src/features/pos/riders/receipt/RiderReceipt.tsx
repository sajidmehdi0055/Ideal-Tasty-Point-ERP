import { formatDateTime } from '../../../../lib/format';
import { billNumberText, formatMoney, paisaOf } from '../../money';
import { Lines, Row, S } from '../../pay/receipt/Receipts';
import type { RiderReceipt as RiderReceiptData } from '../../types';

/**
 * The rider receipt (docs/engineering/pos-4-contract.md 13.4, DEFAULT design;
 * 80 mm): after every "Payment received", and on reprint with "DUPLICATE"
 * (not counted, O-14). One line per order (cash / card / online, the bill
 * number; "paid before · 0"), the change returned, then the totals with
 * "CASH TAKEN" in bold.
 */
export function RiderReceiptPrint({
  receipt,
  duplicate = false,
  header = null,
  footer = null,
}: {
  receipt: RiderReceiptData;
  duplicate?: boolean;
  header?: string | null;
  footer?: string | null;
}) {
  return (
    <div style={S.page} data-testid="rider-receipt">
      <Lines text={header} title />
      {duplicate ? (
        <div style={S.banner} data-testid="rider-receipt-duplicate">
          DUPLICATE
        </div>
      ) : null}
      <div style={{ ...S.center, fontWeight: 800, fontSize: '18px', margin: '4px 0' }}>RIDER RECEIPT {receipt.receipt_number}</div>
      <div style={{ fontWeight: 700 }}>
        {receipt.rider.name} · {receipt.rider.phone}
      </div>
      <div>
        {formatDateTime(receipt.created_at)} · {receipt.counter_name} · {receipt.received_by_name}
      </div>
      <hr style={S.rule} />
      {receipt.lines.map(line => (
        <div key={line.handover_id} style={{ margin: '3px 0' }} data-testid="rider-receipt-line">
          <div style={{ fontWeight: 700 }}>
            #{line.order_number}
            {line.token_no !== null ? ` T${line.token_no}` : ''} {line.customer_name} · {line.area_name}
          </div>
          {line.paid_before ? (
            <Row left="paid before" right="0" />
          ) : (
            <Row
              left={`${line.method_name ?? ''}${line.reference ? ` ref ${line.reference}` : ''}${line.bill_number !== null ? ` · Bill ${billNumberText(line)}` : ''}`}
              // Mahir 11.3: what was received; paid digitally it is not the slip's cash amount.
              right={formatMoney(line.received ?? line.amount)}
            />
          )}
        </div>
      ))}
      {receipt.change_back.map(slip => (
        <Row key={slip.slip_number} left={`Change returned (slip ${slip.slip_number})`} right={formatMoney(slip.amount)} />
      ))}
      <hr style={S.rule} />
      <Row left="Orders" right={formatMoney(receipt.orders_total)} />
      <Row left="Change" right={formatMoney(receipt.change_total)} />
      <div style={{ ...S.row, fontSize: '20px', fontWeight: 800 }} data-testid="rider-receipt-cash">
        <span>CASH TAKEN</span>
        <span style={{ whiteSpace: 'nowrap' }}>Rs {formatMoney(receipt.cash_total)}</span>
      </div>
      {paisaOf(receipt.non_cash_total) > 0n ? <Row left="Card / online" right={`Rs ${formatMoney(receipt.non_cash_total)}`} /> : null}
      {receipt.note ? <div>{receipt.note}</div> : null}
      <hr style={S.rule} />
      <Lines text={footer} />
    </div>
  );
}
