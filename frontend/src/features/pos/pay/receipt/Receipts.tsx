import type { CSSProperties, ReactNode } from 'react';
import { formatDateTime, formatTime } from '../../../../lib/format';
import { formatMoney, fromPaisa, paisaOf, taxLineText } from '../../money';
import { URDU_FONT_STACK } from '../../setup/shared';
import { dineInText, hasTable, ORDER_TYPE_LABELS, referenceText } from '../../order-types';
import type { Bill, CollectionReceipt, OrderType, Receipt, ReceiptLine, ShiftDetail } from '../../types';

/**
 * The 80 mm print layouts (docs/engineering/pos-3-contract.md 10.3, DEFAULT
 * design): text only, black, the token big, Urdu names right to left on their
 * own line. Drawn from the server's data (10.2) — a receipt or reprint shows
 * the customer's outstanding / advance as of that bill, from `receipt.credit`.
 * The same components draw the live preview of Billing setup.
 */
export const S = {
  page: { fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', fontSize: '12px', lineHeight: 1.35, color: '#000' } satisfies CSSProperties,
  center: { textAlign: 'center' } satisfies CSSProperties,
  rule: { border: 0, borderTop: '1px dashed #000', margin: '6px 0' } satisfies CSSProperties,
  row: { display: 'flex', justifyContent: 'space-between', gap: '8px' } satisfies CSSProperties,
  banner: { border: '2px solid #000', textAlign: 'center', fontWeight: 800, fontSize: '14px', padding: '2px 4px', margin: '4px 0' } satisfies CSSProperties,
  urdu: { display: 'block', fontFamily: URDU_FONT_STACK, fontSize: '14px', textAlign: 'right' } satisfies CSSProperties,
};

/** Header / footer text of the bill settings; the header's first line (the restaurant's name) is bold. */
export function Lines({ text, title = false }: { text: string | null; title?: boolean }) {
  if (!text) return null;
  return (
    <div style={S.center} data-testid="receipt-text">
      {text.split(/\r?\n/).map((line, index) => (
        <div key={index} style={title && index === 0 ? { fontWeight: 800, fontSize: '15px' } : undefined}>
          {line || ' '}
        </div>
      ))}
    </div>
  );
}

export function Row({ left, right, style }: { left: ReactNode; right: ReactNode; style?: CSSProperties }) {
  return (
    <div style={{ ...S.row, ...style }}>
      <span>{left}</span>
      <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{right}</span>
    </div>
  );
}

export function UrduLine({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <span dir="rtl" lang="ur" style={S.urdu}>
      {text}
    </span>
  );
}

function lineName(line: ReceiptLine): string {
  const size = line.size_name && line.size_name !== 'Regular' ? ` ${line.size_name}` : '';
  if (line.kind === 'DEAL_PART') return `${line.quantity} × ${line.part_label ? `${line.part_label}: ` : ''}${line.name}${size}`;
  return `${line.quantity} × ${line.name}${size}`;
}

function ReceiptLines({ lines }: { lines: ReceiptLine[] }) {
  return (
    <div data-testid="receipt-lines">
      {lines.map((line, index) => {
        const part = line.kind === 'DEAL_PART';
        return (
          <div key={index} style={{ margin: '3px 0', paddingLeft: part ? '10px' : 0, fontSize: part ? '11px' : '12px' }} data-kind={line.kind}>
            {/* Mahir 3.2 (D-5): a deal part shows only its option's extra amount per unit ("+Rs 100"), none when 0. */}
            <Row left={<strong>{lineName(line)}</strong>} right={part ? (paisaOf(line.unit_price) > 0n ? `+Rs ${formatMoney(line.unit_price)}` : '') : formatMoney(line.line_total)} />
            <UrduLine text={line.name_ur} />
            {line.addons.map((addon, addonIndex) => (
              <Row key={addonIndex} left={`+ ${addon.name}`} right={formatMoney(addon.unit_price)} style={{ fontSize: '11px' }} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The bill receipt, the unpaid bill and their reprints (10.3). POS-5 (pos-5-contract 13): the discounts above
 * the tax line ("Discount 10 %  −125"; no reason printed), "Cancelled items −850" under the subtotal only on the
 * unpaid bill (a paid receipt prints its subtotal as items − cancelled), and on a reprint of a refunded bill a
 * "REFUNDED" banner (in full) or "Refunded Rs 300 (Refund 12)".
 */
export function BillReceipt({ receipt, refunds }: { receipt: Receipt; refunds?: Pick<Bill, 'total' | 'refunded_total' | 'refunds'> | undefined }) {
  const unpaid = receipt.kind === 'UNPAID_BILL';
  const cancelled = paisaOf(receipt.cancelled_total ?? '0.00');
  const subtotal = unpaid || cancelled === 0n ? receipt.subtotal : fromPaisa(paisaOf(receipt.subtotal) - cancelled);
  const refunded = refunds ? paisaOf(refunds.refunded_total ?? '0.00') : 0n;
  const fullyRefunded = refunds !== undefined && refunded > 0n && refunded >= paisaOf(refunds.total);
  // Mahir 1.4 (F-10, D-2): TABLE with a table, else the TOKEN (a dine-in order without a table has one).
  const handle =
    hasTable(receipt) ? (
      <div style={{ ...S.center, fontSize: '32px', fontWeight: 800 }} data-testid="receipt-table">
        TABLE {receipt.table_name ?? ''}
      </div>
    ) : receipt.token_no !== null ? (
      <div style={{ ...S.center, fontSize: '40px', fontWeight: 800, lineHeight: 1.1 }} data-testid="receipt-token">
        TOKEN {receipt.token_no}
      </div>
    ) : null;
  const tax = receipt.tax ? taxLineText(receipt.tax) : null;
  return (
    <div style={S.page} data-testid="receipt" data-kind={receipt.kind}>
      <Lines text={receipt.header} title />
      {receipt.duplicate ? (
        <div style={S.banner} data-testid="receipt-duplicate">
          DUPLICATE{receipt.reprint_no ? ` (${receipt.reprint_no})` : ''}
        </div>
      ) : null}
      {unpaid ? (
        <div style={S.banner} data-testid="receipt-unpaid">
          {/* POS-4 13.2: the customer's copy of an order out with a rider. */}
          {receipt.rider_name ? `UNPAID — PAY THE RIDER (${receipt.rider_name})` : 'UNPAID BILL — NOT A RECEIPT'}
        </div>
      ) : null}
      {!unpaid && refunded > 0n ? (
        <div style={S.banner} data-testid="receipt-refunded">
          {fullyRefunded
            ? 'REFUNDED'
            : `Refunded Rs ${formatMoney(fromPaisa(refunded))}${(refunds?.refunds ?? []).length > 0 ? ` (Refund ${(refunds?.refunds ?? []).map(refund => refund.refund_number).join(', ')})` : ''}`}
        </div>
      ) : null}
      {handle}
      <div style={S.center}>
        {receipt.bill_number !== null ? `Bill ${receipt.bill_number} · ` : ''}Order #{receipt.order_number} · {ORDER_TYPE_LABELS[receipt.order_type]}
      </div>
      <ReferenceLine type={receipt.order_type} reference={receipt.order_reference} />
      <DineInLine waiterName={receipt.waiter_name} covers={receipt.covers} />
      {receipt.bill_remark ? (
        // Mahir 1.5 (D-7, F-11): the bill remark (RECEIPT and UNPAID_BILL); the kitchen remark is never printed here.
        <div style={S.center} data-testid="receipt-bill-remark">
          Remarks: {receipt.bill_remark}
        </div>
      ) : null}
      <div style={S.center}>
        {formatDateTime(receipt.paid_at ?? receipt.printed_at)} · {receipt.counter_name}
        {receipt.cashier_name ? ` · ${receipt.cashier_name}` : ''}
      </div>
      {receipt.customer_name || receipt.customer_phone || receipt.delivery_address ? (
        <div style={{ marginTop: '4px' }}>
          {receipt.customer_name ? <div>{receipt.customer_name}</div> : null}
          {receipt.customer_phone ? <div>{receipt.customer_phone}</div> : null}
          {receipt.delivery_address ? <div>{receipt.delivery_address}</div> : null}
        </div>
      ) : null}
      <hr style={S.rule} />
      <ReceiptLines lines={receipt.lines} />
      <hr style={S.rule} />
      <Row left="Subtotal" right={formatMoney(subtotal)} />
      {unpaid && cancelled > 0n ? <Row left="Cancelled items" right={`-${formatMoney(fromPaisa(cancelled))}`} /> : null}
      {receipt.delivery_area_name !== null && receipt.delivery_area_name !== undefined ? (
        // POS-4 13.3: "Delivery charge (Gulberg) 150", "(changed)" after a PKQ-41 change (the old amount is not printed).
        <div data-testid="receipt-delivery">
          <Row
            left={`Delivery charge${receipt.delivery_charge_changed ? ' (changed)' : ''} (${receipt.delivery_area_name})`}
            right={formatMoney(receipt.delivery_charge)}
          />
          <UrduLine text={receipt.delivery_area_name_ur ?? null} />
        </div>
      ) : null}
      {(receipt.discounts ?? []).map((discount, index) => (
        <Row key={index} left={discount.label} right={`-${formatMoney(discount.amount)}`} />
      ))}
      {receipt.tax && tax && receipt.tax.mode === 'EXCLUSIVE' ? <Row left={tax.label} right={tax.amount} /> : null}
      <Row left={<strong>TOTAL</strong>} right={<strong>{formatMoney(receipt.total)}</strong>} style={{ fontSize: '20px', fontWeight: 800 }} />
      {receipt.tax && tax && receipt.tax.mode === 'INCLUSIVE' ? <Row left={tax.label} right={tax.amount} style={{ fontSize: '11px' }} /> : null}
      {!unpaid && receipt.payments.length > 0 ? (
        <div style={{ marginTop: '4px' }} data-testid="receipt-payments">
          {receipt.payments.map((payment, index) => (
            <div key={index}>
              {payment.method_kind === 'CASH' ? (
                <Row
                  left={`${payment.method_name} ${formatMoney(payment.tendered ?? payment.amount)}`}
                  right={paisaOf(payment.change_due) > 0n ? `Change ${formatMoney(payment.change_due ?? '0')}` : formatMoney(payment.amount)}
                />
              ) : (
                <Row
                  left={`${payment.method_name}${payment.reference ? ` ref ${payment.reference}` : ''}${payment.customer_name ? ` — ${payment.customer_name}` : ''}`}
                  right={formatMoney(payment.amount)}
                />
              )}
            </div>
          ))}
        </div>
      ) : null}
      {!unpaid && receipt.rider_name ? (
        <div style={{ marginTop: '4px' }} data-testid="receipt-rider">
          Received from rider {receipt.rider_name}
          {receipt.rider_receipt_number !== null ? ` · Rider receipt ${receipt.rider_receipt_number}` : ''}
        </div>
      ) : null}
      {!unpaid && receipt.credit ? (
        <div style={{ marginTop: '6px' }} data-testid="receipt-credit">
          <div>
            {receipt.credit.customer_name} · {receipt.credit.customer_phone}
          </div>
          <div style={{ fontWeight: 700 }}>
            {paisaOf(receipt.credit.advance_after) > 0n
              ? `Outstanding 0 · Advance left Rs ${formatMoney(receipt.credit.advance_after)}`
              : `Outstanding after this bill: ${formatMoney(receipt.credit.outstanding_after)}`}
          </div>
          {receipt.credit.approved_by_name ? <div>Approved by {receipt.credit.approved_by_name}</div> : null}
          <div style={{ marginTop: '14px' }} data-testid="receipt-signature">
            Customer signature ____________
          </div>
        </div>
      ) : null}
      <hr style={S.rule} />
      <Lines text={receipt.footer} />
    </div>
  );
}

/** Mahir 1.3 (8.3): "Ref: 45", or "Car no.: LEA-1234" in bold for Car Service. */
function ReferenceLine({ type, reference }: { type: OrderType; reference: string | null | undefined }) {
  const text = referenceText(type, reference);
  if (!text) return null;
  return (
    <div style={{ ...S.center, ...(type === 'CAR_SERVICE' ? { fontWeight: 800, fontSize: '15px' } : {}) }} data-testid="receipt-reference">
      {text}
    </div>
  );
}

/** Mahir 1.4 (D-8, F-10): "Waiter: Ali · Covers: 4" on the receipt and the token slip, or nothing. */
function DineInLine({ waiterName, covers }: { waiterName: string | null | undefined; covers: number | null | undefined }) {
  const text = dineInText(waiterName, covers);
  if (!text) return null;
  return (
    <div style={S.center} data-testid="receipt-dine-in">
      {text}
    </div>
  );
}

/** The token slip after "Send without payment" (10.3): the token, the order, "Not paid" — no items, no prices. */
export function TokenSlip({
  token,
}: {
  token: {
    token_no: number | null; table_name: string | null; order_number: number; order_type: OrderType; created_at: string; order_reference?: string | null;
    waiter_name?: string | null; covers?: number | null;
  };
}) {
  return (
    <div style={S.page} data-testid="token-slip">
      <div style={{ ...S.center, fontSize: '56px', fontWeight: 800, lineHeight: 1.05 }}>
        {hasTable(token) ? `TABLE ${token.table_name ?? ''}` : `TOKEN ${token.token_no ?? ''}`}
      </div>
      <div style={S.center}>
        Order #{token.order_number} · {ORDER_TYPE_LABELS[token.order_type]}
      </div>
      <ReferenceLine type={token.order_type} reference={token.order_reference} />
      <DineInLine waiterName={token.waiter_name} covers={token.covers} />
      <div style={S.center}>{formatTime(token.created_at)}</div>
      <div style={{ ...S.banner, marginTop: '6px' }}>Not paid</div>
    </div>
  );
}

/** "Payment received — Collection 45" (10.3), with the outstanding / advance after it. */
export function CollectionReceiptView({ receipt: collection }: { receipt: CollectionReceipt }) {
  return (
    <div style={S.page} data-testid="collection-receipt">
      <Lines text={collection.header} title />
      <div style={{ ...S.center, fontWeight: 800, fontSize: '15px', margin: '4px 0' }}>Payment received — Collection {collection.collection_number}</div>
      <div>
        {collection.customer_name} · {collection.customer_phone}
      </div>
      <hr style={S.rule} />
      <Row left={`${collection.method_name}${collection.reference ? ` ref ${collection.reference}` : ''}`} right={formatMoney(collection.amount)} style={{ fontWeight: 800, fontSize: '16px' }} />
      {collection.tendered ? <Row left="Given" right={formatMoney(collection.tendered)} /> : null}
      {collection.change_due && paisaOf(collection.change_due) > 0n ? <Row left="Change" right={formatMoney(collection.change_due)} /> : null}
      <div style={{ fontWeight: 700, marginTop: '4px' }} data-testid="collection-balance">
        {paisaOf(collection.advance_after) > 0n
          ? `Outstanding 0 · Advance Rs ${formatMoney(collection.advance_after)}`
          : `Outstanding now: ${formatMoney(collection.outstanding_after)}`}
      </div>
      {collection.note ? <div>{collection.note}</div> : null}
      <div style={{ marginTop: '4px' }}>
        {collection.cashier_name} · {collection.counter_name} · {formatDateTime(collection.created_at)}
      </div>
      <hr style={S.rule} />
      <Lines text={collection.footer} />
    </div>
  );
}

const ENTRY_LABELS: Record<string, string> = { FLOAT: 'Float', SALE: 'Cash sale', COLLECTION: 'Collection', CASH_IN: 'Cash in', CASH_OUT: 'Cash out', RIDER_CHANGE: 'Change to rider', RIDER_CHANGE_BACK: 'Change back' };

/** The shift report after a close (10.3). */
export function ShiftReport({ shift }: { shift: ShiftDetail }) {
  const f = shift.figures;
  const reasons = shift.entries.filter(entry => entry.kind === 'CASH_IN' || entry.kind === 'CASH_OUT');
  return (
    <div style={S.page} data-testid="shift-report">
      <div style={{ ...S.center, fontWeight: 800, fontSize: '15px' }}>Shift report</div>
      <div style={S.center}>
        {shift.counter_name} · {shift.cashier_name}
      </div>
      <div>Opened {formatDateTime(shift.opened_at)}</div>
      {shift.closed_at ? (
        <div>
          Closed {formatDateTime(shift.closed_at)}
          {shift.closed_by_name && shift.closed_by_name !== shift.cashier_name ? ` by ${shift.closed_by_name}` : ''}
        </div>
      ) : null}
      <hr style={S.rule} />
      <Row left="Float" right={formatMoney(f.opening_float)} />
      <Row left="Cash sales" right={formatMoney(f.cash_sales)} />
      <Row left="Collections (cash)" right={formatMoney(f.cash_collections)} />
      <Row left="Cash in" right={formatMoney(f.cash_in)} />
      <Row left="Cash out" right={formatMoney(f.cash_out)} />
      {reasons.map(entry => (
        <div key={entry.id} style={{ fontSize: '11px', paddingLeft: '8px' }}>
          {ENTRY_LABELS[entry.kind]} {formatMoney(entry.amount.replace(/^-/, ''))}: {entry.reason}
        </div>
      ))}
      {/* POS-4 13.5. */}
      <Row left="Change given to riders" right={formatMoney(f.rider_change_out ?? '0.00')} />
      <Row left="Change back from riders" right={formatMoney(f.rider_change_back ?? '0.00')} />
      <Row left="Of which cash from riders" right={formatMoney(f.rider_cash ?? '0.00')} />
      <Row left={<strong>Expected</strong>} right={<strong>{formatMoney(shift.expected_cash ?? f.expected_cash)}</strong>} />
      {shift.counted_cash !== null ? <Row left="Counted" right={formatMoney(shift.counted_cash)} /> : null}
      {shift.cash_difference !== null ? <Row left={<strong>Difference</strong>} right={<strong>{signed(shift.cash_difference)}</strong>} /> : null}
      {shift.close_note ? <div>Reason: {shift.close_note}</div> : null}
      <hr style={S.rule} />
      <div style={{ fontWeight: 700 }}>Sales by method</div>
      {f.by_method.map(method => (
        <Row key={method.method_id} left={`${method.method_name} (${method.count})`} right={formatMoney(method.sales)} />
      ))}
      <Row left="Bills" right={String(f.bill_count)} />
      <Row left="Sales total" right={formatMoney(f.sales_total)} />
    </div>
  );
}

/** "+20", "−50", "0". */
export function signed(value: string): string {
  const paisa = paisaOf(value);
  if (paisa === 0n) return '0';
  return paisa > 0n ? `+${formatMoney(value)}` : `−${formatMoney(value.replace(/^-/, ''))}`;
}
