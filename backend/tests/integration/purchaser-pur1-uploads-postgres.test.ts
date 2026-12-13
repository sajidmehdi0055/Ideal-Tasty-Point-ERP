import { connect, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    for (const name of ['Stall', 'Trickle', 'Third', 'Abort']) await h.addUser(name, 'PURCHASER');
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
});
