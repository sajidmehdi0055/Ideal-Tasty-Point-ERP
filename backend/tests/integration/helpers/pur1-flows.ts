import { b, exif, icc, jpeg } from '../../helpers/image-fixtures.js';
import { key, type createHarness } from './pur1-harness.js';

type Harness = ReturnType<typeof createHarness>;
type Product = Awaited<ReturnType<Harness['product']>>;

/** PUR-1 fixtures on the harness: POs assigned through the API, photos, purchase bodies. */
export function pur1(h: Harness) {
  /** An ISSUED PO with the given lines, assigned to `who` (or nobody) by the Manager. */
  async function assignedPo(who: string | null, lines: unknown[], options: { orderDate?: string; supplier?: { id: string; name: string } } = {}) {
    const sup = options.supplier ?? await h.supplier();
    const po = (await h.ok('Manager', 'POST', '/api/inventory/purchase-orders', {
      supplier_id: sup.id, order_date: options.orderDate ?? await h.businessDate(0), lines,
    })).json();
    if (who) await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${po.id}/assign`, { purchaser_id: h.users[who]!.id }, 200);
    const fresh = (await h.ok('Manager', 'GET', `/api/inventory/purchase-orders/${po.id}`)).json();
    return { po: fresh, sup };
  }

  /** A JPEG with EXIF GPS + orientation 6 and an ICC profile, unique per call (a different scan byte). */
  let seq = 0;
  function photoBytes(): Buffer {
    seq += 1;
    return jpeg([exif(6), icc()], { scan: b(0x12, seq & 0xff, (seq >> 8) & 0xff, 0x34) });
  }

  const upload = (who: string, bytes: Buffer, type = 'image/jpeg', k = key()) => h.app().inject({
    method: 'POST', url: '/api/purchaser/photos', payload: bytes,
    headers: { authorization: `Bearer ${h.users[who]!.token}`, 'content-type': type, 'idempotency-key': k },
  });
  async function photo(who: string): Promise<string> {
    const response = await upload(who, photoBytes());
    if (response.statusCode !== 201) throw new Error(`upload: ${response.statusCode} ${response.body}`);
    return response.json().photo.id as string;
  }

  /** A purchase body for `po` (lines: [po line, quantity, rate]). */
  function body(po: { id: string }, lines: [string, string, string][], extra: Record<string, unknown> = {}) {
    return {
      purchase_order_id: po.id, submit: true, shop: { name: 'Chacha Kiryana' }, bill_no: null, purchased_on: extra.purchased_on ?? today,
      payment: 'CASH', no_bill: false, no_bill_reason: null, note: null, photo_ids: [],
      lines: lines.map(([purchase_order_line_id, quantity, rate]) => ({ purchase_order_line_id, quantity, rate })), ...extra,
    };
  }
  let today = '';
  async function init() { today = await h.businessDate(0); }

  const record = (who: string, payload: unknown, k = key()) => h.call(who, 'POST', '/api/purchaser/purchases', payload, { 'idempotency-key': k });
  async function recorded(who: string, payload: unknown, k = key()) {
    const response = await record(who, payload, k);
    if (response.statusCode !== 201) throw new Error(`record: ${response.statusCode} ${response.body}`);
    return response.json();
  }

  /** A receipt of `po` for every line (quantity, rate) with optional purchaser ids. */
  async function receive(po: { id: string; supplier_id: string; lines: { id: string; item_id: string; brand_id: string; pack_variant_id: string }[] },
    store: string, quantities: string[], purchaserIds?: string[], k = key()) {
    return h.call('Keeper', 'POST', '/api/inventory/receipts', {
      supplier_id: po.supplier_id, location_id: store, receipt_date: today, purchase_order_id: po.id,
      lines: po.lines.map((line, i) => ({
        item_id: line.item_id, brand_id: line.brand_id, pack_variant_id: line.pack_variant_id, pack_quantity: quantities[i] ?? '1', rate: '100',
        purchase_order_line_id: line.id,
      })),
      ...(purchaserIds ? { purchaser_purchase_ids: purchaserIds } : {}),
    }, { 'idempotency-key': k });
  }

  return { init, assignedPo, photoBytes, upload, photo, body, record, recorded, receive, today: () => today, products: (n: number) => Promise.all(Array.from({ length: n }, () => h.product('20'))) as Promise<Product[]> };
}
