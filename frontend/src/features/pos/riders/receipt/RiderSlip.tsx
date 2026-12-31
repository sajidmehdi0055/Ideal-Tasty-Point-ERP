import { formatDateTime, formatTime } from '../../../../lib/format';
import { formatMoney, paisaOf } from '../../money';
import { Lines, Row, S, UrduLine } from '../../pay/receipt/Receipts';
import type { RiderSlip as RiderSlipData } from '../../types';

/**
 * The rider slip (docs/engineering/pos-4-contract.md 13.1, DEFAULT design;
 * 80 mm, POS-3 10.1 mechanism): printed after every hand-over and on reprint.
 * Per order the customer, phone, address and area (Urdu on its own line),
 * then "Collect Rs 1,850" or "PAID — collect nothing"; the change given; the
 * big "BRING BACK" and "Back by". Drawn from the server's RiderSlip.
 */
export function RiderSlipPrint({ slip, header = null, footer = null }: { slip: RiderSlipData; header?: string | null; footer?: string | null }) {
  const change = paisaOf(slip.change_amount);
  return (
    <div style={S.page} data-testid="rider-slip">
      <Lines text={header} title />
      <div style={{ ...S.center, fontWeight: 800, fontSize: '18px', margin: '4px 0' }}>RIDER SLIP {slip.slip_number}</div>
      <div style={{ fontSize: '24px', fontWeight: 800, lineHeight: 1.15 }} data-testid="rider-slip-rider">
        {slip.rider.name}
      </div>
      <div>{slip.rider.phone}</div>
      <div>
        {formatDateTime(slip.handed_at)} · by {slip.handed_by_name}
        {slip.counter_name ? ` · ${slip.counter_name}` : ''}
      </div>
      <hr style={S.rule} />
      {slip.handovers.map(handover => (
        <div key={handover.id} style={{ margin: '4px 0' }} data-testid="rider-slip-order">
          <div style={{ fontWeight: 800, fontSize: '14px' }}>
            Order #{handover.order_number}
            {handover.token_no !== null ? ` · Token ${handover.token_no}` : ''}
          </div>
          <div>{handover.customer_name}</div>
          <div>{handover.customer_phone}</div>
          <div style={{ wordBreak: 'break-word' }}>{handover.delivery_address}</div>
          <div>Area: {handover.area.name}</div>
          <UrduLine text={handover.area.name_ur} />
          {handover.paid_before ? (
            <div style={{ fontWeight: 800, fontSize: '15px' }} data-testid="rider-slip-paid">
              PAID — collect nothing
            </div>
          ) : (
            <div style={{ fontWeight: 800, fontSize: '15px' }} data-testid="rider-slip-collect">
              Collect Rs {formatMoney(handover.amount_due)}
              {handover.delivery_charge && paisaOf(handover.delivery_charge) > 0n ? (
                <span style={{ fontWeight: 400, fontSize: '11px' }}> (incl. delivery {formatMoney(handover.delivery_charge)})</span>
              ) : null}
              {/* Mahir 11.3: the customer may pay digitally instead, at the other rate. */}
              {handover.digital_total && handover.digital_total !== handover.amount_due ? (
                <div data-testid="rider-slip-digital">Card / online: Rs {formatMoney(handover.digital_total)}</div>
              ) : null}
            </div>
          )}
          <hr style={S.rule} />
        </div>
      ))}
      {change > 0n ? <Row left="Change (khula) given" right={`Rs ${formatMoney(slip.change_amount)}`} /> : null}
      <div style={{ ...S.row, fontSize: '22px', fontWeight: 800, marginTop: '4px' }} data-testid="rider-slip-bring-back">
        <span>BRING BACK</span>
        <span style={{ whiteSpace: 'nowrap' }}>Rs {formatMoney(slip.bring_back)}</span>
      </div>
      <div style={{ fontWeight: 700 }}>Back by {formatTime(slip.due_by)}</div>
      <div style={{ marginTop: '16px' }}>Rider ________ Cashier ________</div>
      <hr style={S.rule} />
      <Lines text={footer} />
    </div>
  );
}
