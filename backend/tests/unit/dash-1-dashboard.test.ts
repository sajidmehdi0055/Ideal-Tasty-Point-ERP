import { describe, expect, it } from 'vitest';
import { defaultRolePermissions, PERMISSION_CATALOG } from '../../src/identity/domain/permissions.js';
import { creditNowSql, hourlySalesSql } from '../../src/pos/persistence/dashboard-store.js';
import { REPORT_SQL } from '../../src/pos/persistence/report-sql.js';

/** DASH-1 (docs/engineering/dash-1-contract.md 4, 6). */
describe('the dashboard statements are the report statements, derived from their text', () => {
  it('hourly figures: only the list of days, two columns and the grouping differ from R1_sales', () => {
    const sql = hourlySalesSql(); // throws when an anchor no longer matches
    expect(sql).toContain('FROM unnest($1::uuid[], $2::int[]) AS x(id, back)');
    expect(sql).toContain('AS hour_no,');
    expect(sql).toContain('GROUP BY day_id, hour_no ORDER BY day_id, hour_no;');
    // Every money rule of R1 between the first CTE and the final grouping is still there, word for word.
    const body = (text: string) => text.slice(text.indexOf('  FROM t JOIN pos_order o'), text.lastIndexOf('SELECT '));
    expect(body(sql)).toBe(body(REPORT_SQL.R1_sales));
    for (const line of REPORT_SQL.R1_sales.split('\n').filter(x => /^\s*(count|sum|COALESCE\(sum)\(/.test(x))) expect(sql).toContain(line);
  });
  it('credit as at now: only the first CTE differs from R4_credit', () => {
    const sql = creditNowSql();
    expect(sql).toContain('WITH t AS (SELECT $1::text AS branch_id, clock_timestamp() AS at),');
    const rest = (text: string) => text.slice(text.indexOf('last AS ('));
    expect(rest(sql)).toBe(rest(REPORT_SQL.R4_credit));
  });
});

describe('who starts with the dashboard (PKQ-280, PKQ-284)', () => {
  const codes = ['dashboard.view', 'dashboard.supplier.view'];
  const held = (role: Parameters<typeof defaultRolePermissions>[0]) => codes.filter(code => defaultRolePermissions(role).includes(code));
  it('Owner both, Manager the dashboard, Accountant the supplier figure, nobody else', () => {
    expect(PERMISSION_CATALOG.filter(x => x.group === 'Dashboard').map(x => x.code)).toEqual(codes);
    expect(held('OWNER')).toEqual(codes);
    expect(held('MANAGER')).toEqual(['dashboard.view']);
    expect(held('ACCOUNTANT')).toEqual(['dashboard.supplier.view']);
    for (const role of ['CASHIER', 'KITCHEN', 'STORE_KEEPER', 'STATION'] as const) expect(held(role)).toEqual([]);
  });
});
