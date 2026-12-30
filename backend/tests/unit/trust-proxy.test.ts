import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { identityApp } from './helpers/identity-app.js';

/** ADR-0028: behind the web server of the VPS the client's address comes from X-Forwarded-For, but only from this machine. */
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

async function seenIp(trustLoopbackProxy: boolean, remoteAddress: string, forwardedFor: string) {
  const { app } = identityApp(undefined, undefined, { trustLoopbackProxy });
  apps.push(app);
  app.get('/api/test-ip', async request => ({ ip: request.ip }));
  const response = await app.inject({ url: '/api/test-ip', remoteAddress, headers: { 'x-forwarded-for': forwardedFor } });
  return response.json().ip as string;
}

describe('client address behind a web server', () => {
  it('is taken from X-Forwarded-For when the web server runs on this machine', async () => {
    expect(await seenIp(true, '127.0.0.1', '203.0.113.7')).toBe('203.0.113.7');
  });
  it('uses the last address, so a client cannot put an invented one in front', async () => {
    expect(await seenIp(true, '127.0.0.1', '6.6.6.6, 203.0.113.7')).toBe('203.0.113.7');
  });
  it('never believes the header from another machine', async () => {
    expect(await seenIp(true, '192.168.1.50', '6.6.6.6')).toBe('192.168.1.50');
  });
  it('ignores the header without the setting (restaurant server)', async () => {
    expect(await seenIp(false, '127.0.0.1', '6.6.6.6')).toBe('127.0.0.1');
  });
});
