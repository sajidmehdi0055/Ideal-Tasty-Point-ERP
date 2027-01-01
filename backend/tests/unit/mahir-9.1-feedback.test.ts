import { describe, expect, it } from 'vitest';
import { complaintsCsv, reviewsCsv } from '../../src/pos/domain/feedback-csv.js';
import {
  COMPLAINT_MOVES, COMPLAINT_STATUSES, complaintCreateSchema, complaintFiltersSchema, complaintListSchema, complaintNo, complaintSearch, complaintStepSchema,
  nextComplaintState, reviewCreateSchema, reviewFiltersSchema, type ComplaintRow, type ComplaintState, type ReviewRow,
} from '../../src/pos/domain/feedback-schemas.js';

/** Mahir 9.1 (docs/engineering/mahir-9.1-complaints-reviews-contract.md 2, 5, 7): schemas, moves and CSV without a database. */
const ID = 'e0a8f673-2a55-4c83-8831-a6c4b6358245';
const ID2 = 'e0a8f673-2a55-4c83-8831-a6c4b6358246';
const BASE = { category: 'WRONG_ITEM', priority: 'HIGH', received_via: 'PHONE', subject: 'Ghalat pizza' };
const codeOf = (work: () => unknown): string => {
  try { work(); } catch (error) { return (error as { code: string }).code; }
  return 'OK';
};

describe('complaint body', () => {
  const ok = (extra: object) => complaintCreateSchema.safeParse({ ...BASE, ...extra }).success;
  it('needs only category, priority, received via and subject (R-2)', () => {
    expect(ok({})).toBe(true);
    for (const field of Object.keys(BASE)) expect(complaintCreateSchema.safeParse({ ...BASE, [field]: undefined }).success, field).toBe(false);
  });
  it('is strict: no customer_id, status or unknown value; text limits; items once and only with an order', () => {
    expect([{ customer_id: ID }, { status: 'CLOSED' }, { category: 'PRICE' }, { subject: 'ab' }, { subject: 'x'.repeat(121) }, { description: 'x'.repeat(1001) },
      { description: 'a\nb' }, { contact_name: 'x'.repeat(61) }, { contact_phone: 'abc' }, { order_line_ids: [ID] }, { order_id: ID, order_line_ids: [ID, ID] },
      { order_id: ID, review_id: ID2 }, { due_at: '2026-12-24T10:00' }, { due_at: '0000-01-01T00:00:00Z' }].filter(ok)).toEqual([]);
    expect(ok({ order_id: ID, order_line_ids: [ID, ID2] })).toBe(true);
    expect(ok({ review_id: ID, order_line_ids: [ID] })).toBe(true);
  });
  it('trims text, empty is null, the due time is one moment', () => {
    const parsed = complaintCreateSchema.parse({ ...BASE, subject: '  Thanda khana ', contact_name: '  ', contact_phone: '', due_at: '2026-12-24T10:00:00+05:00' });
    expect(parsed).toMatchObject({ subject: 'Thanda khana', contact_name: null, contact_phone: null, due_at: '2026-12-24T05:00:00.000Z' });
  });
});

describe('review body (R-8)', () => {
  const ok = (body: object) => reviewCreateSchema.safeParse(body).success;
  it('needs a rating of 1 to 5 and an order, a name or a phone', () => {
    expect([{ order_id: ID, food: 5 }, { contact_name: 'Ali', delivery: 1 }, { contact_phone: '0300 1234567', staff: 3 }].every(ok)).toBe(true);
    expect([{ order_id: ID }, { food: 5 }, { contact_name: ' ', food: 5 }, { order_id: ID, food: 0 }, { order_id: ID, food: 6 }, { order_id: ID, food: 2.5 },
      { order_id: ID, food: 3, customer_id: ID }, { order_id: ID, food: 3, remark: 'x'.repeat(501) }].filter(ok)).toEqual([]);
  });
});

describe('filters and search', () => {
  it('dates come together and in order; lists take several values', () => {
    expect(complaintFiltersSchema.safeParse({ from: '2026-12-01' }).success).toBe(false);
    expect(reviewFiltersSchema.safeParse({ from: '2026-12-02', to: '2026-12-01' }).success).toBe(false);
    expect(reviewFiltersSchema.safeParse({ from: '2026-12-01', to: '2026-12-01' }).success).toBe(true);
    expect(complaintListSchema.parse({ status: 'OPEN,OVERDUE', assigned_to: 'none' })).toMatchObject({ status: ['OPEN', 'OVERDUE'], limit: 100 });
    expect(complaintListSchema.safeParse({ limit: '501' }).success).toBe(false);
    expect(complaintFiltersSchema.safeParse({ branch_id: 'x' }).success).toBe(false);
  });
  it('a complaint number with or without SH-, an order number, phone digits, a name', () => {
    expect(complaintSearch('sh-0012')).toEqual({ number: 12, only_complaint: true, phone: null });
    expect(complaintSearch('12')).toEqual({ number: 12, only_complaint: false, phone: null });
    expect(complaintSearch('0300-123')).toEqual({ number: null, only_complaint: false, phone: '0300123' });
    expect(complaintSearch('Ali 123')).toEqual({ number: null, only_complaint: false, phone: null });
    expect([complaintNo(1), complaintNo(12345)]).toEqual(['SH-0001', 'SH-12345']);
  });
});

