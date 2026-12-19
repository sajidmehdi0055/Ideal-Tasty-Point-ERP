import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { PgRecipeRepository } from '../../src/inventory/persistence/pg-recipe-repository.js';
import { REFUSED_CHARACTERS } from '../../src/pos/domain/schemas.js';
import { plainText, REFUSED_CHARACTERS as PLATFORM_REFUSED_CHARACTERS } from '../../src/platform/text/plain-text.js';
import {
  diffCounts, diffLines, duplicateLines, quantitySchema, recipeSaveSchema, sameLines, saveModeFor, type RecipeLine,
} from '../../src/inventory/domain/recipe.js';
import { productionCreateSchema } from '../../src/inventory/domain/production.js';

/** RCP-1 / PRD-0 domain rules (docs/engineering/rcp-1-prd-0-contract.md 5.3, 8.1, 8.2, 3.10). */
const cp = (...codes: number[]) => String.fromCodePoint(...codes);
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('free text (8.1, RP-16)', () => {
  it('uses exactly the POS refused-character class', () => {
    // One shared class in platform/text (the former Inventory copy is gone); POS re-exports it.
    expect(PLATFORM_REFUSED_CHARACTERS).toBe(REFUSED_CHARACTERS);
  });

  it('refuses controls, separators, U+2800, bidi controls; keeps ZWNJ / ZWJ / LRM / RLM; strips U+FE0E / U+FE0F; trims; lengths in code points', () => {
    const note = plainText('Note', 3, 10);
    for (const code of [0x07, 0x2028, 0x2029, 0x2800, 0x202e, 0x2066, 0x061c, 0x200b, 0xfeff]) {
      const result = note.safeParse(`ab ${cp(code)} cd`);
      expect({ code, ok: result.success }).toEqual({ code, ok: false });
      if (!result.success) expect(result.error.issues[0]!.message).toMatch(/^Note has a hidden or special character/);
    }
    expect(note.parse(`  ok${cp(0x200c)}${cp(0x200f)}x  `)).toBe(`ok${cp(0x200c)}${cp(0x200f)}x`);
    expect(note.parse(`ok${cp(0xfe0f)}!`)).toBe('ok!');
    expect(note.safeParse('ab').success).toBe(false);
    expect(note.safeParse(`${cp(0x200c)}${cp(0x200c)}${cp(0x200c)}`).success).toBe(false);
    expect(note.parse('ٹیسٹ نوٹ')).toBe('ٹیسٹ نوٹ');
    expect(note.safeParse('x'.repeat(11)).success).toBe(false);
  });
});

