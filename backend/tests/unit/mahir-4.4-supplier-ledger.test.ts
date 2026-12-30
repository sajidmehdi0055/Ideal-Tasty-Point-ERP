import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { defaultRolePermissions } from '../../src/identity/domain/permissions.js';
import {
  ledgerNumberOf, formatPaymentNumber, statementCells, statementDetails, supplierDecisionSchema, supplierOpeningSchema,
  supplierPaymentInputSchema, supplierPaymentListQuerySchema, supplierStatementQuerySchema, checkPaymentInput, type StatementLineFacts,
  type SupplierStatementData,
} from '../../src/inventory/domain/supplier-ledger.js';
import { mapLedgerGuard } from '../../src/inventory/persistence/pg-supplier-ledger-repository.js';
import { lockScreenText } from '../../src/notifications/push/lock-screen.js';
import { csvFile } from '../../src/platform/text/csv.js';
import { addUser, identityApp } from './helpers/identity-app.js';

/**
 * Mahir parity slice 4.4 (docs/engineering/mahir-4.4-supplier-ledger-contract.md 5, 6) without a database: request
 * schemas, number search, statement texts, CSV safety, the guards' messages, the idempotency key and the Accountant's login.
 */
const SUPPLIER = '1e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const BANK = '2e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const base = { direction: 'TO_SUPPLIER', supplier_id: SUPPLIER, amount: '100', parts: [{ amount: '100', method: 'CASH', cash_from: 'OFFICE' }] };
const apps: FastifyInstance[] = [];
let passwordHash = '';
beforeAll(async () => { passwordHash = await hashPassword('good-password-1'); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

describe('requests (5)', () => {
  it('a payment: strict, a positive decimal string with at most 2 places, text 1 – 60 / 1 – 500', () => {
    const ok = (extra: object) => supplierPaymentInputSchema.safeParse({ ...base, ...extra }).success;
    expect(ok({})).toBe(true);
    for (const amount of ['0', '0.00', '-5', '1.234', '1e3', ' 5', '', '1234567890123']) expect({ amount, ok: ok({ amount }) }).toEqual({ amount, ok: false });
    expect(supplierPaymentInputSchema.safeParse({ ...base, amount: 100 }).success).toBe(false);
    expect(ok({ state: 'COUNTED' })).toBe(false);
    expect(ok({ payment_date: '2026-12-01' })).toBe(false);
    expect(ok({ note: ' ' })).toBe(false);
    expect(ok({ note: 'x'.repeat(501) })).toBe(false);
    const part = (extra: object) => ok({ parts: [{ amount: '100', method: 'CARD', ...extra }] });
    expect([part({ reference: 'x' }), part({ reference: 'x'.repeat(61) }), part({ reference: 'TRX\n1' }), part({ amount: '0' }), part({ amount: 100 }), part({ state: 'COUNTED' })])
      .toEqual([true, false, false, false, false, false]);
    expect([ok({ parts: [] }), ok({ parts: Array(11).fill(base.parts[0]) }), ok({ method: 'CASH' }), ok({ bank_id: BANK })]).toEqual([false, false, false, false]);
    expect(ok({ approver: { username: 'imran', password: 'x', role: 'OWNER' } })).toBe(false);
  });

  it('10.4a A-2, A-4: cash source, account and reference by method, each refusal with its part', () => {
    const refusal = (...parts: object[]) => {
      try {
        const { approver: _approver, ...input } = supplierPaymentInputSchema.parse({ ...base, parts: parts.map(part => ({ amount: '1', ...part })) });
        void _approver;
        checkPaymentInput(input);
        return null;
      } catch (error) {
        const { reason, part_no } = (error as { details: { reason: string; part_no: number } }).details;
        return [reason, part_no];
      }
    };
    const cash = { method: 'CASH', cash_from: 'COUNTER' };
    expect(refusal(cash, { ...cash, cash_from: 'OFFICE' })).toBeNull();
    expect(refusal(cash, { method: 'CASH' })).toEqual(['CASH_FROM_REQUIRED', 2]);
    expect(refusal({ ...cash, reference: 'x' })).toEqual(['REFERENCE_NOT_ALLOWED', 1]);
    expect(refusal({ ...cash, account_id: BANK })).toEqual(['ACCOUNT_NOT_ALLOWED', 1]);
    expect(refusal({ method: 'CARD', account_id: BANK })).toBeNull();
    expect(refusal({ method: 'CARD', account_id: BANK, reference: 'slip 4' })).toBeNull();
    expect(refusal({ method: 'CARD' })).toEqual(['ACCOUNT_REQUIRED', 1]);
    for (const method of ['BANK', 'CHEQUE']) {
      expect(refusal({ method, reference: 'x' })).toEqual(['ACCOUNT_REQUIRED', 1]);
      expect(refusal(cash, cash, { method, account_id: BANK })).toEqual(['REFERENCE_REQUIRED', 3]);
      expect(refusal({ method, account_id: BANK, reference: 'x', cash_from: 'OFFICE' })).toEqual(['CASH_FROM_NOT_ALLOWED', 1]);
      expect(refusal({ method, account_id: BANK, reference: 'x' })).toBeNull();
    }
  });

  it('a decision: the reason exactly with REJECT; the opening balance: first more than 0 without a reason, a correction with one (0 allowed)', () => {
    const decision = (body: object) => supplierDecisionSchema.safeParse(body).success;
    expect([decision({ decision: 'APPROVE' }), decision({ decision: 'REJECT', reason: 'Twice' })]).toEqual([true, true]);
    expect([decision({ decision: 'APPROVE', reason: 'x' }), decision({ decision: 'REJECT' }), decision({ decision: 'REJECT', reason: '  ' })]).toEqual([false, false, false]);
    const opening = (body: object) => supplierOpeningSchema.safeParse({ side: 'WE_OWE', amount: '5', as_of_date: '2026-12-01', expected_version: 0, ...body }).success;
    expect([opening({}), opening({ expected_version: 1, amount: '0', reason: 'Wrong' })]).toEqual([true, true]);
    expect([opening({ amount: '0' }), opening({ reason: 'x' }), opening({ expected_version: 1 }), opening({ amount: '-5' }), opening({ as_of_date: '2026-02-30' })])
      .toEqual([false, false, false, false, false]);
  });

  it('list and statement queries: one state or OPEN, dates in order, unknown keys refused', () => {
    expect(supplierPaymentListQuerySchema.safeParse({ state: 'OPEN', method: 'CHEQUE', summary: 'true', limit: '20' }).success).toBe(true);
    for (const bad of [{ state: 'PAID' }, { date_from: '2026-12-02', date_to: '2026-12-01' }, { branch_id: 'x' }, { cursor: 'abc' }]) {
      expect(supplierPaymentListQuerySchema.safeParse(bad).success).toBe(false);
    }
    expect(supplierStatementQuerySchema.safeParse({ kind: 'OPENING' }).success).toBe(false);
  });
});

describe('numbers and texts (5)', () => {
  it('SP / GR number search', () => {
    expect(formatPaymentNumber('12')).toBe('SP-000012');
    expect(ledgerNumberOf('SP-000012')).toEqual({ source: 'PAYMENT', number: '12' });
    expect(ledgerNumberOf(' gr12 ')).toEqual({ source: 'RECEIVING', number: '12' });
    expect(ledgerNumberOf('000012')).toEqual({ source: null, number: '12' });
    expect(ledgerNumberOf('SP-')).toBeNull();
    expect(ledgerNumberOf('Metro 12')).toBeNull();
  });

  it('D-2, D-4: details name the day a payment was written and the payment a reversal is of', () => {
    const line: StatementLineFacts = { kind: 'PAYMENT', doc_number: '15', direction: 'TO_SUPPLIER', method: 'CHEQUE', bank_name: 'Test Bank', reference: '003401', note: null,
      reason: null, written_on: '15 Dec', supplier_bill_no: null, of_bill_number: null, by: null };
    expect(statementDetails(line)).toBe('Cheque · Test Bank · 003401 · likhi: 15 Dec');
    expect(statementDetails({ ...line, direction: 'FROM_SUPPLIER', method: 'CASH', bank_name: null, reference: null, written_on: null })).toBe('Supplier se wapas mila · Cash');
    expect(statementDetails({ ...line, kind: 'REVERSAL', reason: 'Wrong supplier' })).toBe('SP-000015 ki ulti entry · Wrong supplier');
    // 10.4a: a cash part says from which cash; one line per part of a reversed payment, each naming its part.
    const cash = { ...line, method: 'CASH' as const, cash_from: 'COUNTER' as const, bank_name: null, reference: null, written_on: null };
    expect(statementDetails(cash)).toBe('Cash · Counter');
    expect(statementDetails({ ...cash, kind: 'REVERSAL', reason: 'Twice', in_parts: true })).toBe('SP-000015 ki ulti entry · Cash · Counter · Twice');
    expect(statementDetails({ ...line, kind: 'RETURN', of_bill_number: '131' })).toBe('GR-000131 se');
    expect(statementDetails({ ...line, kind: 'OPENING', note: 'Purana khata' })).toBe('Owner ne likha · Purana khata');
    expect(statementDetails({ ...line, kind: 'BILL', supplier_bill_no: '4410' })).toBe('Bill no. 4410');
  });

  it('CSV: a formula in a reason or reference is text; pending entries under their own heading row', () => {
    const statement: SupplierStatementData = {
      supplier: { id: SUPPLIER, name: 'Metro', type: 'CREDIT', active: true }, brought_forward: { date: '2026-12-01', balance: '-5.00' },
      lines: [{ kind: 'REVERSAL', date: '2026-12-02', number: 'SP-000001', details: '=HYPERLINK("http://x")', up: '10.00', down: null, balance: '5.00' }],
      totals: { up: '10.00', down: '0.00' }, closing_balance: '5.00', current_balance: '5.00', balance_if_all_count: '2.00', opening: null,
      pending: [{ source: 'PAYMENT', id: SUPPLIER, number: 'SP-000002', direction: 'TO_SUPPLIER', supplier: { id: SUPPLIER, name: 'Metro' }, amount: '3.00', method: 'BANK',
        bank_name: 'Test Bank', reference: '+1', note: null, date: '2026-12-03', created_by_name: 'Bilal', created_role: 'CASHIER', created_at: '2026-12-03T00:00:00Z',
        state: 'WAITING_APPROVAL', counted_on: null, decision: null, cheque: null, reversal: null, counted_amount: '0.00', to_clear_amount: '0.00',
        parts: [{ id: SUPPLIER, part_no: 1, amount: '3.00', method: 'BANK', cash_from: null, account_name: 'Test Bank', reference: '+1', state: 'WAITING_APPROVAL', counted_on: null, cheque: null }] }],
      reversals_waiting: [],
    };
    expect(csvFile(['Date', 'What', 'Number', 'Details', 'Up', 'Down', 'Balance'], statementCells(statement)).split('\r\n')).toEqual([
      '\ufeffDate,What,Number,Details,Up,Down,Balance', '2026-12-01,Brought forward,,,,,-5.00',
      `2026-12-02,Reversal,SP-000001,"'=HYPERLINK(""http://x"")",10.00,,5.00`, ',Total,,,10.00,0.00,5.00',
      'Not in the balance yet,State,Number,Details,Amount', '2026-12-03,Waiting for the Owner,SP-000002,Bank · Test Bank · +1,3.00',
      'Reversal waiting for the Owner (still in the balance),State,Number,Details,Amount', '',
    ]);
  });

  it('a lock screen shows the number only: no amount, no supplier', () => {
    const text = lockScreenText({ id: SUPPLIER, event_type: 'supplier.payment_approval_needed', kind: 'ACTION', link: '/x', actions: [], change_seq: '1',
      payload: { kind: 'REVERSAL', payment_number: 'SP-000012', supplier_name: 'Metro', amount: '40000.00' } });
    expect(text).toEqual({ title: 'Payment reversal to approve', body: 'SP-000012' });
  });

  it('the guards: a known prefix becomes its API error without the raw text; anything else stays an unexpected error', () => {
    const raised = (message: string, code = 'P0001') => Object.assign(new Error(message), { code });
    expect(mapLedgerGuard(raised('SUPPLIER_PAYMENT_REVERSAL_EXISTS: raw text'))).toMatchObject({ status: 409, code: 'SUPPLIER_PAYMENT_REVERSAL_EXISTS' });
    expect(String(mapLedgerGuard(raised('SUPPLIER_INACTIVE: raw text')))).not.toContain('raw text');
    // Mahir 10.4a: these two can only be a fault of the software: 500 with a log line.
    for (const fault of ['PAYMENT_PARTS_REQUIRED: x', 'PAYMENT_PARTS_NOT_EQUAL: x'].map(m => raised(m))) expect(mapLedgerGuard(fault)).toBe(fault);
    expect(mapLedgerGuard(raised('OPENING_AFTER_FIRST_ENTRY: … (2026-12-05)'))).toMatchObject({ status: 409, details: { first_entry_date: '2026-12-05' } });
    expect(mapLedgerGuard(raised('SUPPLIER_PAYMENT_OWNER_ONLY: x'))).toMatchObject({ status: 403 });
    for (const other of [raised('Supplier cheque: it must be a cheque of the branch'), raised('SUPPLIER_INACTIVE: x', '23505'), new Error('x')]) expect(mapLedgerGuard(other)).toBe(other);
  });
});

describe('over HTTP without a database', () => {
  it('an Accountant signs in with exactly his codes; a write needs Idempotency-Key; an Owner sends no approver', async () => {
    const ctx = identityApp();
    apps.push(ctx.app);
    addUser(ctx.repository, passwordHash, { username: 'ali.accounts', role: 'ACCOUNTANT' });
    addUser(ctx.repository, passwordHash, { username: 'owner.one' });
    const login = async (username: string) => {
      const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'good-password-1' } });
      return { headers: { authorization: `Bearer ${response.json().access_token}` }, permissions: response.json().user.permissions as string[] };
    };
    const accountant = await login('ali.accounts');
    expect(accountant.permissions).toEqual(defaultRolePermissions('ACCOUNTANT'));
    const pay = (headers: Record<string, string>, payload: object) => ctx.app.inject({ method: 'POST', url: '/api/inventory/supplier-payments', headers, payload });
    for (const key of [undefined, 'has space']) {
      expect((await pay({ ...accountant.headers, ...(key ? { 'idempotency-key': key } : {}) }, base)).json()).toMatchObject({ error: 'INVALID_IDEMPOTENCY_KEY' });
    }
    const owner = await login('owner.one');
    const refused = await pay({ ...owner.headers, 'idempotency-key': randomUUID() }, { ...base, approver: { username: 'imran', password: 'x' } });
    expect({ status: refused.statusCode, error: refused.json().error }).toEqual({ status: 400, error: 'APPROVER_NOT_NEEDED' });
    vi.clearAllMocks();
  });
});
