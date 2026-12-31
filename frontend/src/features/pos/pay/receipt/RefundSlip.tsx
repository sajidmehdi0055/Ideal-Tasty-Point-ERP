import { formatDateTime } from '../../../../lib/format';
import { billNumberText, formatMoney, paisaOf } from '../../money';
import type { RefundPartOut, RefundReceipt } from '../../types';
import { Lines, Row, S } from './Receipts';

/**
 * The refund slip (docs/engineering/pos-5-contract.md 13, DEFAULT design): "REFUND 12", the bill / order /
 * token, date, counter, refunded and approved by, the lines returned, each part ("Cash 300", "Card 200 ref
 * 4321", "Credit (udhaar) 850 — Ali Traders · outstanding now 0", "Card 850 — paid in cash"), "REFUND TOTAL",
 * "Includes GST" when the bill had tax (one line per rate when two went back), the reason, a signature line; "DUPLICATE" on a reprint. Printed in two
 * copies after every refund (customer and shop, O-18).
 */
export function RefundSlip({ receipt, copy, payouts }: { receipt: RefundReceipt; copy?: 'CUSTOMER' | 'SHOP'; payouts?: RefundPartOut[] | undefined }) {
  return (
    <div style={S.page} data-testid="refund-slip" data-copy={copy}>
      <Lines text={receipt.header} title />
      {receipt.duplicate ? (
        <div style={S.banner} data-testid="refund-duplicate">
          DUPLICATE
        </div>
      ) : null}
      <div style={{ ...S.center, fontSize: '22px', fontWeight: 800 }}>REFUND {receipt.refund_number}</div>
      <div style={S.center}>
        Bill {billNumberText(receipt)} · Order #{receipt.order_number}
        {receipt.token_no !== null ? ` · Token ${receipt.token_no}` : ''}
      </div>
      <div style={S.center}>
        {formatDateTime(receipt.printed_at)}
        {receipt.counter_name ? ` · ${receipt.counter_name}` : ''}
      </div>
      <div style={S.center}>
        Refunded by {receipt.refunded_by_name}
        {receipt.approved_by_name ? ` · approved by ${receipt.approved_by_name}` : ''}
      </div>
      {copy ? <div style={{ ...S.center, fontSize: '11px' }}>{copy === 'CUSTOMER' ? 'Customer copy' : 'Shop copy'}</div> : null}
      <hr style={S.rule} />
      {receipt.lines.length > 0 ? (
        <div data-testid="refund-lines">
          <div style={{ fontWeight: 700 }}>Items returned</div>
          {receipt.lines.map((line, index) => (
            <div key={index}>
              {line.quantity} × {line.label}
            </div>
          ))}
          <hr style={S.rule} />
        </div>
      ) : null}
      <div data-testid="refund-parts">
        {receipt.parts.map((part, index) => {
          const payout = payouts?.[index];
          const inCash = payout && payout.method_kind !== 'CASH' && payout.payout_kind === 'CASH';
          return (
            <Row
              key={index}
              left={`${part.method_name}${part.reference ? ` ref ${part.reference}` : ''}${part.customer_name ? ` — ${part.customer_name}` : ''}${inCash ? ' — paid in cash' : ''}`}
              right={formatMoney(part.amount)}
            />
          );
        })}
      </div>
      <Row left={<strong>REFUND TOTAL</strong>} right={<strong>Rs {formatMoney(receipt.amount)}</strong>} style={{ fontSize: '18px', fontWeight: 800, marginTop: '4px' }} />
      {(receipt.tax_lines ?? []).length > 1 ? (
        // Mahir 11.3: money of both rates went back.
        receipt.tax_lines!.map(line => <Row key={line.rate} left={`Includes GST ${formatMoney(line.rate)}%`} right={`Rs ${formatMoney(line.amount)}`} style={{ fontSize: '11px' }} />)
      ) : paisaOf(receipt.tax_amount) > 0n ? (
        <Row left="Includes GST" right={`Rs ${formatMoney(receipt.tax_amount)}`} style={{ fontSize: '11px' }} />
      ) : null}
      {receipt.credit ? (
        <div style={{ marginTop: '4px' }} data-testid="refund-credit">
          {receipt.credit.customer_name} ·{' '}
          {paisaOf(receipt.credit.advance_after) > 0n ? `advance now ${formatMoney(receipt.credit.advance_after)}` : `outstanding now ${formatMoney(receipt.credit.outstanding_after)}`}
        </div>
      ) : null}
      <div style={{ marginTop: '4px' }}>Reason: {receipt.reason}</div>
      <div style={{ marginTop: '14px' }}>Customer signature ________</div>
      <hr style={S.rule} />
      <Lines text={receipt.footer} />
    </div>
  );
}

/** Two copies (customer and shop) after a refund; a reprint is one "DUPLICATE". */
export function RefundSlips({ receipt, payouts }: { receipt: RefundReceipt; payouts?: RefundPartOut[] | undefined }) {
  if (receipt.duplicate) return <RefundSlip receipt={receipt} payouts={payouts} />;
  return (
    <>
      <RefundSlip receipt={receipt} copy="CUSTOMER" payouts={payouts} />
      <div style={{ pageBreakAfter: 'always', breakAfter: 'page' }} />
      <RefundSlip receipt={receipt} copy="SHOP" payouts={payouts} />
    </>
  );
}
