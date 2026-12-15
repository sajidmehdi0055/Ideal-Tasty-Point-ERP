import { describe, expect, it } from 'vitest';
import { assertDemoDatabaseName, DemoLoadRefused } from '../../src/data-import/demo-load.js';
import { BULK_CUSTOMERS,
  DEMO_DEPARTMENTS, DEMO_KITCHENS, DEMO_MENU, DEMO_STAFF, demoStaffPassword, formatStaffTable, parseDemoStaffArgs,
} from '../../src/data-import/demo-staff-pos.js';
import { createUserSchema, ROLES } from '../../src/identity/domain/user.js';
import { createItemSchema } from '../../src/pos/domain/schemas.js';
import { customerCreateSchema } from '../../src/pos/domain/pay-schemas.js';

/** Test-only values; never a real password. */
const GOOD = 'demo-test-pass-1';

describe('demo:staff arguments', () => {
  it('accepts exactly --owner <username>', () => {
    expect(parseDemoStaffArgs(['--owner', 'demo.owner'])).toBe('demo.owner');
  });
  it('refuses anything else (no password argument exists)', () => {
    for (const args of [[], ['--owner'], ['demo.owner'], ['--owner', 'a', 'b'], ['--user', 'a'], ['--owner', '--password'], ['--password', 'x']]) {
      expect(parseDemoStaffArgs(args)).toBeNull();
    }
  });
});

describe('demo:staff password (DEMO_STAFF_PASSWORD only)', () => {
  const refusedWith = (env: Record<string, string | undefined>) => {
    try {
      demoStaffPassword(env);
    } catch (error) {
      expect(error).toBeInstanceOf(DemoLoadRefused);
      return (error as Error).message;
    }
    throw new Error('expected a refusal');
  };

  it('refuses a missing or empty value', () => {
    expect(refusedWith({})).toContain('DEMO_STAFF_PASSWORD is not set');
    expect(refusedWith({ DEMO_STAFF_PASSWORD: '' })).toContain('DEMO_STAFF_PASSWORD is not set');
  });
  it('refuses a value shorter than AUTH_PASSWORD_MIN_LENGTH (default 8) and never echoes it', () => {
    const message = refusedWith({ DEMO_STAFF_PASSWORD: 'seven77' });
    expect(message).toContain('shorter than 8 characters');
    expect(message).not.toContain('seven77');
    expect(refusedWith({ DEMO_STAFF_PASSWORD: GOOD, AUTH_PASSWORD_MIN_LENGTH: '20' })).toContain('shorter than 20 characters');
  });
  it('refuses an invalid AUTH_PASSWORD_MIN_LENGTH and an over-long value', () => {
    expect(refusedWith({ DEMO_STAFF_PASSWORD: GOOD, AUTH_PASSWORD_MIN_LENGTH: 'abc' })).toContain('AUTH_PASSWORD_MIN_LENGTH is not a valid number');
    expect(refusedWith({ DEMO_STAFF_PASSWORD: 'x'.repeat(201) })).toContain('longer than 200');
  });
  it('accepts a long enough value with the configured minimum', () => {
    expect(demoStaffPassword({ DEMO_STAFF_PASSWORD: GOOD })).toEqual({ password: GOOD, minLength: 8 });
    expect(demoStaffPassword({ DEMO_STAFF_PASSWORD: GOOD, AUTH_PASSWORD_MIN_LENGTH: '12' })).toEqual({ password: GOOD, minLength: 12 });
  });
});

describe('demo:staff database guard (reused from demo:load)', () => {
  it('refuses erp_local and any name not ending in _demo or _test', () => {
    expect(() => assertDemoDatabaseName('itp_test')).not.toThrow();
    for (const name of ['erp_local', 'itp_test_x', 'itp']) expect(() => assertDemoDatabaseName(name)).toThrow(DemoLoadRefused);
  });
});

describe('demo:staff data set', () => {
  it('27 staff with unique valid usernames, only assignable roles, never Owner and never the retired Purchaser', () => {
    expect(DEMO_STAFF).toHaveLength(27);
    expect(new Set(DEMO_STAFF.map(person => person.username)).size).toBe(27);
    for (const person of DEMO_STAFF) {
      expect(ROLES).toContain(person.role);
      expect(person.role).not.toBe('OWNER');
      expect(person.role).not.toBe('PURCHASER');
      expect(createUserSchema.safeParse({ username: person.username, display_name: person.display_name, role: person.role, temporary_password: GOOD }).success).toBe(true);
      expect(person.kitchen !== undefined).toBe(person.role === 'KITCHEN');
      expect(person.department !== undefined).toBe(person.role === 'STATION');
      if (person.kitchen) expect(DEMO_KITCHENS).toContain(person.kitchen);
    }
    const stations = DEMO_STAFF.filter(person => person.role === 'STATION').map(person => person.department);
    expect([...stations].sort()).toEqual([...DEMO_DEPARTMENTS].sort());
  });
  it('200 address customers that pass the customer schema, with unique phones', () => {
    expect(BULK_CUSTOMERS).toHaveLength(200);
    expect(new Set(BULK_CUSTOMERS.map(c => c.phone)).size).toBe(200);
    for (const c of BULK_CUSTOMERS) {
      expect(customerCreateSchema.safeParse({ ...c, credit_allowed: false, credit_limit: '0' }).success).toBe(true);
    }
  });

  it('30 menu items that pass the item schema (sizes or one price, unique names)', () => {
    expect(DEMO_MENU).toHaveLength(30);
    expect(new Set(DEMO_MENU.map(item => item.name.toLowerCase())).size).toBe(30);
    const id = '00000000-0000-4000-8000-000000000001';
    for (const item of DEMO_MENU) {
      expect(DEMO_DEPARTMENTS).toContain(item.department);
      const body = { kind: 'ITEM', name: item.name, category_id: id, department_id: id, ...(item.sizes ? { sizes: item.sizes } : { price: item.price }) };
      expect(createItemSchema.safeParse(body).success, item.name).toBe(true);
    }
  });
  it('the staff table shows username, display name and role only', () => {
    const table = formatStaffTable([{ username: 'ali.raza', display_name: 'Ali Raza', role: 'MANAGER', created: true }]);
    expect(table.split('\n')[0]).toMatch(/^Username\s+Display name\s+Role\s+Status$/);
    expect(table).toMatch(/ali\.raza\s+Ali Raza\s+MANAGER\s+new/);
    expect(table.toLowerCase()).not.toContain('password');
  });
});