describe('steps (R-4)', () => {
  const at = (status: ComplaintState['status']): ComplaintState => ({ status, priority: 'LOW', assigned_to: null, due_at: '2026-12-24T05:00:00.000000Z' });
  it('allows exactly the listed moves; the rest is COMPLAINT_STATUS_INVALID', () => {
    for (const from of COMPLAINT_STATUSES) {
      for (const to of COMPLAINT_STATUSES) {
        const code = codeOf(() => nextComplaintState(at(from), { status: to, note: 'Wajah' }));
        expect(`${from} ${to} ${code}`).toBe(`${from} ${to} ${COMPLAINT_MOVES[from].includes(to) ? 'OK' : 'COMPLAINT_STATUS_INVALID'}`);
      }
    }
  });
  it('cancelling and reopening need a note, other steps do not', () => {
    for (const [from, to] of [['OPEN', 'CANCELLED'], ['IN_PROGRESS', 'CANCELLED'], ['RESOLVED', 'IN_PROGRESS'], ['CLOSED', 'IN_PROGRESS'], ['CANCELLED', 'IN_PROGRESS']] as const) {
      expect(codeOf(() => nextComplaintState(at(from), { status: to }))).toBe('COMPLAINT_NOTE_REQUIRED');
    }
    for (const [from, to] of [['OPEN', 'IN_PROGRESS'], ['OPEN', 'RESOLVED'], ['IN_PROGRESS', 'RESOLVED'], ['RESOLVED', 'CLOSED']] as const) {
      expect(nextComplaintState(at(from), { status: to }).status).toBe(to);
    }
  });
  it('finished: only reopening; resolved: notes, but person, due time and priority stay', () => {
    for (const from of ['CLOSED', 'CANCELLED'] as const) expect(codeOf(() => nextComplaintState(at(from), { note: 'x' }))).toBe('COMPLAINT_STATUS_INVALID');
    expect(nextComplaintState(at('RESOLVED'), { note: 'x', priority: 'LOW' })).toEqual(at('RESOLVED'));
    for (const change of [{ priority: 'HIGH' as const }, { assigned_to: ID }, { due_at: null }]) {
      expect(codeOf(() => nextComplaintState(at('RESOLVED'), { note: 'x', ...change }))).toBe('COMPLAINT_STATUS_INVALID');
      expect(codeOf(() => nextComplaintState(at('RESOLVED'), { status: 'CLOSED', ...change }))).toBe('COMPLAINT_STATUS_INVALID');
      expect(nextComplaintState(at('RESOLVED'), { note: 'x', status: 'IN_PROGRESS', ...change })).toMatchObject({ status: 'IN_PROGRESS', ...change });
    }
  });
  it('null clears; the same values again and no note is nothing to save', () => {
    expect(nextComplaintState(at('OPEN'), { due_at: null }).due_at).toBeNull();
    expect(codeOf(() => nextComplaintState(at('OPEN'), {}))).toBe('COMPLAINT_NOTHING_TO_SAVE');
    expect(codeOf(() => nextComplaintState(at('OPEN'), { priority: 'LOW', assigned_to: null, due_at: '2026-12-24T05:00:00.000Z' }))).toBe('COMPLAINT_NOTHING_TO_SAVE');
    expect(complaintStepSchema.safeParse({ note: 'x' }).success).toBe(false);
  });
});

describe('CSV', () => {
  const row: ComplaintRow = {
    id: ID, complaint_no: 'SH-0001', created_at: '2026-12-24T05:00:00.000000Z', order: { id: ID2, order_number: 7 }, contact_name: '=HYPERLINK("x")',
    contact_phone: '+92 300 1234567', category: 'OTHER', subject: 'Kuch, aur', priority: 'LOW', status: 'OPEN', overdue: true, assigned_to: null, due_at: null, version: 1,
  };
  const review: ReviewRow = {
    id: ID, created_at: '2026-12-24T05:00:00.000000Z', order: null, contact_name: 'Ali', contact_phone: null, food: 2, delivery: null, staff: 5, remark: '@x', low: true,
    created_by_name: 'Sana', complaint: null, complaint_made: true,
  };
  it('one row per entry, formulas guarded, empty cells for nothing', () => {
    expect(complaintsCsv([row]).split('\r\n')[1])
      .toBe(`SH-0001,2026-12-24 10:00:00,7,"'=HYPERLINK(""x"")",'+92 300 1234567,OTHER,"Kuch, aur",LOW,OPEN,true,,`);
    // The restaurant's time, not UTC (bug list 8).
    expect(complaintsCsv([{ ...row, due_at: '2026-12-30T21:26:00.000000Z' }])).toMatch(/,2026-12-31 02:26:00\r\n$/);
    expect(reviewsCsv([review]).split('\r\n')[1]).toBe("2026-12-24 10:00:00,,Ali,,2,,5,true,'@x,Sana,true,");
  });
});
