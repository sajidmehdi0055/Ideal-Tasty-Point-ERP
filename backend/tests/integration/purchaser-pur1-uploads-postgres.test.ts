import { connect, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { jpeg } from '../helpers/image-fixtures.js';
import { createHarness, key, sleep } from './helpers/pur1-harness.js';
import { pur1 } from './helpers/pur1-flows.js';

/**
 * PUR-1 upload limits over real sockets (docs/engineering/pur-1-contract.md
 * 14.2 items 12a, 12c; re-check N-1): at most 2 uploads processed at once and
 * 1 per user (429 PHOTO_RATE_LIMITED, Retry-After 1), and an absolute body
 * deadline (1 s here instead of 60 s) that frees the slots of a stalled and a
 * trickling upload, so a third upload is never blocked beyond it.
 */
describe('PUR-1 photo upload limits (real HTTP, real PostgreSQL)', () => {
  const h = createHarness('pur1_upl', { photo: { bodyDeadlineMs: 1000, maxConcurrent: 2, maxPerUser: 1 } });
  const f = pur1(h);
  beforeAll(async () => {
    await h.setUp();
    await f.init();
    for (const name of ['Stall', 'Trickle', 'Third', 'Abort', 'Drop1', 'Drop2']) await h.addUser(name, 'PURCHASER');
  });
  afterAll(async () => { await h.tearDown(); });

  /** Sends the headers and the first bytes of a body that is never completed. */
  function slowUpload(who: string, bytes: Buffer): { socket: Socket; closed: Promise<void>; response: () => string } {
    const url = new URL(h.baseUrl());
    const socket = connect(Number(url.port), url.hostname);
    let received = '';
    socket.on('data', chunk => { received += chunk.toString('latin1'); });
    socket.on('error', () => undefined);
    const closed = new Promise<void>(resolve => socket.on('close', () => resolve()));
    socket.write([
      'POST /api/purchaser/photos HTTP/1.1', `Host: ${url.host}`, `Authorization: Bearer ${h.users[who]!.token}`,
      'Content-Type: image/jpeg', `Idempotency-Key: ${key()}`, `Content-Length: ${bytes.length}`, '', '',
    ].join('\r\n'));
    socket.write(bytes.subarray(0, 10));
    return { socket, closed, response: () => received };
  }
  /** Sends the whole request (headers and full body) and destroys the socket at once, before any answer (21, MAJOR-1). */
  function fullThenDrop(who: string, bytes: Buffer): Promise<void> {
    const url = new URL(h.baseUrl());
    const socket = connect(Number(url.port), url.hostname);
    socket.on('error', () => undefined);
    const closed = new Promise<void>(resolve => socket.on('close', () => resolve()));
    socket.write(Buffer.concat([Buffer.from([
      'POST /api/purchaser/photos HTTP/1.1', `Host: ${url.host}`, `Authorization: Bearer ${h.users[who]!.token}`,
      'Content-Type: image/jpeg', `Idempotency-Key: ${key()}`, `Content-Length: ${bytes.length}`, '', '',
    ].join('\r\n'), 'latin1'), bytes]), () => socket.destroy());
    return closed;
  }
  const post = (who: string, bytes: Buffer) => fetch(`${h.baseUrl()}/api/purchaser/photos`, {
    method: 'POST', body: new Uint8Array(bytes),
    headers: { authorization: `Bearer ${h.users[who]!.token}`, 'content-type': 'image/jpeg', 'idempotency-key': key() },
  });
  const state = () => h.photoRuntime().limits.state;

  it('two slow uploads hold both slots; a third user and the stalled user get 429; the deadline frees both (12c)', async () => {
    const bytes = f.photoBytes();
    const stall = slowUpload('Stall', bytes);
    const trickle = slowUpload('Trickle', bytes);
    let sent = 10;
    const timer = setInterval(() => { if (sent < bytes.length - 1) { trickle.socket.write(bytes.subarray(sent, sent + 1)); sent += 1; } }, 100);
    try {
      const until = Date.now() + 2000;
      while (state().inFlight < 2 && Date.now() < until) await sleep(10);
      expect(state()).toEqual({ inFlight: 2, users: 2 });
      const started = Date.now();
      const third = await post('Third', f.photoBytes());
      expect([third.status, third.headers.get('retry-after'), (await third.json()).error]).toEqual([429, '1', 'PHOTO_RATE_LIMITED']);
      const again = await post('Stall', f.photoBytes());
      expect(again.status).toBe(429);
      await Promise.race([Promise.all([stall.closed, trickle.closed]), sleep(3000)]);
      expect(Date.now() - started).toBeLessThan(2500);
      expect(stall.socket.destroyed && trickle.socket.destroyed).toBe(true);
      const freed = Date.now() + 1000;
      while (state().inFlight > 0 && Date.now() < freed) await sleep(10);
      expect(state()).toEqual({ inFlight: 0, users: 0 });
      const later = await post('Third', f.photoBytes());
      expect(later.status).toBe(201);
      expect((await post('Stall', f.photoBytes())).status).toBe(201);
    } finally {
      clearInterval(timer);
      stall.socket.destroy();
      trickle.socket.destroy();
    }
  });

  it('an upload the client aborts frees its slot at once (12a)', async () => {
    const aborted = slowUpload('Abort', f.photoBytes());
    const until = Date.now() + 2000;
    while (state().inFlight < 1 && Date.now() < until) await sleep(10);
    expect(state().inFlight).toBe(1);
    aborted.socket.destroy();
    const freed = Date.now() + 1000;
    while (state().inFlight > 0 && Date.now() < freed) await sleep(10);
    expect(state()).toEqual({ inFlight: 0, users: 0 });
    expect((await post('Abort', f.photoBytes())).status).toBe(201);
  });

  it('a client that sends the full body and drops at once frees its slot; the next upload is 201 (21, build review MAJOR-1)', async () => {
    // The server may still be handling the dropped request: give it time to reach the slot, then wait for the release.
    const settle = async () => {
      await sleep(300);
      const freed = Date.now() + 2000;
      while (state().inFlight > 0 && Date.now() < freed) await sleep(10);
    };
    await fullThenDrop('Drop1', f.photoBytes());
    await settle();
    expect(state()).toEqual({ inFlight: 0, users: 0 });
    expect((await post('Drop1', f.photoBytes())).status).toBe(201);
    // Two users at once (the server-wide slots are 2): both dropped, both slots back, both upload again.
    await Promise.all([fullThenDrop('Drop1', f.photoBytes()), fullThenDrop('Drop2', f.photoBytes())]);
    await settle();
    expect(state()).toEqual({ inFlight: 0, users: 0 });
    const [one, two] = await Promise.all([post('Drop1', f.photoBytes()), post('Drop2', f.photoBytes())]);
    expect([one.status, two.status]).toEqual([201, 201]);
    expect(state()).toEqual({ inFlight: 0, users: 0 });
  });
});

/**
 * 21, re-check MINOR-NEW-1: an absolute send deadline on GET
 * /api/purchaser/photos/:id (1 s here instead of 60 s). A client that asks for
 * a large photo and never reads it keeps the reply from finishing, so it holds
 * a serving slot; the deadline destroys the connection and frees the slot.
 */
describe('PUR-1 photo serving send deadline (real HTTP, real PostgreSQL)', () => {
  const h = createHarness('pur1_srv', { photo: { serveDeadlineMs: 1000, serveMaxConcurrent: 1 } });
  const f = pur1(h);
  beforeAll(async () => {
    await h.setUp();
    await f.init();
    for (const name of ['Reader', 'Other']) await h.addUser(name, 'PURCHASER');
  });
  afterAll(async () => { await h.tearDown(); });

  const serving = () => h.photoRuntime().serving.state;
  const get = (who: string, id: string) => fetch(`${h.baseUrl()}/api/purchaser/photos/${id}`, {
    headers: { authorization: `Bearer ${h.users[who]!.token}` },
  });

  it('a client that never reads a large photo holds its slot until the deadline closes the connection; then others get 200', async () => {
    // Close to the 5 MiB cap, larger than what the loopback socket buffers take while the reader is paused.
    const big = jpeg([], { scan: Buffer.alloc(5_200_000, 0x12) });
    const uploaded = await f.upload('Reader', big);
    expect(uploaded.statusCode).toBe(201);
    const bigId = uploaded.json().photo.id as string;
    const small = await f.photo('Other');
    expect((await get('Other', small)).status).toBe(200);
    expect(serving()).toEqual({ inFlight: 0, users: 0 });

    const url = new URL(h.baseUrl());
    const socket = connect(Number(url.port), url.hostname);
    socket.on('error', () => undefined);
    socket.pause(); // never reads: the reply cannot finish
    const closed = new Promise<void>(resolve => socket.on('close', () => resolve()));
    const started = Date.now();
    socket.write([
      `GET /api/purchaser/photos/${bigId} HTTP/1.1`, `Host: ${url.host}`, `Authorization: Bearer ${h.users.Reader!.token}`, '', '',
    ].join('\r\n'));
    try {
      const until = Date.now() + 2000;
      while (serving().inFlight < 1 && Date.now() < until) await sleep(10);
      await sleep(300);
      // Still held: the reply did not finish; another user is refused by the server-wide cap of 1 here.
      expect(serving()).toEqual({ inFlight: 1, users: 1 });
      const refused = await get('Other', small);
      expect([refused.status, refused.headers.get('retry-after'), (await refused.json()).error]).toEqual([429, '1', 'PHOTO_RATE_LIMITED']);
      // The deadline (1 s from the slot) destroys the connection and frees the slot.
      const freed = Date.now() + 3000;
      while (serving().inFlight > 0 && Date.now() < freed) await sleep(10);
      expect(serving()).toEqual({ inFlight: 0, users: 0 });
      expect(Date.now() - started).toBeGreaterThanOrEqual(900);
      expect(Date.now() - started).toBeLessThan(2500);
      expect((await get('Other', small)).status).toBe(200);
      // Reading now shows a cut reply: the connection ends before the announced length arrived.
      let received = 0;
      socket.on('data', chunk => { received += chunk.length; });
      socket.resume();
      await Promise.race([closed, sleep(3000)]);
      expect(socket.destroyed).toBe(true);
      expect(received).toBeLessThan(big.length);
      // A reader that does read gets the whole large photo within the deadline; the timer is cleared on release.
      const full = await get('Reader', bigId);
      expect(full.status).toBe(200);
      expect((await full.arrayBuffer()).byteLength).toBe(Number(full.headers.get('content-length')));
      expect(serving()).toEqual({ inFlight: 0, users: 0 });
    } finally {
      socket.destroy();
    }
  });
});
