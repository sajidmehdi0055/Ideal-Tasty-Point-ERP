import { afterEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse } from '../../../../test/auth';
import { listTransferPage } from '../../transfers/api';
import { listDemandPage } from '../../demands/api';
import { createReceipt, listReceiptPage } from '../api';
import { isValidCalendarDate } from '../../../../lib/format';
import { checkPositiveDecimal, formatPlainDate, lineIndexFromMessage, multiplyQuantities } from '../helpers';
import { IDEMPOTENCY_KEY_PATTERN, newIdempotencyKey } from '../idempotency';

describe('createReceipt (README "Receipt retry protection")', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the Idempotency-Key header with the JSON body on POST /api/inventory/receipts', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'rcpt-1', lines: [] }, 201));
    vi.stubGlobal('fetch', fetchMock);
    const body = {
      supplier_id: 's',
      location_id: 'l',
      receipt_date: '2026-12-08',
      lines: [{ item_id: 'i', brand_id: 'b', pack_variant_id: 'p', pack_quantity: '2', rate: '5400' }],
    };
    await createReceipt(body, 'key-123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/inventory/receipts');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify(body));
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json', 'Idempotency-Key': 'key-123' });
  });
});

describe('summary headers are ASCII-escaped JSON (security review 2026-12-10)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const urdu = 'دال والا ٹریڈرز';
  // What the server sends: every non-ASCII character as \uXXXX (a header must be ASCII).
  const escaped = (value: unknown) =>
    JSON.stringify(value).replace(/[^\x20-\x7e]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const answer = (header: string, value: unknown) =>
    vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json', [header]: escaped(value) } }));

  it('receipts: the Urdu supplier name of the latest receipt comes back intact', async () => {
    const counts = { total: 1, this_month: 1, against_po: 0, suppliers: 1, latest: { receipt_date: '2026-12-10', supplier_name: urdu } };
    vi.stubGlobal('fetch', answer('X-Receipt-Summary', counts));
    expect((await listReceiptPage({ summary: true })).counts).toEqual(counts);
  });

  it('transfers and demands decode their counts the same way', async () => {
    vi.stubGlobal('fetch', answer('X-Transfer-Summary', { SENT: 1, RECEIVED: 2, CANCELLED: 0 }));
    expect((await listTransferPage({ search: urdu, summary: true })).counts).toEqual({ SENT: 1, RECEIVED: 2, CANCELLED: 0 });
    vi.stubGlobal('fetch', answer('X-Requisition-Summary', { open: 1, waiting_approval: 0, can_send: 1, total: 4 }));
    expect((await listDemandPage({ search: urdu, summary: true })).counts).toEqual({ open: 1, waiting_approval: 0, can_send: 1, total: 4 });
  });
});

describe('receiving helpers', () => {
  it('makes keys the server accepts, a different one each time', () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(a).not.toBe(b);
  });

  it('falls back to getRandomValues where randomUUID is missing (non-secure context)', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => real.getRandomValues(bytes) });
    try {
      expect(newIdempotencyKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('checks decimals like the server (up to 12 digits, 6 decimals, above zero)', () => {
    expect(checkPositiveDecimal('2.5', 'empty')).toEqual({ value: 2_500_000n });
    expect(checkPositiveDecimal('', 'empty')).toEqual({ error: 'empty' });
    expect(checkPositiveDecimal('0', 'empty')).toEqual({ error: 'Must be above zero.' });
    expect('error' in checkPositiveDecimal('1.1234567', 'empty')).toBe(true);
    expect('error' in checkPositiveDecimal('-1', 'empty')).toBe(true);
    expect('error' in checkPositiveDecimal('1e3', 'empty')).toBe(true);
  });

  it('multiplies millionths with 6-decimal rounding, formats plain dates and reads line indexes', () => {
    expect(multiplyQuantities(2_500_000n, 16_000_000n)).toBe(40_000_000n);
    expect(multiplyQuantities(1n, 500_000n)).toBe(1n); // 0.000001 × 0.5 rounds half up
    expect(formatPlainDate('2026-12-05')).toBe('05 Dec 2026');
    expect(isValidCalendarDate('2026-02-30')).toBe(false);
    expect(isValidCalendarDate('2026-02-28')).toBe(true);
    expect(lineIndexFromMessage('lines[3]: item is inactive')).toBe(3);
    expect(lineIndexFromMessage('receipt_date cannot be in the future')).toBeNull();
  });
});
