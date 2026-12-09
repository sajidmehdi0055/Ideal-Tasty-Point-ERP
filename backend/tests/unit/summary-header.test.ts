import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { jsonHeaderValue, setSummaryHeader } from '../../src/inventory/api/paging-reply.js';

/** Security review 2026-12-10: summary headers must be ASCII, whatever the names in them. */
describe('jsonHeaderValue / setSummaryHeader', () => {
  const value = { latest: { supplier_name: 'دال والا ٹریڈرز', note: 'Café 🍚 "x"\\y\n' }, total: 3 };

  it('escapes every non-ASCII character and JSON.parse gives the original back', () => {
    const text = jsonHeaderValue(value);
    expect(text).toMatch(/^[\x20-\x7e]*$/);
    expect(text).toContain('\\u062f');
    expect(JSON.parse(text)).toEqual(value);
  });

  it('a reply with an Urdu name in the summary header is 200, not ERR_INVALID_CHAR', async () => {
    const app = Fastify();
    app.get('/x', async (_request, reply) => {
      setSummaryHeader(reply, 'x-receipt-summary', value);
      return [];
    });
    const response = await app.inject({ method: 'GET', url: '/x' });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(String(response.headers['x-receipt-summary']))).toEqual(value);
    await app.close();
  });

  it('without escaping Node refuses the header (the bug this guards against)', async () => {
    const app = Fastify();
    app.get('/x', async (_request, reply) => {
      reply.header('x-receipt-summary', JSON.stringify(value));
      return [];
    });
    expect((await app.inject({ method: 'GET', url: '/x' })).statusCode).toBe(500);
    await app.close();
  });
});

describe('karachiMonthStart (X-Receipt-Summary this_month)', () => {
  it('switches month at midnight Asia/Karachi (UTC+5), not at midnight UTC', async () => {
    const { karachiMonthStart } = await import('../../src/inventory/domain/calendar-date.js');
    expect(karachiMonthStart(new Date('2026-11-30T18:59:59Z'))).toBe('2026-11-01');
    expect(karachiMonthStart(new Date('2026-11-30T19:00:00Z'))).toBe('2026-12-01');
    expect(karachiMonthStart(new Date('2026-12-31T19:00:00Z'))).toBe('2027-01-01');
  });
});
