import { describe, expect, it } from 'vitest';
import { performanceCsv, performanceRows, PERFORMANCE_COLUMNS, riderHubQuerySchema, type RiderCounts } from '../../src/pos/domain/rider-hub.js';

/** Mahir 9.3 (docs/engineering/mahir-9.3-rider-hub-contract.md 2): R-4 percentages and order, R-8 period, AC-5 CSV. */
const rider = (rider_id: string, name: string, settled: number, on_time: number, returned = 0): RiderCounts =>
  ({ rider_id, name, active: true, settled, on_time, returned, avg_round_trip_minutes: settled ? 40 : null });

describe('performance rows (R-4)', () => {
  it('late = the rest; % with one decimal; none settled: null, never 0', () => {
    const [half, third, none] = performanceRows([rider('a', 'A', 0, 0, 2), rider('b', 'B', 3, 1), rider('c', 'C', 2, 1)]);
    expect(half).toMatchObject({ rider_id: 'c', late: 1, on_time_percent: '50.0' });
    expect(third).toMatchObject({ rider_id: 'b', late: 2, on_time_percent: '33.3' });
    expect(none).toMatchObject({ rider_id: 'a', settled: 0, late: 0, on_time_percent: null, returned: 2, avg_round_trip_minutes: null });
  });
  it('best % first (as numbers: 100 before 86), then the name; 0 % before none', () => {
    const rows = performanceRows([rider('1', 'zain', 7, 6), rider('2', 'Nobody', 0, 0, 1), rider('3', 'bilal', 7, 6), rider('4', 'Umar', 1, 1), rider('5', 'Zero', 4, 0)]);
    expect(rows.map(x => [x.name, x.on_time_percent])).toEqual([['Umar', '100.0'], ['bilal', '85.7'], ['zain', '85.7'], ['Zero', '0.0'], ['Nobody', null]]);
  });
});

describe('the period (R-8)', () => {
  const ok = (query: unknown) => riderHubQuerySchema.safeParse(query).success;
  it('both dates, in order, at most 92 days, nothing else', () => {
    expect(ok({ from: '2026-10-01', to: '2026-12-31' })).toBe(true); // 92 days
    expect(ok({ from: '2026-09-30', to: '2026-12-31' })).toBe(false); // 93
    for (const bad of [{}, { from: '2026-12-01' }, { to: '2026-12-01' }, { from: '2026-12-02', to: '2026-12-01' }, { from: '2026-02-30', to: '2026-03-01' },
      { from: '2026-12-01', to: '2026-12-01', branch_id: 'x' }]) expect(ok(bad), JSON.stringify(bad)).toBe(false);
  });
});

describe('the CSV (AC-5)', () => {
  it('fixed columns, no amount or contact; a name that starts a formula is guarded', () => {
    const csv = performanceCsv({ from: '2026-12-01', to: '2026-12-02', riders: performanceRows([rider('b', '=1+1', 7, 6, 1), { ...rider('a', 'Old, one', 0, 0, 1), active: false }]) });
    expect(csv).toBe(`\ufeff${PERFORMANCE_COLUMNS.join(',')}\r\n'=1+1,yes,7,6,1,85.7,1,40\r\n"Old, one",no,0,0,0,,1,\r\n`);
  });
});
