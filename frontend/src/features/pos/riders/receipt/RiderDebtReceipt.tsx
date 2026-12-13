import { formatDateTime } from '../../../../lib/format';
import { formatMoney } from '../../money';
import { Lines, Row, S } from '../../pay/receipt/Receipts';
import type { RiderDebtReceipt } from '../../types';

/**
 * The rider's debt receipt (docs/engineering/pos-5-contract.md 13, PKQ-70; two copies: rider and shop):
 * "RIDER DEBT 4", the rider, the amount, received by, counter, "Owes now Rs 450"; "DUPLICATE" on a reprint.
 */
export function RiderDebtReceiptPrint({ receipt, copy }: { receipt: RiderDebtReceipt; copy?: 'RIDER' | 'SHOP' }) {
  return (
    <div style={S.page} data-testid="rider-debt-receipt" data-copy={copy}>
      <Lines text={receipt.header} title />
      {receipt.duplicate ? <div style={S.banner}>DUPLICATE</div> : null}
      <div style={{ ...S.center, fontSize: '20px', fontWeight: 800 }}>RIDER DEBT {receipt.payment_number}</div>
      <div style={S.center}>{formatDateTime(receipt.printed_at)}</div>
      {copy ? <div style={{ ...S.center, fontSize: '11px' }}>{copy === 'RIDER' ? 'Rider copy' : 'Shop copy'}</div> : null}
      <hr style={S.rule} />
      <Row left="Rider" right={receipt.rider_name} />
      <Row left={<strong>Paid</strong>} right={<strong>Rs {formatMoney(receipt.amount)}</strong>} style={{ fontSize: '16px' }} />
      <Row left="Owes now" right={`Rs ${formatMoney(receipt.debt_after)}`} />
      <Row left="Received by" right={`${receipt.received_by_name} · ${receipt.counter_name}`} />
      <div style={{ marginTop: '14px' }}>Rider signature ________</div>
      <hr style={S.rule} />
      <Lines text={receipt.footer} />
    </div>
  );
}
