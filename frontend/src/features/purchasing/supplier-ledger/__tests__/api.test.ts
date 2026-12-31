import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPayment, decideReversal, getSupplierTotal, listPayments, recordCheque } from '../api';

/* Contract 5: the routes, the Idempotency-Key and the summary header. */
const answer = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ...headers } });

function stub(response: () => Response) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => Promise.resolve(url && init ? response() : response()));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('supplier ledger API client', () => {
  it('posts with the key, to the cheque of a payment or of a receiving bill, and to one reversal', async () => {
    const fetchMock = stub(() => answer({}));
    await createPayment({ direction: 'TO_SUPPLIER', supplier_id: 's', amount: '1.00', parts: [{ amount: '1.00', method: 'CASH', cash_from: 'OFFICE' }] }, 'key-1');
    await recordCheque({ source: 'PAYMENT', id: 'p1' }, { outcome: 'CLEARED', part_id: 'x' }, 'key-2');
    await recordCheque({ source: 'RECEIVING', id: 'b1' }, { outcome: 'CLEARED', part_id: 'x' }, 'key-3');
    await decideReversal('p1', 'r1', { decision: 'APPROVE' }, 'key-4');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/inventory/supplier-payments',
      '/api/inventory/supplier-payments/p1/cheque',
      '/api/inventory/supplier-payments/receiving/b1/cheque',
      '/api/inventory/supplier-payments/p1/reversal/r1/decision',
    ]);
    expect(fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))).toEqual(['key-1', 'key-2', 'key-3', 'key-4']);
  });

  it('reads the total only, the summary header, and leaves summary=false out of the query', async () => {
    let fetchMock = stub(() => answer({ balance: '5.00' }));
    await expect(getSupplierTotal('s1')).resolves.toBe('5.00');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/inventory/supplier-balances/s1/total');
    const summary = { waiting: { count: 1, amount: '1.00' }, cheques: { count: 0, amount: '0.00' }, month: { count: 0, amount: '0.00' } };
    fetchMock = stub(() => answer([], { 'X-Supplier-Payment-Summary': JSON.stringify(summary), 'X-Next-Cursor': 'c2' }));
    await expect(listPayments({ state: 'OPEN' }, { limit: 50, summary: true })).resolves.toEqual({ rows: [], nextCursor: 'c2', summary });
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/inventory/supplier-payments?state=OPEN&limit=50&summary=true');
    await listPayments({}, { limit: 50, summary: false });
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/inventory/supplier-payments?limit=50');
  });
});
