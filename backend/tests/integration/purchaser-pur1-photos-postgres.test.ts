import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stripImage } from '../../src/purchaser/domain/image-meta.js';
import { photoForCaller } from '../../src/purchaser/persistence/photo-store.js';
import { orientationApp1 } from '../../src/purchaser/domain/image-meta.js';
import { b, chunk, exif, icc, jpeg, png, riffChunk, vp8, vp8x, webp } from '../helpers/image-fixtures.js';
import { BRANCH, createHarness, key, RECEIVER_CODES } from './helpers/pur1-harness.js';
import { pur1 } from './helpers/pur1-flows.js';

/**
 * PUR-1 bill photos over the API (docs/engineering/pur-1-contract.md 14.2
 * items 12, 12a, 12b, 12d, 12e): checks, stripping on the stored file,
 * serving headers, the caps, who may open a photo, the checksum on every
 * serve and the storage health.
 */
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

describe('PUR-1 bill photos (real PostgreSQL)', () => {
  const h = createHarness('pur1_photos');
  const f = pur1(h);
  let store = '';
  beforeAll(async () => {
    await h.setUp();
    await f.init();
    await h.addUser('Manager', 'MANAGER');
    for (const name of ['Aslam', 'Bilal', 'Cap1', 'Cap2', 'Check']) await h.addUser(name, 'PURCHASER');
    await h.addUser('Keeper', 'STORE_KEEPER', { overrides: RECEIVER_CODES });
    await h.addUser('Keeper2', 'STORE_KEEPER');
    store = (await h.location('STORE')).id;
    const kitchen = (await h.location('KITCHEN')).id;
    await h.addUser('Cook', 'KITCHEN', { kitchen, overrides: RECEIVER_CODES });
    // 21 (Master decision): a Kitchen login holding view_all still gets 404 (rule 2 excludes KITCHEN / STATION).
    await h.addUser('Chef', 'KITCHEN', { kitchen, overrides: [['purchaser.purchase.view_all', 'GRANT']] });
    await h.addUser('Remote', 'PURCHASER', { branch: 'branch-b' });
  });
  afterAll(async () => { await h.tearDown(); });

  const get = (who: string, id: string, headers: Record<string, string> = {}) => h.call(who, 'GET', `/api/purchaser/photos/${id}`, undefined, headers);

  it('checks the type from the bytes, the size, the permission before the body, the parsers (14.2 item 12)', async () => {
    const r = async (who: string, bytes: Buffer, type: string | null) => {
      const response = await h.app().inject({ method: 'POST', url: '/api/purchaser/photos', payload: bytes,
        headers: { authorization: `Bearer ${h.users[who]!.token}`, 'idempotency-key': key(), ...(type ? { 'content-type': type } : {}) } });
      return [response.statusCode, response.json().error];
    };
    const gif = b('GIF89a', Buffer.alloc(30, 1));
    expect(await r('Check', gif, 'image/gif')).toEqual([415, 'PHOTO_TYPE_NOT_ALLOWED']);
    expect(await r('Check', gif, 'image/jpeg')).toEqual([415, 'PHOTO_TYPE_NOT_ALLOWED']);
    expect(await r('Check', b('just text, file named bill.jpg'), 'image/jpeg')).toEqual([415, 'PHOTO_TYPE_NOT_ALLOWED']);
    expect(await r('Check', png(), 'image/jpeg')).toEqual([415, 'PHOTO_TYPE_NOT_ALLOWED']);
    expect(await r('Check', jpeg().subarray(0, 60), 'image/jpeg')).toEqual([400, 'PHOTO_INVALID']);
    expect(await r('Check', webp([vp8x(0x02), vp8()]), 'image/webp')).toEqual([400, 'PHOTO_INVALID']);
    expect(await r('Check', b('{"a":1}'), 'application/json')).toEqual([415, 'PHOTO_TYPE_NOT_ALLOWED']);
    expect(await r('Check', Buffer.alloc(0), null)).toEqual([415, 'PHOTO_TYPE_NOT_ALLOWED']);
    const big = Buffer.concat([jpeg(), Buffer.alloc(5_242_881 - jpeg().length, 0)]);
    const before = await h.count('SELECT count(*) AS n FROM purchaser_photo');
    expect(await r('Check', big, 'image/jpeg')).toEqual([413, 'PHOTO_TOO_LARGE']);
    // 403 before the body is read: a body over the limit still answers 403, not 413.
    expect(await r('Keeper', big, 'image/jpeg')).toEqual([403, 'FORBIDDEN']);
    expect(await h.count('SELECT count(*) AS n FROM purchaser_photo')).toBe(before);
    // A JSON route outside the plugin still parses JSON.
    expect((await h.call('Check', 'GET', '/api/purchaser/orders')).statusCode).toBe(200);
  });

  it('stores a stripped JPEG (no GPS / XMP / comment, orientation APP1 after SOI, ICC kept, ends at EOI) and serves it with no-store, no ETag (14.2 item 12)', async () => {
    const original = b(jpeg([exif(6), icc(), chunkComment()], { tail: b('trailing garbage') }));
    const up = await f.upload('Check', original);
    expect(up.statusCode).toBe(201);
    const photo = up.json().photo;
    expect(photo).toMatchObject({ media_type: 'image/jpeg', width: 640, height: 480 });
    const row = (await h.admin.query('SELECT storage_path, sha256, size_bytes, original_size_bytes FROM purchaser_photo WHERE id = $1', [photo.id])).rows[0];
    expect(row.storage_path).toMatch(new RegExp(`^\\d{4}/\\d{2}/${photo.id}\\.jpg$`));
    const stored = await readFile(join(h.photoDir(), row.storage_path));
    expect(sha(stored)).toBe(row.sha256);
    expect([row.size_bytes, row.original_size_bytes]).toEqual([stored.length, original.length]);
    expect(stored.subarray(0, 2)).toEqual(b(0xff, 0xd8));
    expect(stored.subarray(2, 38)).toEqual(orientationApp1(6));
    expect(stored.includes(Buffer.from('ICC_PROFILE\0', 'latin1'))).toBe(true);
    for (const gone of ['N\0\0\0', 'shot in the bazaar', 'trailing garbage']) expect(stored.includes(Buffer.from(gone, 'latin1'))).toBe(false);
    expect(stored.subarray(-2)).toEqual(b(0xff, 0xd9));
    const served = await get('Check', photo.id, { 'if-none-match': '*' });
    expect(served.statusCode).toBe(200);
    expect(served.rawPayload.equals(stored)).toBe(true);
    expect(served.headers).toMatchObject({
      'content-type': 'image/jpeg', 'content-length': String(stored.length), 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; sandbox", 'cross-origin-resource-policy': 'same-origin',
      'content-disposition': 'inline; filename="photo-x.jpg"',
    });
    expect(served.headers.etag).toBeUndefined();
    expect(served.headers['last-modified']).toBeUndefined();
    expect(served.headers['content-encoding']).toBeUndefined();
    // PNG: text and eXIf removed, CRCs still valid (the stored file parses again).
    const pngUp = await f.upload('Check', png([chunk('tEXt', 'GPS\0Karachi'), chunk('eXIf', 'MM\0*')]), 'image/png');
    expect(pngUp.statusCode).toBe(201);
    const pngRow = (await h.admin.query('SELECT storage_path FROM purchaser_photo WHERE id = $1', [pngUp.json().photo.id])).rows[0];
    const pngStored = await readFile(join(h.photoDir(), pngRow.storage_path));
    expect(pngStored.includes(Buffer.from('tEXt', 'latin1'))).toBe(false);
    expect(stripImage(pngStored, 'image/png').counters.removed.png_text).toBe(0);
    const webpUp = await f.upload('Check', webp([vp8x(0x08), vp8(), riffChunk('EXIF', b('MM\0*', Buffer.alloc(11)))]), 'image/webp');
    expect(webpUp.statusCode).toBe(201);
  });

  it('caps (14.2 item 12a): 12 photos not on a submitted purchase, then 409; 8 attached per purchase over all drafts', async () => {
    const [rice] = await f.products(1);
    const { po } = await f.assignedPo('Cap1', [h.poLine(rice!, '100')]);
    const line = po.lines[0].id;
    const submittedPhotos = [await f.photo('Cap1'), await f.photo('Cap1')];
    await f.recorded('Cap1', f.body(po, [[line, '1', '10']], { photo_ids: submittedPhotos }));
    const draftPhotos = [await f.photo('Cap1'), await f.photo('Cap1'), await f.photo('Cap1'), await f.photo('Cap1')];
    const draft = await f.recorded('Cap1', f.body(po, [[line, '1', '10']], { submit: false, photo_ids: draftPhotos }));
    const replacement = [await f.photo('Cap1'), await f.photo('Cap1')];
    const fields = { ...f.body(po, [[line, '1', '10']], { photo_ids: replacement }), revision: 1 } as Record<string, unknown>;
    delete fields.purchase_order_id;
    delete fields.submit;
    await h.ok('Cap1', 'PUT', `/api/purchaser/purchases/${draft.id}`, fields, 200);
    for (let i = 0; i < 6; i += 1) await f.photo('Cap1');
    const thirteenth = await f.upload('Cap1', f.photoBytes());
    expect([thirteenth.statusCode, thirteenth.json().error]).toEqual([409, 'TOO_MANY_UNUSED_PHOTOS']);
    // 8 attached: 4 + 4 over two drafts, then a 9th refused.
    const { po: po2 } = await f.assignedPo('Cap2', [h.poLine(rice!, '100')]);
    const l2 = po2.lines[0].id;
    const first = [await f.photo('Cap2'), await f.photo('Cap2'), await f.photo('Cap2'), await f.photo('Cap2')];
    const d = await f.recorded('Cap2', f.body(po2, [[l2, '1', '10']], { submit: false, photo_ids: first }));
    const second = [await f.photo('Cap2'), await f.photo('Cap2'), await f.photo('Cap2'), await f.photo('Cap2')];
    const save = (photo_ids: string[], revision: number) => {
      const body = { ...f.body(po2, [[l2, '1', '10']], { photo_ids }), revision } as Record<string, unknown>;
      delete body.purchase_order_id;
      delete body.submit;
      return h.call('Cap2', 'PUT', `/api/purchaser/purchases/${d.id}`, body);
    };
    expect((await save(second, 1)).statusCode).toBe(200);
    const ninth = await f.photo('Cap2');
    const refused = await save([ninth], 2);
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'PHOTO_ATTACH_LIMIT']);
    expect((await save([...first.slice(0, 2), ...second.slice(0, 2)], 2)).statusCode).toBe(200);
    const five = await save([...first, ninth], 3);
    expect([five.statusCode, five.json().error]).toEqual([400, 'TOO_MANY_PHOTOS']);
    const other = await save([submittedPhotos[0]!], 3);
    expect([other.statusCode, other.json().error, other.json().photo_ids]).toEqual([409, 'PHOTO_NOT_USABLE', [submittedPhotos[0]]]);
  });

  it('who opens a photo (14.2 item 12b): uploader, view_all, the receiver while receiving; everyone else 404', async () => {
    const [rice, oil] = await f.products(2);
    const mk = async (lines = [h.poLine(rice!, '10'), h.poLine(oil!, '10')]) => (await f.assignedPo('Aslam', lines)).po;
    const submitWith = async (po: { id: string; lines: { id: string }[] }) => {
      const photo = await f.photo('Aslam');
      const p = await f.recorded('Aslam', f.body(po, [[po.lines[0]!.id, '1', '10']], { photo_ids: [photo] }));
      return { photo, purchase: p };
    };
    const issued = await mk();
    const sIssued = await submitWith(issued);
    const partial = await mk();
    const sPartial = await submitWith(partial);
    expect((await f.receive(partial, store, ['1', '0.5'])).statusCode).toBe(201);
    const received = await submitWith(await mk());
    await h.ok('Manager', 'POST', `/api/purchaser/purchases/${received.purchase.id}/link-receipt`, {
      goods_receipt_id: (await f.receive((await h.ok('Manager', 'GET', `/api/inventory/purchase-orders/${received.purchase.purchase_order_id}`)).json(), store, ['1', '1'])).json().id,
    }, 200);
    const cancelled = await submitWith(await mk());
    await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${cancelled.purchase.id}/cancel`, { reason: 'wrong shop' }, 200);
    const closedPo = await mk();
    const sClosed = await submitWith(closedPo);
    await f.receive(closedPo, store, ['1', '1']);
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${closedPo.id}/close`, { reason: 'done' }, 200);
    const cancelledPo = await mk();
    const sPoCancelled = await submitWith(cancelledPo);
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${cancelledPo.id}/cancel`, { reason: 'stop' }, 200);
    const draftPo = await mk();
    const draftPhoto = await f.photo('Aslam');
    const removedPhoto = await f.photo('Aslam');
    const draft = await f.recorded('Aslam', f.body(draftPo, [[draftPo.lines[0].id, '1', '10']], { submit: false, photo_ids: [draftPhoto] }));
    const viaSave = await f.recorded('Aslam', f.body(draftPo, [[draftPo.lines[0].id, '1', '10']], { submit: false, photo_ids: [removedPhoto] }));
    const keptPhoto = await f.photo('Aslam');
    const saveBody = { ...f.body(draftPo, [[draftPo.lines[0].id, '1', '10']], { photo_ids: [keptPhoto] }), revision: 1 } as Record<string, unknown>;
    delete saveBody.purchase_order_id;
    delete saveBody.submit;
    await h.ok('Aslam', 'PUT', `/api/purchaser/purchases/${viaSave.id}`, saveBody, 200);
    await h.ok('Aslam', 'POST', `/api/purchaser/purchases/${viaSave.id}/submit`, { revision: 2 }, 200);
    const unattached = await f.photo('Aslam');
    const remote = await f.photo('Remote');
    expect(draft.status).toBe('DRAFT');

    const cases: [string, string, Record<string, number>][] = [
      ['issued', sIssued.photo, { Aslam: 200, Manager: 200, Keeper: 200 }],
      ['partial', sPartial.photo, { Aslam: 200, Manager: 200, Keeper: 200 }],
      ['received', received.photo, { Aslam: 200, Manager: 200 }],
      ['cancelled', cancelled.photo, { Aslam: 200, Manager: 200 }],
      ['po closed', sClosed.photo, { Aslam: 200, Manager: 200 }],
      ['po cancelled', sPoCancelled.photo, { Aslam: 200, Manager: 200 }],
      ['draft', draftPhoto, { Aslam: 200 }],
      ['removed by a save', removedPhoto, { Aslam: 200 }],
      ['current after a save', keptPhoto, { Aslam: 200, Manager: 200, Keeper: 200 }],
      ['unattached', unattached, { Aslam: 200 }],
      ['other branch', remote, {}],
    ];
    for (const [name, photo, allowed] of cases) {
      for (const who of ['Aslam', 'Bilal', 'Manager', 'Keeper', 'Keeper2', 'Cook', 'Chef']) {
        const status = (await get(who, photo)).statusCode;
        expect({ name, who, status }).toEqual({ name, who, status: allowed[who] ?? 404 });
      }
    }
    // A STATION login never sees a photo, even with receipt.create in its set (fails closed on the role).
    const station = { userId: h.users.Keeper!.id, role: 'STATION', branchId: BRANCH, permissions: new Set(['receipt.create', 'receipt.view', 'po.view']) };
    expect(await photoForCaller(h.runtime, station, sIssued.photo)).toBeNull();
    // Rule 2 (view_all) fails closed on KITCHEN and STATION too (21, Master decision); the same set as MANAGER opens it.
    const viewAll = new Set(['purchaser.purchase.view_all']);
    for (const role of ['KITCHEN', 'STATION']) {
      expect(await photoForCaller(h.runtime, { userId: h.users.Manager!.id, role, branchId: BRANCH, permissions: viewAll }, sIssued.photo)).toBeNull();
    }
    expect(await photoForCaller(h.runtime, { userId: h.users.Manager!.id, role: 'MANAGER', branchId: BRANCH, permissions: viewAll }, sIssued.photo)).not.toBeNull();
    // The uploader whose purchaser.po.view an Owner denied: 404 (MINOR-12).
    await h.admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'purchaser.po.view', 'DENY', $1)`, [h.users.Aslam!.id]);
    expect((await get('Aslam', draftPhoto)).statusCode).toBe(404);
    await h.admin.query(`DELETE FROM user_permission_override WHERE user_id = $1`, [h.users.Aslam!.id]);
    // The receive dialog lists exactly the current revision's photos.
    const receivable = (await h.ok('Keeper', 'GET', `/api/purchaser/purchase-orders/${draftPo.id}/receivable`)).json();
    expect(receivable.purchases.map((p: { photos: unknown }) => p.photos)).toEqual([[{ id: keptPhoto, position: 1 }]]);
  });

  it('serving is capped at 4 per user and 8 server-wide (429 PHOTO_RATE_LIMITED, Retry-After 1); slots come back; health counts uploads (21)', async () => {
    const photo = await f.photo('Check');
    const serving = h.photoRuntime().serving;
    const hold = (userId: string, n: number) => Array.from({ length: n }, () => {
      const ticket = serving.acquire(userId);
      if ('reason' in ticket) throw new Error('slot refused');
      return ticket;
    });
    const mine = hold(h.users.Check!.id, 4);
    const refused = await get('Check', photo);
    expect([refused.statusCode, refused.headers['retry-after'], refused.json().error]).toEqual([429, '1', 'PHOTO_RATE_LIMITED']);
    expect((await get('Aslam', photo)).statusCode).toBe(404); // another user is not held back by Check's four
    mine.pop()!.release();
    expect((await get('Check', photo)).statusCode).toBe(200);
    for (const ticket of mine) ticket.release();
    const others = [...hold('someone-1', 4), ...hold('someone-2', 4)];
    expect(serving.state).toEqual({ inFlight: 8, users: 2 });
    expect((await get('Check', photo)).statusCode).toBe(429);
    others.pop()!.release();
    expect((await get('Check', photo)).statusCode).toBe(200);
    for (const ticket of others) ticket.release();
    expect(serving.state).toEqual({ inFlight: 0, users: 0 });
    // The details show the uploads in flight as counts only.
    const health = (await h.ok('Owner', 'GET', '/api/health/details')).json();
    expect(health.photo_uploads).toEqual({ in_flight: 0, users: 0 });
  });

  it('a changed file answers 500 PHOTO_INTEGRITY with no image bytes and raises the health flag (14.2 item 12d)', async () => {
    const good = await f.photo('Check');
    const bad = await f.photo('Check');
    const row = (await h.admin.query('SELECT storage_path FROM purchaser_photo WHERE id = $1', [bad])).rows[0];
    const path = join(h.photoDir(), row.storage_path);
    const bytes = await readFile(path);
    bytes[bytes.length - 3] = bytes[bytes.length - 3]! ^ 0xff;
    await writeFile(path, bytes);
    const served = await get('Check', bad);
    expect([served.statusCode, served.json().error]).toEqual([500, 'PHOTO_INTEGRITY']);
    expect(String(served.headers['content-type'])).toMatch(/application\/json/);
    expect((await get('Check', good)).statusCode).toBe(200);
    const health = (await h.ok('Owner', 'GET', '/api/health/details')).json();
    expect(health.photo_storage).toBe('ok');
    expect(health.photo_integrity).toMatchObject({ mismatches: 1, last_photo_id: bad, last_at: expect.any(String) });
    // A missing file: 410.
    const gone = await f.photo('Check');
    const goneRow = (await h.admin.query('SELECT storage_path FROM purchaser_photo WHERE id = $1', [gone])).rows[0];
    await rm(join(h.photoDir(), goneRow.storage_path));
    expect((await get('Check', gone)).json().error).toBe('PHOTO_FILE_MISSING');
  });
});

