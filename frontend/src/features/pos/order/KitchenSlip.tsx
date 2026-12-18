import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { formatTime } from '../../../lib/format';
import { dineInText, hasTable, referenceText } from '../order-types';
import type { OrderLine, OrderTicket, PosOrder } from '../types';
import { ORDER_TYPE_LABELS, orderHandle, Urdu } from './shared';

/**
 * The department slip printed from the POS (docs/engineering/pos-2-contract.md
 * 11.3, R-27): the fallback when a department screen is down. `window.print()`
 * with an 80 mm slip layout — token / table, order type, department, the
 * ticket's lines with size, add-ons and instruction, and **no prices** (the
 * same rule as the department screen, 3.20: no customer name, phone or
 * address either). No server call (POS-3 adds silent kiosk printing).
 * Mahir 1.5 (F-9): the order's kitchen remark under the header — never its bill remark.
 */
export const SLIP_ROOT_ID = 'pos-kitchen-slip';

const PRINT_CSS = `
@media screen { #${SLIP_ROOT_ID} { display: none; } }
@media print {
  @page { size: 80mm auto; margin: 4mm; }
  body > *:not(#${SLIP_ROOT_ID}) { display: none !important; }
  #${SLIP_ROOT_ID} { display: block; width: 72mm; font-family: system-ui, sans-serif; color: #000; }
}`;

/** The ticket's own lines (ITEM and deal parts on this ticket), with each deal part's deal name. */
export function slipLines(order: PosOrder, ticket: OrderTicket): { line: OrderLine; dealName: string | null }[] {
  const byId = new Map(order.lines.map(line => [line.id, line]));
  return order.lines
    .filter(line => line.ticket_id === ticket.id)
    .map(line => ({ line, dealName: line.parent_line_id ? (byId.get(line.parent_line_id)?.item_name ?? null) : null }));
}

export function KitchenSlip({ order, ticket }: { order: PosOrder; ticket: OrderTicket }) {
  const lines = slipLines(order, ticket);
  const dineIn = dineInText(order.waiter_name, order.covers);
  return (
    <div data-testid="kitchen-slip">
      <p style={{ fontSize: '22pt', fontWeight: 800, margin: 0 }}>{orderHandle(order)}</p>
      <p style={{ fontSize: '10pt', margin: '2pt 0' }}>
        #{order.order_number} · {ORDER_TYPE_LABELS[order.order_type]}
        {hasTable(order) ? ` · Table ${order.table_name ?? ''}` : ''}
      </p>
      {dineIn ? (
        // Mahir 1.4 (D-8, F-11): the waiter and covers.
        <p style={{ fontSize: '11pt', fontWeight: 600, margin: '2pt 0' }} data-testid="slip-dine-in">
          {dineIn}
        </p>
      ) : null}
      {order.order_reference ? (
        // Mahir 1.3 (8.3): the Reference / Car no. (bold for Car Service).
        <p style={{ fontSize: order.order_type === 'CAR_SERVICE' ? '14pt' : '11pt', fontWeight: order.order_type === 'CAR_SERVICE' ? 800 : 600, margin: '2pt 0' }} data-testid="slip-reference">
          {referenceText(order.order_type, order.order_reference)}
        </p>
      ) : null}
      {order.kitchen_remark ? (
        // Mahir 1.5 (D-6, F-9): the order's kitchen remark; never the bill remark (D-7).
        <p style={{ fontSize: '12pt', fontWeight: 700, border: '1px solid #000', padding: '2pt', margin: '4pt 0' }} data-testid="slip-kitchen-remark">
          Remarks: {order.kitchen_remark}
        </p>
      ) : null}
      <p style={{ fontSize: '14pt', fontWeight: 700, margin: '4pt 0' }}>
        {ticket.department_name}
        {ticket.batch_no > 1 ? ' · Added items' : ''}
      </p>
      <p style={{ fontSize: '9pt', margin: '0 0 4pt' }}>Sent {formatTime(ticket.created_at)}</p>
      <hr />
      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {lines.map(({ line, dealName }) => (
          <li key={line.id} style={{ margin: '4pt 0' }}>
            <span style={{ fontSize: '13pt', fontWeight: 700 }}>
              {line.quantity} × {line.item_name}
              {line.size_name && line.size_name !== 'Regular' ? ` (${line.size_name})` : ''}
            </span>
            {line.item_name_ur ? (
              <span style={{ display: 'block', fontSize: '13pt' }}>
                <Urdu>{line.item_name_ur}</Urdu>
              </span>
            ) : null}
            {dealName ? (
              <span style={{ display: 'block', fontSize: '10pt' }}>
                {dealName} · {line.part_label}
              </span>
            ) : null}
            {line.addons.map(addon => (
              <span key={addon.addon_id} style={{ display: 'block', fontSize: '11pt' }}>
                + {addon.name}
              </span>
            ))}
            {line.instruction ? (
              <span style={{ display: 'block', fontSize: '11pt', fontWeight: 700, border: '1px solid #000', padding: '2pt', marginTop: '2pt' }}>
                {line.instruction}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Renders the slip outside the app (print only) and opens the print dialog once; `onDone` after printing. */
export function PrintSlip({ order, ticket, onDone }: { order: PosOrder; ticket: OrderTicket; onDone: () => void }) {
  useEffect(() => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      onDone();
    };
    window.addEventListener('afterprint', finish);
    // After the slip is in the page: print() blocks in most browsers until the dialog closes.
    const timer = window.setTimeout(() => {
      try {
        window.print();
      } finally {
        finish();
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', finish);
    };
  }, [onDone]);
  return createPortal(
    <div id={SLIP_ROOT_ID}>
      <style>{PRINT_CSS}</style>
      <KitchenSlip order={order} ticket={ticket} />
    </div>,
    document.body,
  );
}
