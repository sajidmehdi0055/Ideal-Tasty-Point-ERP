import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState, LoadMore, NoAccessState, PageIntro } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { setNavBadge } from '../../lib/nav-badges';
import { usePagedList } from '../../lib/paging';
import { useNotifications } from '../notifications/NotificationsProvider';
import { getRecipeSummary, listRecipeChanges, type NotificationLink } from './api';
import { ageText, describeRecipeError, STATUS_LABELS } from './messages';
import { RecipeReviewDialog } from './RecipeReview';
import { APPROVALS_PATH, ChangeRowButton, waitingCount } from './RecipesListPage';
import type { RecipeChangeRow } from './types';

/**
 * Recipe approvals `/stock/recipe-approvals` (Owner; docs/engineering/rcp-1-prd-0-contract.md
 * 12.4, 5.3): waiting changes oldest first (item · size, v4 ← v3, proposer and
 * role, age, note, +2 −0 ~1); the review dialog reads the change fresh. It
 * opens from a row, from `?open=<version id>` (the notification's link) and
 * from the notification's buttons, which pass the notification so the
 * decision carries the P1a headers. The list re-reads when a
 * `recipe.change_*` notification arrives (10). No lock-screen decision.
 */
export function RecipeApprovalsPage() {
  const can = useCan();
  if (!can('recipe.approve')) {
    return <NoAccessState title="You don't have access to Recipe approvals" who="an Owner" message="Only an Owner approves recipe changes." />;
  }
  return <ApprovalsScreen />;
}

/** Router state the notification buttons pass (NotificationRow). */
export interface ReviewState {
  notification?: NotificationLink;
}

function ApprovalsScreen() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const openId = params.get('open');
  const fromNotification = (location.state as ReviewState | null)?.notification;
  const [status, setStatus] = useState<'PENDING' | 'DECIDED'>('PENDING');
  const [reviewing, setReviewing] = useState<{ id: string; notification?: NotificationLink | undefined } | null>(null);
  const [seenOpen, setSeenOpen] = useState<string | null>(null);
  if (openId && openId !== seenOpen) {
    setSeenOpen(openId);
    setReviewing({ id: openId, notification: fromNotification });
  }

  const load = useCallback((cursor: string | null) => listRecipeChanges({ status, limit: 50, cursor }), [status]);
  const { state, loadMore, retry } = usePagedList<RecipeChangeRow>(`changes-${status}`, load, describeRecipeError);
  const [summaryToken, setSummaryToken] = useState(0);

  useEffect(() => {
    let ignore = false;
    getRecipeSummary().then(
      summary => {
        if (!ignore) setNavBadge(APPROVALS_PATH, waitingCount(summary));
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [summaryToken]);

  const live = useNotifications();
  const signal = useMemo(
    () => (live?.items ?? []).filter(item => item.event_type.startsWith('recipe.change_')).map(item => `${item.id}:${item.seq}`).join(','),
    [live?.items],
  );
  const [seen, setSeen] = useState(signal);
  if (seen !== signal) {
    setSeen(signal);
    retry();
    setSummaryToken(value => value + 1);
  }

  const [now] = useState(() => Date.now());
  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading recipe changes…" rows={3} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load recipe changes" message={state.message} onRetry={retry} />;
  else if (state.rows.length === 0)
    body = (
      <EmptyState
        title={status === 'PENDING' ? 'No recipe change is waiting' : 'No decided changes yet'}
        message="A change by a Manager or kitchen head appears here and as a notification."
      />
    );
  else
    body = (
      <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-canvas" aria-label="Recipe changes">
        {state.rows.map(row => (
          <li key={row.version_id}>
            <ChangeRowButton row={row} statusLabel={STATUS_LABELS[row.status]} age={ageText(row.proposed_at, now)} onOpen={() => setReviewing({ id: row.version_id })} />
          </li>
        ))}
      </ul>
    );

  return (
    <div className="flex max-w-[1100px] flex-col gap-4">
      <PageIntro
        title="Recipe approvals"
        description="Recipe changes by anyone but an Owner wait here. The recipe in force stays in use until you approve; old sales keep their recipe."
      />
      <div role="tablist" aria-label="Status" className="flex gap-1.5">
        {(['PENDING', 'DECIDED'] as const).map(option => (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={status === option}
            onClick={() => setStatus(option)}
            className={`min-h-10 rounded-control border px-4 text-[13.5px] font-semibold ${status === option ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'}`}
          >
            {option === 'PENDING' ? 'Waiting' : 'Decided'}
          </button>
        ))}
      </div>
      {body}
      {state.status === 'live' && state.nextCursor ? <LoadMore noun="changes" state={state.more} onLoadMore={loadMore} /> : null}
      {reviewing ? (
        <RecipeReviewDialog
          versionId={reviewing.id}
          notification={reviewing.notification}
          title="Review the change"
          onClose={() => {
            setReviewing(null);
            if (openId) {
              params.delete('open');
              setParams(params, { replace: true });
              setSeenOpen(null);
            }
          }}
          onChanged={() => {
            retry();
            setSummaryToken(value => value + 1);
          }}
        />
      ) : null}
    </div>
  );
}
