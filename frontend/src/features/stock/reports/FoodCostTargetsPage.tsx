import { useEffect, useState, type ReactNode } from 'react';
import { Button, EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { LeaveDialog, useLeaveGuard } from '../../../lib/leave-guard';
import { getFoodCostTargets, saveFoodCostTargets } from './api';
import { describeReportError, FOOD_COST_TARGETS_PATH, ReportTabs, useCanOpenReport } from './shared';
import type { FoodCostTargetRow, FoodCostTargets } from './types';

/**
 * Target food cost % per department `/stock/reports/food-cost/targets` (Mahir 6.5, docs/engineering/mahir-6.5-food-cost-contract.md 6, 7).
 * Seen with `item.cost.view`; changed by an Owner or a Manager (PKQ-210: the server's `can_edit`). An empty box = no target, no colour.
 */
export function FoodCostTargetsPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(FOOD_COST_TARGETS_PATH)) {
    return <NoAccessState title="You don't have access to Food cost" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <TargetsScreen />;
}

const shown = (pct: string | null) => (pct ?? '').replace(/\.0$/, '');
/** What is typed as the server's value: undefined = not a % of more than 0 and at most 100 with one decimal at most. */
export function parseTarget(text: string): string | null | undefined {
  const value = text.trim();
  if (value === '') return null;
  return /^\d{1,3}(\.\d)?$/.test(value) && Number(value) > 0 && Number(value) <= 100 ? value : undefined;
}
const sameTarget = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Number(a) === Number(b));

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; targets: FoodCostTargets };

