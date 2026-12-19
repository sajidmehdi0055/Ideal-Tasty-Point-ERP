import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { b, exif, icc, jpeg, png, vp8, webp } from '../helpers/image-fixtures.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 4.2 bill files over the API (docs/engineering/mahir-4.2-purchase-bill-contract.md 5.4, 9 "files"):
 * types from the bytes, PDF header and end marker, size, permission before the body, metadata stripped on the stored
 * image, PDF stored as sent, serving headers, the 5-file cap, retry keys, the SHA-256 check on every serve, the
 * free-space floor and branch isolation.
 */
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const TIN = 'a0000000-0000-4000-8000-000000000009';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const pdf = (body = 'BT /F1 12 Tf (Bill 42) Tj ET') => b('%PDF-1.4\n1 0 obj << >> endobj\n', body, '\ntrailer << >>\n%%EOF\n');

const dir = mkdtempSync(join(tmpdir(), 'itp-bill-files-'));
let freeBytes = 100 * 1024 ** 3;
const h = createHarness('mahir42f', { billFiles: { dir, freeBytes: async () => freeBytes } });

describe('bill files (real PostgreSQL, real folder)', () => {
  let bill = '';
  let receiptId = '';
  let otherBill = '';
  beforeAll(async () => {
    await h.setUp();
    const keeper = ['receipt.create', 'receipt.view', 'po.view', 'supplier.view', 'item.view', 'location.view', 'pack_variant.view', 'brand.view', 'uom.view'];
    await h.addUser('Keeper', 'STORE_KEEPER', { overrides: keeper.map(code => [code, 'GRANT'] as [string, 'GRANT']) });
    await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
    const receipt = async (who: string) => {
      const post = async (url: string, body: unknown) => (await h.ok(who, 'POST', url, body)).json();
      const supplier = (await post('/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
      const store = (await post('/api/inventory/locations', { name: uniq('Store'), location_type: 'STORE' })).id;
      const item = await post('/api/inventory/items', { item_name: uniq('Sugar'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
      const brand = await post('/api/inventory/brands', { name: uniq('Brand') });
      const pack = await post('/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: '1' });
      const today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
      return post('/api/inventory/receipts', { supplier_id: supplier, location_id: store, receipt_date: today,
        lines: [{ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity: '1', rate: '250' }] });
    };
    const mine = await receipt('Owner');
    bill = mine.bill.id;
    receiptId = mine.id;
    otherBill = (await receipt('Other')).bill.id;
  }, 120_000);
  afterAll(async () => {
    await h.tearDown();
    await rm(dir, { recursive: true, force: true });
  });

  const upload = async (who: string, bytes: Buffer, type: string | null, key: string | null = randomUUID(), billId = bill) => {
    const response = await h.app.inject({ method: 'POST', url: `/api/inventory/purchase-bills/${billId}/files`, payload: bytes,
      headers: { authorization: `Bearer ${h.users[who]!.token}`, ...(key ? { 'idempotency-key': key } : {}), ...(type ? { 'content-type': type } : {}) } });
    return { status: response.statusCode, body: response.json() as Json };
  };
  const fetchFile = (who: string, fileId: string, billId = bill) => h.call(who, 'GET', `/api/inventory/purchase-bills/${billId}/files/${fileId}`);
  const pathOf = async (fileId: string) => (await h.admin.query('SELECT storage_path FROM purchase_bill_file WHERE id = $1', [fileId])).rows[0].storage_path as string;

  it('refuses wrong types, broken files, too large bodies, a missing key and callers without the permission (before the body)', async () => {
    const before = await h.count('SELECT count(*) AS n FROM purchase_bill_file');
    const gif = b('GIF89a', Buffer.alloc(30, 1));
    expect((await upload('Owner', gif, 'image/gif')).body.error).toBe('BILL_FILE_TYPE_NOT_ALLOWED');
    expect((await upload('Owner', gif, 'image/jpeg')).body.error).toBe('BILL_FILE_TYPE_NOT_ALLOWED');
    expect((await upload('Owner', png(), 'image/jpeg')).body.error).toBe('BILL_FILE_TYPE_NOT_ALLOWED');
    expect((await upload('Owner', pdf(), 'image/png')).body.error).toBe('BILL_FILE_TYPE_NOT_ALLOWED');
    expect((await upload('Owner', b('text named bill.pdf'), 'application/pdf')).body.error).toBe('BILL_FILE_TYPE_NOT_ALLOWED');
    expect(await upload('Owner', b('{"a":1}'), 'application/json')).toMatchObject({ status: 415, body: { error: 'BILL_FILE_TYPE_NOT_ALLOWED' } });
    expect(await upload('Owner', jpeg().subarray(0, 60), 'image/jpeg')).toMatchObject({ status: 400, body: { error: 'BILL_FILE_INVALID' } });
    // A PDF without its end marker in the last 1 KiB (cut off).
    expect(await upload('Owner', b('%PDF-1.4\n', Buffer.alloc(2000, 0x20)), 'application/pdf')).toMatchObject({ status: 400, body: { error: 'BILL_FILE_INVALID' } });
    expect(await upload('Owner', b(pdf(), Buffer.alloc(1100, 0x20)), 'application/pdf')).toMatchObject({ status: 400, body: { error: 'BILL_FILE_INVALID' } });
    const big = Buffer.concat([pdf(), Buffer.alloc(5_242_881 - pdf().length, 0x20)]);
    expect(await upload('Owner', big, 'application/pdf')).toMatchObject({ status: 413, body: { error: 'BILL_FILE_TOO_LARGE' } });
    expect(await upload('Keeper', big, 'application/pdf')).toMatchObject({ status: 403, body: { error: 'FORBIDDEN' } });
    expect(await upload('Owner', pdf(), 'application/pdf', null)).toMatchObject({ status: 400, body: { error: 'INVALID_IDEMPOTENCY_KEY' } });
    expect(await upload('Owner', pdf(), 'application/pdf', randomUUID(), randomUUID())).toMatchObject({ status: 404, body: { error: 'PURCHASE_BILL_NOT_FOUND' } });
    expect(await upload('Owner', pdf(), 'application/pdf', randomUUID(), 'not-a-uuid')).toMatchObject({ status: 404, body: { error: 'PURCHASE_BILL_NOT_FOUND' } });
    // Another branch's bill: 404, nothing stored.
    expect(await upload('Owner', pdf(), 'application/pdf', randomUUID(), otherBill)).toMatchObject({ status: 404, body: { error: 'PURCHASE_BILL_NOT_FOUND' } });
    expect(await h.count('SELECT count(*) AS n FROM purchase_bill_file')).toBe(before);
    // A JSON route outside the plugin still parses JSON.
    expect((await h.call('Owner', 'GET', '/api/inventory/purchase-bills')).statusCode).toBe(200);
  });

  it('stores a stripped JPEG (no EXIF GPS, ICC kept) and serves it inline with no-store, nosniff and sandbox', async () => {
    const original = jpeg([exif(6), icc()], { tail: b('trailing garbage') });
    const up = await upload('Owner', original, 'image/jpeg');
    expect(up.status).toBe(201);
    expect(up.body).toEqual({ id: expect.any(String), media_type: 'image/jpeg', size_bytes: expect.any(Number), created_at: expect.any(String),
      uploaded_by_name: 'Owner Person' });
    const row = (await h.admin.query('SELECT storage_path, sha256, size_bytes, original_size_bytes FROM purchase_bill_file WHERE id = $1', [up.body.id])).rows[0];
    expect(row.storage_path).toMatch(new RegExp(`^\\d{4}/\\d{2}/${up.body.id}\\.jpg$`));
    const stored = await readFile(join(dir, row.storage_path));
    expect(sha(stored)).toBe(row.sha256);
    expect([row.size_bytes, row.original_size_bytes]).toEqual([stored.length, original.length]);
    expect(stored.includes(Buffer.from('GPS'))).toBe(false);
    expect(stored.includes(Buffer.from('trailing garbage'))).toBe(false);
    expect(stored.includes(Buffer.from('ICC_PROFILE'))).toBe(true);
    const served = await fetchFile('Owner', up.body.id);
    expect(served.statusCode).toBe(200);
    expect(served.rawPayload.equals(stored)).toBe(true);
    expect(served.headers).toMatchObject({ 'content-type': 'image/jpeg', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox" });
    expect(String(served.headers['content-disposition'])).toMatch(/^inline; filename="GR-\d{6}-[0-9a-f]{8}\.jpg"$/);
  });

  it('PNG and WebP are accepted; a PDF is stored as sent and served as a download', async () => {
    expect((await upload('Owner', png(), 'image/png')).status).toBe(201);
    const pdfBytes = pdf();
    const up = await upload('Owner', pdfBytes, 'application/pdf');
    expect(up).toMatchObject({ status: 201, body: { media_type: 'application/pdf', size_bytes: pdfBytes.length } });
    expect((await readFile(join(dir, await pathOf(up.body.id)))).equals(pdfBytes)).toBe(true);
    const served = await fetchFile('Owner', up.body.id);
    expect(served.headers['content-type']).toBe('application/pdf');
    expect(String(served.headers['content-disposition'])).toMatch(/^attachment; filename="GR-\d{6}-[0-9a-f]{8}\.pdf"$/);
    // Keeper without purchase.view cannot open it; another branch gets 404.
    expect((await fetchFile('Keeper', up.body.id)).statusCode).toBe(403);
    expect((await fetchFile('Other', up.body.id)).json().error).toBe('BILL_FILE_NOT_FOUND');
    expect((await fetchFile('Owner', up.body.id, otherBill)).json().error).toBe('BILL_FILE_NOT_FOUND');
    expect((await fetchFile('Owner', randomUUID())).statusCode).toBe(404);
    // The receipt's bill lists the files; the bills list counts them.
    const detail = (await h.ok('Owner', 'GET', `/api/inventory/receipts/${receiptId}`)).json();
    expect(detail.bill.files.map((f: Json) => f.media_type)).toEqual(['image/jpeg', 'image/png', 'application/pdf']);
    const listed = (await h.ok('Owner', 'GET', '/api/inventory/purchase-bills?has_files=true')).json();
    expect(listed).toEqual([expect.objectContaining({ bill_id: bill, file_count: 3 })]);
  });

  it('a retry with the same key returns the same file; the same key with other bytes is 409', async () => {
    const key = randomUUID();
    const first = await upload('Owner', pdf('one'), 'application/pdf', key);
    const again = await upload('Owner', pdf('one'), 'application/pdf', key);
    expect(again).toEqual({ status: 200, body: first.body });
    expect(await upload('Owner', pdf('two'), 'application/pdf', key)).toMatchObject({ status: 409, body: { error: 'IDEMPOTENCY_CONFLICT' } });
  });

  it('a stored file changed on disk is never served (500 BILL_FILE_INTEGRITY); a missing one is 410', async () => {
    const rows = (await h.admin.query(`SELECT id, storage_path FROM purchase_bill_file WHERE purchase_bill_id = $1 AND media_type = 'image/png'`, [bill])).rows;
    await writeFile(join(dir, rows[0].storage_path), b(png(), 'x'));
    const served = await fetchFile('Owner', rows[0].id);
    expect(served.statusCode).toBe(500);
    expect(served.json().error).toBe('BILL_FILE_INTEGRITY');
    await rm(join(dir, rows[0].storage_path));
    expect((await fetchFile('Owner', rows[0].id)).statusCode).toBe(410);
  });

  it('the free-space floor refuses with 503; at most 5 files per bill (409 BILL_FILE_LIMIT)', async () => {
    freeBytes = 10;
    try {
      expect(await upload('Owner', pdf('full'), 'application/pdf'))
        .toMatchObject({ status: 503, body: { error: 'BILL_FILE_STORAGE_UNAVAILABLE', reason: 'DISK_FULL' } });
    } finally {
      freeBytes = 100 * 1024 ** 3;
    }
    expect(await h.count('SELECT count(*) AS n FROM purchase_bill_file WHERE purchase_bill_id = $1', [bill])).toBe(4);
    expect((await upload('Owner', webp([vp8()]), 'image/webp')).status).toBe(201);
    expect(await upload('Owner', pdf('six'), 'application/pdf')).toMatchObject({ status: 409, body: { error: 'BILL_FILE_LIMIT', limit: 5 } });
    expect(await h.count('SELECT count(*) AS n FROM purchase_bill_file WHERE purchase_bill_id = $1', [bill])).toBe(5);
  });
});