describe('recipe rules', () => {
  it('PKQ-26 (5.3): Owner always direct; Manager only for a first version; everyone else waits', () => {
    expect([saveModeFor('OWNER', false), saveModeFor('OWNER', true)]).toEqual(['DIRECT', 'DIRECT']);
    expect([saveModeFor('MANAGER', false), saveModeFor('MANAGER', true)]).toEqual(['DIRECT', 'NEEDS_APPROVAL']);
    for (const role of ['KITCHEN', 'STORE_KEEPER', 'CASHIER', 'PURCHASER']) {
      expect([saveModeFor(role, false), saveModeFor(role, true)]).toEqual(['NEEDS_APPROVAL', 'NEEDS_APPROVAL']);
    }
  });

  it('quantities: up to 6 digits and 6 decimals, > 0, <= 100 000', () => {
    const q = quantitySchema();
    for (const ok of ['1', '0.15', '100000', '0.000001', '99999.999999']) expect(q.safeParse(ok).success).toBe(true);
    for (const bad of ['0', '0.0', '-1', '1e3', '0.1234567', '100000.1', '1000000', ' 1', '', '.5']) expect({ bad, ok: q.safeParse(bad).success }).toEqual({ bad, ok: false });
  });

  it('save body: strict, 0 … 40 lines, "uses no stock" only (and required) without lines; duplicates found by index', () => {
    const line = (n: number) => ({ item_id: ID(n), pack_variant_id: null, quantity: '1' });
    expect(recipeSaveSchema.safeParse({ base_version_id: null, lines: [line(1)] }).success).toBe(true);
    expect(recipeSaveSchema.safeParse({ base_version_id: null, lines: [] }).success).toBe(false);
    expect(recipeSaveSchema.safeParse({ base_version_id: null, lines: [], uses_no_stock: true }).success).toBe(true);
    expect(recipeSaveSchema.safeParse({ base_version_id: null, lines: [line(1)], uses_no_stock: true }).success).toBe(false);
    expect(recipeSaveSchema.safeParse({ base_version_id: null, lines: Array.from({ length: 41 }, (_, i) => line(i + 1)) }).success).toBe(false);
    expect(recipeSaveSchema.safeParse({ base_version_id: null, lines: [line(1)], proposed_role: 'OWNER' }).success).toBe(false);
    expect(duplicateLines([line(1), line(2), line(1)])).toEqual([0, 2]);
    expect(duplicateLines([line(1), line(2)])).toBeNull();
  });

  it('sameLines (3.10): same items, packs and quantities in any order; diff: added / removed / changed by stored base quantity or typed pack', () => {
    const a = [{ item_id: ID(1), pack_variant_id: null, quantity: '0.15', order_types: null }, { item_id: ID(2), pack_variant_id: ID(9), quantity: '1', order_types: null }];
    expect(sameLines([a[1]!, a[0]!], [{ ...a[0]!, quantity: '0.150000' }, a[1]!])).toBe(true);
    expect(sameLines(a, [a[0]!])).toBe(false);
    expect(sameLines(a, [a[0]!, { ...a[1]!, pack_variant_id: null }])).toBe(false);
    const rl = (n: number, base: string, name: string, pack: string | null = null, quantity = base): RecipeLine => ({
      line_no: n, item_id: ID(n), item_code: `ITM-${n}`, item_name: name, item_type: 'RAW_MATERIAL', base_uom: 'kg', pack_variant_id: pack,
      pack_label: pack ? 'BLOCK of 2 kg' : null, quantity, conversion_factor: pack ? '2' : '1', quantity_base: base, order_types: null,
      waste_pct: null, quantity_stock_base: base,
    });
    const base = [rl(1, '0.15', 'Cheese'), rl(2, '1', 'Dough'), rl(3, '0.2', 'Sauce')];
    const next = [rl(1, '0.18', 'Cheese'), rl(2, '1', 'Dough'), rl(4, '0.01', 'Oil')];
    const diff = diffLines(next, base);
    expect(diff.map(d => [d.item_name, d.before_base, d.after_base])).toEqual([['Cheese', '0.15', '0.18'], ['Oil', null, '0.01'], ['Sauce', '0.2', null]]);
    expect(diff[0]).toMatchObject({ before_label: '0.15 kg', after_label: '0.18 kg' });
    expect(diffCounts(diff)).toEqual({ lines_added: 1, lines_removed: 1, lines_changed: 1 });
    // Same base quantity through a pack: still a change (the typed line differs).
    expect(diffLines([rl(1, '2', 'Cheese', ID(9), '1')], [rl(1, '2', 'Cheese')])).toHaveLength(1);
  });
});

describe('production body (8.8, extended in place by Mahir 5.4)', () => {
  const body = (output: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({ mode: 'MANUAL', outputs: [{ item_id: ID(1), ...output }], lines: [{ item_id: ID(3), quantity: '1' }], ...extra });
  it('strict; quantity rules; note plain text 1 … 200', () => {
    expect(productionCreateSchema.safeParse(body({ quantity: '20' })).success).toBe(true);
    expect(productionCreateSchema.safeParse(body({ quantity: '20' }, { recorded_by: ID(2) })).success).toBe(false);
    expect(productionCreateSchema.safeParse(body({ quantity: '0' })).success).toBe(false);
    expect(productionCreateSchema.safeParse(body({ quantity: '1' }, { note: `a${cp(0x2067)}b` })).success).toBe(false);
    expect(productionCreateSchema.safeParse(body({ quantity: '1' }, { note: 'x'.repeat(201) })).success).toBe(false);
  });
});

describe('recipe reads check the user row like the writes (build review Nit-1)', () => {
  const auth = { userId: '11111111-1111-4111-8111-111111111111', role: 'MANAGER', branchId: 'branch-main' };
  const target = '22222222-2222-4222-8222-222222222222';
  /** A pool whose user row is missing: every read must stop at readActor (403) before its own query. */
  function poolWithoutUser() {
    const sql: string[] = [];
    const pool = { query: async (text: string) => { sql.push(text); return { rows: [] }; } } as unknown as Pool;
    return { sql, repository: new PgRecipeRepository(pool) };
  }
  const reads: [string, (r: PgRecipeRepository) => Promise<unknown>][] = [
    ['list', r => r.list({ limit: 50 } as never, auth)],
    ['summary', r => r.summary(auth)],
    ['detail', r => r.detail({ kind: 'MENU', id: target }, auth, { withCost: false, canManage: false, canApprove: false })],
    ['versions', r => r.versions({ kind: 'MENU', id: target }, { limit: 50 } as never, auth)],
    ['review', r => r.review(target, auth, { withCost: false, canManage: false, canApprove: false })],
    ['changes', r => r.changes({ limit: 50 } as never, null, auth)],
    ['rates', r => r.rates([target], auth)],
  ];
  it.each(reads)('%s', async (_name, read) => {
    const { sql, repository } = poolWithoutUser();
    await expect(read(repository)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(sql).toHaveLength(1);
    expect(sql[0]).toMatch(/FROM app_user/);
  });
});