function TargetsScreen() {
  const toast = useToast();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  /** Only the boxes the user touched. */
  const [typed, setTyped] = useState<Record<string, string>>({});
  /** Departments someone else changed since this screen read them (409). */
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let ignore = false;
    getFoodCostTargets().then(
      targets => {
        if (!ignore) setLoad({ status: 'live', targets });
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeReportError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [token]);

  const rows = load.status === 'live' ? load.targets.rows : [];
  const canEdit = load.status === 'live' && load.targets.can_edit;
  const textOf = (row: FoodCostTargetRow) => typed[row.department_id] ?? shown(row.target_pct);
  const edits = rows.map(row => ({ row, value: parseTarget(textOf(row)) })).filter(({ row, value }) => value === undefined || !sameTarget(value, row.target_pct));
  const invalid = edits.some(edit => edit.value === undefined);
  const guard = useLeaveGuard(edits.length > 0);

  async function save() {
    setSaving(true);
    setProblem(null);
    try {
      const targets = await saveFoodCostTargets(
        edits.map(({ row, value }) => ({ department_id: row.department_id, target_pct: value ?? null, expected_pct: row.target_pct })),
      );
      setLoad({ status: 'live', targets });
      setTyped({});
      setChanged(new Set());
      toast.success({ title: 'Target mehfooz ho gaye' });
    } catch (error) {
      await explain(error);
    } finally {
      setSaving(false);
    }
  }

  /** What the user typed always stays; after a conflict the list is read again and the changed departments are marked. */
  async function explain(error: unknown) {
    const code = error instanceof ApiError ? error.code : '';
    if (code !== 'FOOD_COST_TARGET_CHANGED' && code !== 'DEPARTMENT_INACTIVE' && code !== 'POS_DEPARTMENT_NOT_FOUND') {
      setProblem(describeReportError(error));
      return;
    }
    try {
      const targets = await getFoodCostTargets();
      const departments = (error as ApiError).details?.departments as { department_id: string }[] | undefined;
      setLoad({ status: 'live', targets });
      setChanged(new Set((departments ?? []).map(entry => entry.department_id)));
      setProblem(
        code === 'FOOD_COST_TARGET_CHANGED'
          ? 'Is dauran kisi aur ne target badal diya, is liye kuch mehfooz nahi hua. Nishan wale department dekh kar dobara mehfooz karen.'
          : 'Is dauran ek department band ho gaya, is liye kuch mehfooz nahi hua. List dekh kar dobara mehfooz karen.',
      );
    } catch (reloadError) {
      setProblem(`Kuch mehfooz nahi hua, aur list dobara nahi khuli: ${describeReportError(reloadError)}`);
    }
  }

  let body: ReactNode;
  if (load.status === 'loading') body = <LoadingState label="Loading targets…" rows={4} />;
  else if (load.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load the targets"
        message={load.message}
        onRetry={() => {
          setLoad({ status: 'loading' });
          setToken(value => value + 1);
        }}
      />
    );
  } else if (rows.length === 0) body = <EmptyState title="Koi department nahi" message="Pehle POS setup mein department banayen." />;
  else {
    const head = 'border-b border-line bg-canvas-sunken px-3 py-2.5 sm:px-4 text-[11.5px] font-semibold text-ink-muted';
    const cell = 'border-b border-line px-3 py-2.5 sm:px-4';
    body = (
      <section aria-label="Targets" className="overflow-x-auto rounded-card border border-line bg-canvas shadow-card">
        <table className="w-full table-fixed border-separate border-spacing-0 text-[13.5px] tabular-nums" aria-label="Department targets">
          <thead>
            <tr>
              <th scope="col" className={`${head} text-left sm:w-1/2`}>Department</th>
              <th scope="col" className={`${head} w-[142px] text-right sm:w-[30%]`}>Target food cost</th>
              <th scope="col" className={`${head} w-[84px] text-right sm:w-1/5`}>Food items</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => {
              const bad = parseTarget(textOf(row)) === undefined;
              const note = `target-note-${row.department_id}`;
              return (
                <tr key={row.department_id} data-testid={`target-${row.department_id}`}>
                  {/* The note stands under the name, in room the row already has: nothing moves when it appears. */}
                  <th scope="row" className={`${cell} text-left font-bold text-ink`}>
                    {row.department_name}
                    {bad ? (
                      <span id={note} role="alert" className="mt-0.5 block text-xs font-medium text-danger-600">
                        0 se zyada, 100 tak, ek decimal; ya khali.
                      </span>
                    ) : changed.has(row.department_id) ? (
                      <span id={note} className="mt-0.5 block text-xs font-medium text-warning-700">
                        Kisi aur ne badla: ab {row.target_pct === null ? 'khali' : `${shown(row.target_pct)}%`} hai.
                      </span>
                    ) : null}
                  </th>
                  <td className={`${cell} text-right`}>
                    {canEdit ? (
                      <span className="inline-flex items-center gap-2">
                        <input
                          aria-label={`${row.department_name} ka target`}
                          aria-invalid={bad || undefined}
                          aria-describedby={bad || changed.has(row.department_id) ? note : undefined}
                          inputMode="decimal"
                          placeholder="Khali"
                          maxLength={5}
                          value={textOf(row)}
                          disabled={saving}
                          onChange={event => setTyped(current => ({ ...current, [row.department_id]: event.target.value }))}
                          className={`h-10 w-24 rounded-control border bg-canvas px-3 text-right font-semibold text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted ${bad ? 'border-danger-600' : 'border-line-strong'}`}
                        />
                        %
                      </span>
                    ) : row.target_pct === null ? (
                      '–'
                    ) : (
                      `${shown(row.target_pct)}%`
                    )}
                  </td>
                  <td className={`${cell} text-right`}>{row.items}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <PageIntro
        title="Food cost"
        description="Har department ka target food cost %. Khali chhorein to us department mein koi rang nahi aata."
        actions={
          canEdit ? (
            <Button onClick={() => void save()} loading={saving} disabled={edits.length === 0 || invalid}>
              Target mehfooz karo
            </Button>
          ) : null
        }
      />
      {problem ? (
        <p role="alert" className="rounded-control bg-danger-50 px-3.5 py-2.5 text-[13px] font-medium text-danger-700">
          {problem}
        </p>
      ) : null}
      {body}
      <p className="text-[12.5px] text-ink-secondary">
        Tabdeeli kis ne aur kab ki, yeh record mein rehta hai.{load.status === 'live' && !canEdit ? ' Target sirf Owner ya Manager badal sakte hain.' : ''}
      </p>
      <LeaveDialog guard={guard} message="Target mein ki gayi tabdeeli mehfooz nahi hui." />
    </div>
  );
}
