import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, getButtonClassName, LoadingState, LoadMore, NoAccessState, PageIntro, SearchField, Select } from '../../design-system/components';
import { useCan, useCurrentUser } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatDate } from '../../lib/format';
import { setNavBadge } from '../../lib/nav-badges';
import { useDebouncedValue, usePagedList } from '../../lib/paging';
import { safeStorageGet, safeStorageSet } from '../../lib/safe-storage';
import { listPlaces } from '../pos/api';
import { useNotifications } from '../notifications/NotificationsProvider';
import { presetRange, rangeQuery } from '../stock/sales-usage/range';
import { getRecipeSummary, listRecipeChanges, listRecipes, listSoldWithoutRecipe, type RecipeMode } from './api';
import { describeRecipeError, editorPath, roleLabel, STATUS_TONES, targetTitle } from './messages';
import { quantityLabel } from './lines';
import { RecipeReviewDialog } from './RecipeReview';
import { groupFilterOptions, groupLabel, RecipeGroupsDialog, useRecipeGroups } from './RecipeGroups';
import { SoldWithoutRecipe } from './SoldWithoutRecipe';
import type { RecipeChangeRow, RecipeListRow, RecipeState, RecipeSummary, RecipeTargetKind } from './types';

/**
 * Recipes `/stock/recipes` (docs/engineering/rcp-1-prd-0-contract.md 12.1,
 * 12.3, 5.6): tabs Sizes · Add-ons; header counts from the summary ("212 of
 * 600 sizes have no recipe · 4 changes waiting", Owner: "Review"); chips All ·
 * No recipe (default on a first visit while any are missing) · Waiting · Done
 * and, for `recipe.manage` holders who are not Owners, My changes (the
 * proposer learns the decision there, PKQ-74); department, server search,
 * "Show switched-off items"; paged 50 with "Load more"; ↑ ↓ Enter.
 * POS-6 (pos-6-contract 11): a third tab "Sold without recipe" (`?tab=sold`)
 * with a badge of its default answer's `total_lines` when > 0.
 * Mahir 5.3 (mahir-5.3-batch-recipe-contract.md 4): `mode="BATCH"` lists the
 * branch's WIP items and their batch recipes (`kind=BATCH`) — no size /
 * add-on tabs, no department filter, no "Sold without recipe".
 * Mahir 5.2 (mahir-5.2-recipe-tools-contract.md 4): a group filter (All ·
 * groups · No group, switched-off groups last) and a Group column on every
 * tab; "Recipe groups" opens the groups dialog; the Owner (`data.import`)
 * gets "Import (Excel → CSV)" to the data-import screen.
 */
export function RecipesListPage({ mode = 'MENU' }: { mode?: RecipeMode }) {
  const can = useCan();
  if (!can('recipe.view')) {
    return (
      <NoAccessState
        title={mode === 'BATCH' ? "You don't have access to Batch recipes" : "You don't have access to Recipes"}
        who="an Owner or Manager"
        message={NO_PERMISSION_MESSAGE}
      />
    );
  }
  return <RecipesScreen mode={mode} />;
}

/** `/stock/batch-recipes` (Mahir 5.3). */
export function BatchRecipesListPage() {
  return <RecipesListPage mode="BATCH" />;
}

type Chip = 'ALL' | RecipeState | 'MINE';
const CHIP_KEY = 'itp-recipes-chip';
const BATCH_CHIP_KEY = 'itp-batch-recipes-chip';
const PAGE = 50;

export const APPROVALS_PATH = '/stock/recipe-approvals';

/** Waiting changes of sizes, add-ons and batch recipes (the "Recipe approvals" badge). */
export function waitingCount(summary: RecipeSummary): number {
  // Read defensively: a server before Mahir 5.3 has no `batches`.
  return summary.sizes.waiting + summary.addons.waiting + (summary.batches?.waiting ?? 0);
}

