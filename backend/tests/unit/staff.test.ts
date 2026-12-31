import { describe, expect, it } from 'vitest';
import { distinctWords, knownSpelling, leaveSchema, matches, phoneKey, samePerson, staffCreateSchema, staffCsv, staffQuerySchema, type StaffRow } from '../../src/staff/domain/staff.js';

/** Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md 2, 5, 8): the rules without a database. */
const row = (values: Partial<StaffRow> = {}): StaffRow => ({
  id: '00000000-0000-4000-8000-000000000001', name: 'Ali Raza', phone: '0300-0000101', position: { id: '00000000-0000-4000-8000-000000000002', name: 'Cashier' }, department: 'Counter',
  joined_on: '2025-03-01', left_on: null, note: null, version: 1, login: null, rider: null, waiter: null, still_open: [], ...values,
});
const query = (values: Record<string, unknown> = {}) => staffQuerySchema.parse(values);

describe('staff rules', () => {
  it('one number in every spelling; the same person by phone or by name; two people without a phone are not the same', () => {
    for (const phone of ['0300-1234567', '+92 300 1234567', '0092 3001234567', '03001234567']) expect(phoneKey(phone)).toBe('03001234567');
    expect(samePerson({ name: 'A', phone: '+92 300 1234567' }, { name: 'B', phone: '03001234567' })).toBe(true);
    expect(samePerson({ name: 'ali RAZA ', phone: null }, { name: 'Ali Raza', phone: '03001234567' })).toBe(true);
    expect(samePerson({ name: 'A', phone: null }, { name: 'B', phone: null })).toBe(false);
  });
  it('a department keeps the spelling that is there; each word once', () => {
    expect(distinctWords(['Pizza kitchen', 'Counter', 'counter', 'Delivery'])).toEqual(['Pizza kitchen', 'Counter', 'Delivery']);
    expect(knownSpelling('PIZZA kitchen', ['Pizza kitchen'])).toBe('Pizza kitchen');
    expect(knownSpelling('Parking', ['Pizza kitchen'])).toBe('Parking');
  });
  it('filters: state, name, phone in any spelling, department without case', () => {
    expect(matches(row(), query())).toBe(true);
    expect(matches(row({ left_on: '2026-01-01' }), query())).toBe(false);
    expect(matches(row({ left_on: '2026-01-01', still_open: ['LOGIN'] }), query())).toBe(true);
    expect(matches(row({ left_on: '2026-01-01', still_open: ['RIDER'] }), query())).toBe(false);
    expect(matches(row({ left_on: '2026-01-01' }), query({ state: 'left' }))).toBe(true);
    expect(matches(row({ left_on: '2026-01-01' }), query({ state: 'all' }))).toBe(true);
    expect(matches(row(), query({ search: 'raz' }))).toBe(true);
    expect(matches(row(), query({ search: '+92 300 0000' }))).toBe(true);
    expect(matches(row({ phone: null }), query({ search: '0300' }))).toBe(false);
    expect(matches(row(), query({ search: 'zzz' }))).toBe(false);
    expect(matches(row(), query({ department: 'COUNTER' }))).toBe(true);
    expect(matches(row({ department: null }), query({ department: 'Counter' }))).toBe(false);
  });
  it('requests: phone and joining date may be null; unknown keys and impossible dates are refused', () => {
    const body = { name: 'Rashid Ali', position_id: '00000000-0000-4000-8000-000000000002' };
    expect(staffCreateSchema.safeParse(body).success).toBe(true);
    expect(staffCreateSchema.safeParse({ ...body, phone: null, joined_on: null }).success).toBe(true);
    for (const bad of [{ phone: '12' }, { joined_on: '2026-02-30' }, { joined_on: '1949-01-01' }, { salary: '1' }, { name: ' ' }, { rider: 'OLD' }]) {
      expect({ bad, ok: staffCreateSchema.safeParse({ ...body, ...bad }).success }).toEqual({ bad, ok: false });
    }
    expect(leaveSchema.safeParse({ version: 1 }).success).toBe(false);
  });
  it('CSV: empty cells for what is not known, and no cell a spreadsheet would run', () => {
    const lines = staffCsv([row({ name: '=cmd()', phone: '+92 300 1234567' }), row({ phone: null, joined_on: null, department: null })]).split('\r\n');
    expect(lines[1]).toMatch(/^'=cmd\(\),'\+92 300 1234567,Cashier,Counter,2025-03-01,/);
    expect(lines[2]).toBe('Ali Raza,,Cashier,,,,,,,,');
  });
});
