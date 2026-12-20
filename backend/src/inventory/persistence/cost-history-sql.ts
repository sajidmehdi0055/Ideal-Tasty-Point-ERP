/**
 * The one SELECT of item_cost_history (Mahir 4.1 5.3 per item; 6.1 the list over all items): columns and joins.
 * A purchase return is read through its return line; its receipt is the receiving the goods came from.
 */
export const COST_HISTORY_COLUMNS = `h.id, h.source, h.created_at, h.created_at::text AS created_at_text, gr.id AS receipt_id,
  to_char(gr.receipt_date, 'YYYY-MM-DD') AS receipt_date, sm.name AS supplier_name, prt.return_number::text AS return_number,
  h.stock_before::text AS stock_before, h.avg_before::text AS avg_before, h.quantity::text AS quantity,
  h.line_value::text AS line_value, h.avg_after::text AS avg_after, u.display_name AS actor_name`;

export const COST_HISTORY_FROM = `item_cost_history h
  LEFT JOIN goods_receipt_line l ON l.id = h.goods_receipt_line_id
  LEFT JOIN purchase_return_line prl ON prl.id = h.purchase_return_line_id
  LEFT JOIN purchase_return prt ON prt.id = prl.purchase_return_id
  LEFT JOIN goods_receipt gr ON gr.id = COALESCE(l.goods_receipt_id, prt.goods_receipt_id)
  LEFT JOIN supplier_master sm ON sm.id = gr.supplier_id
  LEFT JOIN app_user u ON u.id::text = h.actor_id`;