function RecipesScreen({ mode }: { mode: RecipeMode }) {
  const can = useCan();
  const user = useCurrentUser();
  const batch = mode === 'BATCH';
  const chipKey = batch ? BATCH_CHIP_KEY : CHIP_KEY;
  const mayDecide = can('recipe.approve');
  const showMine = can('recipe.manage') && user.role !== 'OWNER';
  const [menuKind, setKind] = useState<RecipeTargetKind>('SIZE');
  const kind: RecipeTargetKind = batch ? 'BATCH' : menuKind;
  const [chosen, setChosen] = useState<Chip | null>(() => {
    const stored = safeStorageGet(sessionStorage, chipKey);
    return stored === 'ALL' || stored === 'MISSING' || stored === 'WAITING' || stored === 'DONE' || (stored === 'MINE' && showMine) ? stored : null;
  });
  const [summary, setSummary] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; value: RecipeSummary }>({ status: 'loading' });
  const [summaryToken, setSummaryToken] = useState(0);
  const [department, setDepartment] = useState('');
  const [departments, setDepartments] = useState<{ value: string; label: string }[]>([]);
  const [search, setSearch] = useState('');
  const [showOff, setShowOff] = useState(false);
  /** Mahir 5.2: '' = all groups, 'none' = no group, else a group id. */
  const [group, setGroup] = useState('');
  const [groupsToken, setGroupsToken] = useState(0);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const groups = useRecipeGroups(groupsToken);
  const term = useDebouncedValue(search.trim(), 250);
  const [params, setParams] = useSearchParams();
  const sold = !batch && params.get('tab') === 'sold';
  const [soldTotal, setSoldTotal] = useState<number | null>(null);
  const onSoldTotal = useCallback((total: number) => setSoldTotal(total), []);

  // POS-6: the "Sold without recipe" badge — the tab's default answer (7 days, all reasons, fixed hidden).
  // While the tab is open it reports the same figure itself. A failed read shows no badge.
  useEffect(() => {
    if (sold || batch) return undefined;
    const span = rangeQuery(presetRange('WEEK'));
    if ('error' in span) return undefined;
    let ignore = false;
    listSoldWithoutRecipe(span).then(
      value => {
        if (!ignore) setSoldTotal(value.total_lines);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [sold, batch]);

  useEffect(() => {
    let ignore = false;
    getRecipeSummary().then(
      value => {
        if (ignore) return;
        setSummary({ status: 'live', value });
        if (mayDecide) setNavBadge(APPROVALS_PATH, waitingCount(value));
      },
      (error: unknown) => {
        if (!ignore) setSummary({ status: 'error', message: describeRecipeError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [summaryToken, mayDecide]);

  // The department filter uses the POS department list (menu.view / pos.setup); without it the select is hidden.
  const mayListDepartments = !batch && (can('menu.view') || can('pos.setup'));
  useEffect(() => {
    if (!mayListDepartments) return undefined;
    let ignore = false;
    listPlaces('departments', { limit: 100 }).then(
      page => {
        if (!ignore) setDepartments(page.rows.map(row => ({ value: row.id, label: row.name })));
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [mayListDepartments]);

  // 10: header counts re-read when a recipe.change_* notification arrives.
  const live = useNotifications();
  const signal = useMemo(
    () => (live?.items ?? []).filter(item => item.event_type.startsWith('recipe.change_')).map(item => `${item.id}:${item.seq}`).join(','),
    [live?.items],
  );
  const [seen, setSeen] = useState(signal);
  if (seen !== signal) {
    setSeen(signal);
    setSummaryToken(value => value + 1);
  }

  const anyMissing = (value: RecipeSummary) => (batch ? (value.batches?.with_recipe ?? 0) < (value.batches?.total_active ?? 0) : value.sizes.missing > 0);
  const chip: Chip | null = chosen ?? (summary.status === 'live' ? (anyMissing(summary.value) ? 'MISSING' : 'ALL') : summary.status === 'error' ? 'ALL' : null);
  const pick = (next: Chip) => {
    setChosen(next);
    safeStorageSet(sessionStorage, chipKey, next);
  };

  const chips: { id: Chip; label: string }[] = [
    { id: 'ALL', label: 'All' },
    { id: 'MISSING', label: 'No recipe' },
    { id: 'WAITING', label: 'Waiting' },
    { id: 'DONE', label: 'Done' },
    ...(showMine ? [{ id: 'MINE' as const, label: 'My changes' }] : []),
  ];

  const listActions = (
    <>
      <Button variant="secondary" onClick={() => setGroupsOpen(true)}>
        Recipe groups
      </Button>
      {can('data.import') ? (
        <Link to={`/admin/import?kind=${batch ? 'batch_recipes' : 'menu_recipes'}`} className={getButtonClassName({ variant: 'secondary' })}>
          Import (Excel → CSV)
        </Link>
      ) : null}
    </>
  );

  let header = <span className="text-ink-muted">Counting…</span>;
  if (summary.status === 'live') {
    const { sizes, addons, batches } = summary.value;
    const waiting = waitingCount(summary.value);
    header = (
      <span data-testid="recipe-summary">
        {batch ? (
          <>
            <strong>{batches?.with_recipe ?? 0}</strong> of {batches?.total_active ?? 0} WIP items have a batch recipe ·{' '}
          </>
        ) : (
          <>
            <strong>{sizes.missing}</strong> of {sizes.total_active} sizes have no recipe · {addons.with_recipe} of {addons.total_active} add-ons have one ·{' '}
          </>
        )}
        <strong>{waiting}</strong> {waiting === 1 ? 'change' : 'changes'} waiting
        {mayDecide && waiting > 0 ? (
          <>
            {' '}
            <Link to={APPROVALS_PATH} className="font-semibold text-primary-700 hover:underline">
              Review
            </Link>
          </>
        ) : null}
      </span>
    );
  } else if (summary.status === 'error') header = <span className="text-danger-700">{summary.message}</span>;

  return (
    <div className="flex flex-col gap-4">
      {batch ? (
        <PageIntro
          title="Batch recipes"
          description="What one batch of each prepared (WIP) item — dough, gravy, masala — uses from stock, with waste % and the cost of a batch."
          actions={listActions}
        />
      ) : (
        <PageIntro
          title="Recipes"
          description="What each menu size and add-on uses from stock. Every size needs a recipe before sales can reduce stock."
          actions={listActions}
        />
      )}
      <p className="text-[13.5px] text-ink">{header}</p>
      {batch ? null : (
      <div role="tablist" aria-label="Recipe targets" className="flex gap-1.5 border-b border-line">
        {(['SIZE', 'ADDON'] as const).map(option => (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={!sold && kind === option}
            onClick={() => {
              setKind(option);
              if (sold) setParams({});
            }}
            className={`-mb-px border-b-2 px-3 py-2 text-[13.5px] font-semibold ${!sold && kind === option ? 'border-action text-ink' : 'border-transparent text-ink-secondary hover:text-ink'}`}
          >
            {option === 'SIZE' ? 'Sizes' : 'Add-ons'}
          </button>
        ))}
        <button
          type="button"
          role="tab"
          aria-selected={sold}
          onClick={() => setParams({ tab: 'sold' })}
          className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13.5px] font-semibold ${sold ? 'border-action text-ink' : 'border-transparent text-ink-secondary hover:text-ink'}`}
        >
          Sold without recipe
          {soldTotal !== null && soldTotal > 0 ? (
            <span data-testid="sold-badge">
              <Badge tone="danger">{soldTotal}</Badge>
            </span>
          ) : null}
        </button>
      </div>
      )}
      {sold ? <SoldWithoutRecipe onDefaultTotal={onSoldTotal} /> : null}
      {!sold ? (
        <div className="flex flex-wrap items-end gap-3">
          <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
            {chips.map(entry => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={chip === entry.id}
                onClick={() => pick(entry.id)}
                className={`min-h-9 rounded-full border px-3.5 text-[13px] font-semibold ${
                  chip === entry.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
                }`}
              >
                {entry.label}
              </button>
            ))}
          </div>
          {chip !== 'MINE' ? (
            <>
              {kind === 'SIZE' && departments.length > 0 ? (
                <div className="w-[190px]">
                  <Select label="Department" options={[{ value: '', label: 'All departments' }, ...departments]} value={department} onChange={event => setDepartment(event.target.value)} />
                </div>
              ) : null}
              {groups.status === 'live' ? (
                <div className="w-[190px]">
                  <Select label="Recipe group" options={groupFilterOptions(groups.groups)} value={group} onChange={event => setGroup(event.target.value)} />
                </div>
              ) : null}
              <SearchField
                label="Search recipes"
                placeholder={batch ? 'WIP item or code' : 'Item, size or code'}
                value={search}
                onChange={event => setSearch(event.target.value)}
                onClear={() => setSearch('')}
                className="w-[260px]"
              />
              <label className="flex h-10 items-center gap-2 text-[13px] font-semibold text-ink">
                <input type="checkbox" checked={showOff} onChange={event => setShowOff(event.target.checked)} className="h-4 w-4 accent-action" />
                Show switched-off items
              </label>
            </>
          ) : null}
        </div>
      ) : null}
      {sold ? null : chip === null ? (
        <LoadingState label="Loading recipes…" rows={5} />
      ) : chip === 'MINE' ? (
        <MyChanges />
      ) : (
        <RecipeRows
          kind={kind}
          state={chip === 'ALL' ? undefined : chip}
          department={kind === 'SIZE' ? department : ''}
          group={group}
          search={term}
          showOff={showOff}
        />
      )}
      {groupsOpen ? (
        <RecipeGroupsDialog
          canManage={can('recipe.manage')}
          onClose={() => {
            setGroupsOpen(false);
            setGroupsToken(value => value + 1);
          }}
        />
      ) : null}
    </div>
  );
}

function stateBadge(row: RecipeListRow) {
  const version = row.active_version;
  return (
    <span className="flex flex-wrap gap-1.5">
      {!version ? (
        <Badge tone="danger" dot>
          No recipe
        </Badge>
      ) : version.uses_no_stock ? (
        <Badge tone="neutral">Uses no stock</Badge>
      ) : (
        <Badge tone="success">
          v{version.version_no} · {version.line_count} {version.line_count === 1 ? 'item' : 'items'}
        </Badge>
      )}
      {row.waiting_change ? (
        <Badge tone="warning" dot>
          Waiting approval
        </Badge>
      ) : null}
    </span>
  );
}

function RecipeRows({
  kind,
  state,
  department,
  group,
  search,
  showOff,
}: {
  kind: RecipeTargetKind;
  state: RecipeState | undefined;
  department: string;
  group: string;
  search: string;
  showOff: boolean;
}) {
  const batch = kind === 'BATCH';
  const navigate = useNavigate();
  const query = { kind, state, department_id: department || undefined, group_id: group || undefined, search: search || undefined, ...(showOff ? { active: false } : {}) };
  const key = JSON.stringify(query);
  const load = useCallback((cursor: string | null) => listRecipes({ ...(JSON.parse(key) as typeof query), limit: PAGE, cursor }), [key]);
  const { state: list, loadMore, retry } = usePagedList<RecipeListRow>(key, load, describeRecipeError);

  if (list.status === 'loading') return <LoadingState label="Loading recipes…" rows={5} />;
  if (list.status === 'error') return <ErrorState title="Couldn't load recipes" message={list.message} onRetry={retry} />;
  if (list.rows.length === 0) {
    return (
      <EmptyState
        title={state === 'MISSING' ? (batch ? 'Every WIP item here has a batch recipe' : 'Every size here has a recipe') : 'Nothing here'}
        message={
          search || department || group
            ? 'Nothing matches your search or filter.'
            : batch
              ? 'WIP / semi-finished items appear here as they are added to the item list.'
              : 'Menu sizes and add-ons appear here as POS setup adds them.'
        }
      />
    );
  }

  const open = (row: RecipeListRow) => navigate(editorPath(row.target));
  function onKeyDown(event: KeyboardEvent<HTMLTableRowElement>, row: RecipeListRow) {
    if (event.key === 'Enter') open(row);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const sibling = event.key === 'ArrowDown' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
      if (sibling instanceof HTMLElement) sibling.focus();
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-card border border-line bg-canvas">
        <table className="w-full border-collapse text-[13px]" aria-label={batch ? 'Batch recipes' : 'Recipes'}>
          <thead>
            <tr className="border-b border-line bg-canvas-sunken text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">
              <th className="px-4 py-2">{batch ? 'WIP item' : kind === 'SIZE' ? 'Item' : 'Add-on group'}</th>
              <th className="px-3 py-2">{batch ? 'Output per batch' : kind === 'SIZE' ? 'Size' : 'Add-on'}</th>
              {kind === 'SIZE' ? <th className="px-3 py-2">Department</th> : null}
              <th className="px-3 py-2">Group</th>
              <th className="px-3 py-2">Recipe</th>
              <th className="px-3 py-2">Last change</th>
            </tr>
          </thead>
          <tbody>
            {list.rows.map(row => {
              const last = row.waiting_change?.proposed_at ?? row.active_version?.effective_from ?? null;
              return (
                <tr
                  key={row.target.id}
                  tabIndex={0}
                  onClick={() => open(row)}
                  onKeyDown={event => onKeyDown(event, row)}
                  className="cursor-pointer border-b border-line hover:bg-canvas-hover focus-visible:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                  data-testid={`recipe-row-${row.target.id}`}
                  aria-label={`${targetTitle(row.target)}${row.active_version ? '' : ', no recipe'}`}
                >
                  <td className="px-4 py-2">
                    <span className="font-semibold text-ink">{row.target.item_name}</span>
                    {row.target.item_name_ur ? (
                      <span dir="rtl" lang="ur" className="ml-2 text-[12px] text-ink-muted">
                        {row.target.item_name_ur}
                      </span>
                    ) : null}
                    {!row.target.active ? <span className="ml-2 text-[11.5px] text-ink-muted">(switched off)</span> : null}
                  </td>
                  {batch ? (
                    <td className="px-3 py-2 tabular-nums text-ink" data-testid={`output-${row.target.id}`}>
                      {row.active_version?.output_quantity ? quantityLabel(row.active_version.output_quantity, row.target.name) : '—'}
                    </td>
                  ) : (
                    <td className="px-3 py-2 text-ink">{row.target.name}</td>
                  )}
                  {kind === 'SIZE' ? <td className="px-3 py-2 text-ink-secondary">{row.target.department_name ?? '—'}</td> : null}
                  <td className="px-3 py-2 text-ink-secondary" data-testid={`group-${row.target.id}`}>
                    {row.group ? groupLabel(row.group) : '—'}
                  </td>
                  <td className="px-3 py-2">{stateBadge(row)}</td>
                  <td className="px-3 py-2 text-ink-secondary">{last ? formatDate(last) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.nextCursor ? <LoadMore noun="recipes" state={list.more} onLoadMore={loadMore} /> : null}
    </div>
  );
}

const OUTCOME_LABEL: Record<RecipeChangeRow['status'], string> = {
  PENDING: 'Waiting',
  ACTIVE: 'Approved',
  REPLACED: 'Approved',
  REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn',
};

/**
 * 12.3 "My changes" (`GET /api/inventory/recipe-changes?mine=true`): the
 * proposer's changes with their outcome, who decided and the decision note
 * ("Approved by … / Rejected by …: note"; the row's `decided_by_name` /
 * `decision_note`, contract 8.2 Master-agreed addition).
 */
function MyChanges() {
  const [status, setStatus] = useState<'PENDING' | 'DECIDED'>('PENDING');
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback((cursor: string | null) => listRecipeChanges({ mine: true, status, limit: PAGE, cursor }), [status]);
  const { state, loadMore, retry } = usePagedList<RecipeChangeRow>(`mine-${status}`, load, describeRecipeError);
  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading your changes…" rows={3} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load your changes" message={state.message} onRetry={retry} />;
  else if (state.rows.length === 0)
    body = <EmptyState title={status === 'PENDING' ? 'None of your changes is waiting' : 'No decided changes yet'} message="A change you send for approval appears here with the Owner's decision." />;
  else
    body = (
      <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-canvas" aria-label="My changes">
        {state.rows.map(row => (
          <li key={row.version_id}>
            <ChangeRowButton row={row} onOpen={() => setOpen(row.version_id)} statusLabel={OUTCOME_LABEL[row.status]} />
          </li>
        ))}
      </ul>
    );
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="My changes" className="flex gap-1.5">
        {(['PENDING', 'DECIDED'] as const).map(option => (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={status === option}
            onClick={() => setStatus(option)}
            className={`min-h-9 rounded-control border px-3 text-[13px] font-semibold ${status === option ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'}`}
          >
            {option === 'PENDING' ? 'Waiting' : 'Decided'}
          </button>
        ))}
      </div>
      {body}
      {state.status === 'live' && state.nextCursor ? <LoadMore noun="changes" state={state.more} onLoadMore={loadMore} /> : null}
      {open ? <RecipeReviewDialog versionId={open} onClose={() => setOpen(null)} onChanged={() => retry()} /> : null}
    </div>
  );
}

/** One change row (approval queue and My changes): item · size, v4 ← v3, proposer, note, +2 −0 ~1. */
export function ChangeRowButton({ row, onOpen, statusLabel, age }: { row: RecipeChangeRow; onOpen: () => void; statusLabel: string; age?: string | undefined }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full flex-col gap-1 px-4 py-3 text-left hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
      data-testid={`change-${row.version_id}`}
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-bold text-ink">{targetTitle(row.target)}</span>
        <span className="text-[13px] text-ink-secondary">
          v{row.version_no}
          {row.base_version_no ? ` ← v${row.base_version_no}` : ' (first)'}
        </span>
        <Badge tone={STATUS_TONES[row.status]} dot>
          {statusLabel}
        </Badge>
        <span className="text-[12.5px] font-semibold tabular-nums text-ink-secondary">
          <span className="text-success-700">+{row.lines_added}</span> <span className="text-danger-700">−{row.lines_removed}</span>{' '}
          <span className="text-warning-700">~{row.lines_changed}</span>
        </span>
        {row.header_changed ? <Badge tone="info">Batch details changed</Badge> : null}
      </span>
      <span className="text-[12.5px] text-ink-secondary">
        {row.proposed_by_name} ({roleLabel(row.proposed_role)}) · {age ?? formatDate(row.proposed_at)}
      </span>
      {row.change_note ? (
        <span dir="auto" className="text-[13px] text-ink">
          {row.change_note}
        </span>
      ) : null}
      {row.decided_by_name ? (
        <span className={`text-[13px] font-medium ${row.status === 'REJECTED' ? 'text-danger-700' : 'text-success-700'}`} data-testid="change-decision">
          {row.status === 'REJECTED' ? 'Rejected' : 'Approved'} by {row.decided_by_name}
          {row.decision_note ? (
            <>
              : <span dir="auto">{row.decision_note}</span>
            </>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}