function chunkComment(): Buffer {
  const text = Buffer.from('shot in the bazaar', 'latin1');
  const header = Buffer.from([0xff, 0xfe, 0, 0]);
  header.writeUInt16BE(text.length + 2, 2);
  return Buffer.concat([header, text]);
}

describe('PUR-1 bill photo limits by configuration (14.2 item 12a): daily bytes, free disk space', () => {
  let free = 10 * 1024 ** 3;
  const h = createHarness('pur1_caps', { photo: { dailyBytes: 1500, freeBytes: async () => free } });
  const f = pur1(h);
  beforeAll(async () => { await h.setUp(); await f.init(); await h.addUser('Aslam', 'PURCHASER'); await h.addUser('Bilal', 'PURCHASER'); });
  afterAll(async () => { await h.tearDown(); });

  it('the configured daily bytes of originals, then 409 PHOTO_DAILY_LIMIT; another uploader unaffected; free space below the floor 507', async () => {
    const size = f.photoBytes().length;
    let accepted = 0;
    for (;;) {
      const r = await f.upload('Aslam', f.photoBytes());
      if (r.statusCode !== 201) {
        expect([r.statusCode, r.json().error]).toEqual([409, 'PHOTO_DAILY_LIMIT']);
        break;
      }
      accepted += 1;
    }
    expect(accepted).toBe(Math.floor(1500 / size));
    expect((await f.upload('Bilal', f.photoBytes())).statusCode).toBe(201);
    free = 5 * 1024 ** 3 - 1;
    const full = await f.upload('Bilal', f.photoBytes());
    expect([full.statusCode, full.json().error]).toEqual([507, 'PHOTO_STORAGE_FULL']);
  });
});

describe('PUR-1 bill photo storage health (14.2 items 12, 12e)', () => {
  let dir = '';
  const h = createHarness('pur1_store', { photoDir: null });
  beforeAll(async () => { await h.setUp(); await h.addUser('Aslam', 'PURCHASER'); });
  afterAll(async () => { await h.tearDown(); if (dir) await rm(dir, { recursive: true, force: true }); });

  it('no folder: photo routes 503, other routes fine; a read-only _probe is not_writable; a link is unsafe; no probe file is left', async () => {
    const up = await h.app().inject({ method: 'POST', url: '/api/purchaser/photos', payload: jpeg(),
      headers: { authorization: `Bearer ${h.users.Aslam!.token}`, 'content-type': 'image/jpeg', 'idempotency-key': key() } });
    expect([up.statusCode, up.json().error]).toEqual([503, 'PHOTO_STORAGE_UNAVAILABLE']);
    expect((await h.call('Aslam', 'GET', '/api/purchaser/photos/00000000-0000-4000-8000-000000000000')).statusCode).toBe(503);
    expect((await h.call('Aslam', 'GET', '/api/purchaser/orders')).statusCode).toBe(200);
    expect((await h.ok('Owner', 'GET', '/api/health/details')).json().photo_storage).toBe('missing');

    const storage = h.photoRuntime().storage;
    dir = await mkdtemp(join(tmpdir(), 'pur1-health-'));
    const folder = join(dir, 'photos');
    const { PhotoStorage } = await import('../../src/purchaser/persistence/photo-storage.js');
    const fresh = new PhotoStorage(folder);
    expect(await fresh.check()).toBe('missing');
    await import('node:fs/promises').then(fs => fs.mkdir(folder));
    expect(await fresh.check()).toBe('ok');
    expect(await readdir(join(folder, '_probe'))).toEqual([]);
    // _probe that cannot take a file (here: a plain file in its place; the server account cannot write in it).
    await rm(join(folder, '_probe'), { recursive: true });
    await writeFile(join(folder, '_probe'), 'not a folder');
    expect(await fresh.check()).toBe('not_writable');
    await rm(join(folder, '_probe'));
    const link = join(dir, 'link');
    await symlink(folder, link);
    expect(await new PhotoStorage(link).check()).toBe('unsafe');
    await import('node:fs/promises').then(fs => fs.mkdir(join(folder, 'sub')));
    expect(await new PhotoStorage(join(link, 'sub')).check()).toBe('unsafe');
    expect(await new PhotoStorage(process.cwd()).check()).toBe('unsafe');
    expect(await new PhotoStorage(folder, { frontendDist: dir }).check()).toBe('unsafe');
    expect(storage.current).toBe('missing');
  });
});
