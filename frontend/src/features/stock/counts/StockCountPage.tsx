import { useEffect, useState } from 'react';
import { isNewer, LIVE_REFETCH_DEBOUNCE_MS, useLiveRows } from '../../../lib/live';
import { ChangedElsewhereBar } from '../../../lib/changed-elsewhere-bar';
import { Link, useParams } from 'react-router-dom';
import { Button, ErrorState, LoadingState, NoAccessState, PageIntro, useToast } from '../../../design-system/components';
import { TriangleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime } from '../../../lib/format';
import { CLOSING_PATH, countDay, dayText, typeText } from './closing';
import { cancelCount, getCount } from './api';
import { CountReasonDialog } from './CountReasonDialog';
import { CountReview } from './CountReview';
import { CountSheet } from './CountSheet';
import { CountStatusBadge } from './CountStatusBadge';
import { describeCountError } from './messages';
import type { StockCount } from './types';

type State = { status: 'loading' } | { status: 'error'; message: string; notFound: boolean } | { status: 'live'; count: StockCount };

/**
 * `/stock/counts/:id` (design 4): the count sheet for counters, the review for
 * finalisers (`count.finalise`) once the count is submitted. A finaliser who
 * opens a count that is still being counted sees the sheet too (with no book
 * quantities); the review shows only after submit.
 */
export function StockCountPage() {
  const can = useCan();
  const { id = '' } = useParams<{ id: string }>();
  if (!can('count.view')) {
    return <NoAccessState title="You don't have access to Closing Inventory" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <StockCountDetail key={id} id={id} canEnter={can('count.enter')} canFinalise={can('count.finalise')} />;
}

function StockCountDetail({ id, canEnter, canFinalise }: { id: string; canEnter: boolean; canFinalise: boolean }) {
  const toast = useToast();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  // Live data (design 7.3, 9): the newest version announced for this count, and whether a form is open on it.
  const [announced, setAnnounced] = useState<string | undefined>();
  const [reviewBusy, setReviewBusy] = useState(false);
  // "Reload" from the bar shows fresh forms on fresh data (a new key remounts the sheet / review).
  const [epoch, setEpoch] = useState(0);
  const [reloading, setReloading] = useState(false);
  async function reloadFresh() {
    setReloading(true);
    try {
      const fresh = await getCount(id);
      setState(current => (current.status === 'live' && isNewer(current.count.live_version, fresh.live_version) ? current : { status: 'live', count: fresh }));
      setCancelling(false);
      setEpoch(value => value + 1);
    } catch {
      // The bar stays; the person can try again.
    } finally {
      setReloading(false);
    }
  }

  useEffect(() => {
    let ignore = false;
    getCount(id)
      .then(count => {
        // An older answer never replaces a newer count on screen (design 7.2).
        if (!ignore) setState(current => (current.status === 'live' && isNewer(current.count.live_version, count.live_version) ? current : { status: 'live', count }));
      })
      .catch(error => {
        if (ignore) return;
        const notFound = error instanceof ApiError && (error.status === 404 || error.status === 400);
        setState({ status: 'error', notFound, message: notFound ? 'Yeh ginti aap ki branch ya kitchen mein nahi.' : describeCountError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [id, reloadToken]);

  const reload = () => setReloadToken(token => token + 1);

  useLiveRows('COUNT', {
    onData: event => {
      if (event.id === id) setAnnounced(current => (isNewer(event.version, current) ? event.version : current));
    },
    onReset: reload,
  });
  const shownVersion = state.status === 'live' ? state.count.live_version : undefined;
  const changed = state.status === 'live' && isNewer(announced, shownVersion);
  // Read again through the count API (which hides book figures from counters), unless the person is entering
  // quantities or has a Send back / Finalise / Cancel form open: then a bar offers "Reload" (no silent change).
  const sheetEditable = state.status === 'live' && state.count.status === 'COUNTING' && canEnter;
  const editing = sheetEditable || reviewBusy || cancelling;
  useEffect(() => {
    if (!changed || editing) return;
    const timer = setTimeout(reload, LIVE_REFETCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [changed, editing, announced]);
  const backLink = (
    <Link to={CLOSING_PATH} className="self-start text-[13px] font-medium text-ink-secondary hover:text-ink hover:underline">
      ← Closing Inventory
    </Link>
  );

  if (state.status !== 'live') {
    return (
      <div className="flex flex-col gap-4">
        {backLink}
        <div className="rounded-card border border-line bg-canvas shadow-card">
          {state.status === 'error' ? (
            <ErrorState title={state.notFound ? 'Ginti nahi mili' : "Couldn't load the count"} message={state.message} {...(state.notFound ? {} : { onRetry: reload })} />
          ) : (
            <LoadingState label="Loading count…" />
          )}
        </div>
      </div>
    );
  }

  const { count } = state;
  const open = count.status === 'COUNTING' || count.status === 'SUBMITTED';
  const review = canFinalise && count.status !== 'COUNTING';
  const setCount = (next: StockCount) => setState({ status: 'live', count: next });

  const title = `${count.count_number}: ${count.location_name}, ${dayText(countDay(count))}${count.count_type ? ` (${typeText(count.count_type)})` : ''}`;
  const meta = (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <CountStatusBadge status={count.status} />
      <span>
        {count.count_type ? '' : `${typeText(null)} · `}
        {count.scope === 'LIST' ? 'roz wali list' : count.scope === 'ALL' ? 'saare items' : 'chune hue items'}
        {count.round > 1 ? ` · dafa ${count.round}` : ''} · shuru {count.started_by_name ? `${count.started_by_name}, ` : ''}
        {formatDateTime(count.created_at)}
        {count.finalised_at ? ` · post ${count.finalised_by_name ? `${count.finalised_by_name}, ` : ''}${formatDateTime(count.finalised_at)}` : ''}
      </span>
    </span>
  );
  const cancelAction =
    canFinalise && open ? (
      <Button variant="danger-text" size="sm" onClick={() => setCancelling(true)}>
        Ginti radd karein
      </Button>
    ) : null;

  return (
    <div className="flex flex-col gap-5">
      {backLink}
      {review ? null : (
        <PageIntro
          title={title}
          description={
            <span className="flex flex-col gap-1.5">
              {sheetEditable ? <span>Ginne wale ko system ka stock nahi dikhta. Jo shelf par hai wohi likhein. Sab likh kar &quot;Jama karein&quot;.</span> : null}
              {meta}
            </span>
          }
          actions={cancelAction}
        />
      )}
      {count.note ? (
        <p className="rounded-control border border-line bg-canvas-sunken px-3.5 py-2 text-[13px] text-ink-secondary">
          <span className="font-semibold text-ink">Note:</span> {count.note}
        </p>
      ) : null}
      {count.status === 'CANCELLED' && count.status_reason ? (
        <div role="note" className="rounded-control border border-line bg-canvas-sunken px-3.5 py-2.5 text-[13px] text-ink-secondary">
          <span className="font-semibold text-ink">Radd ki gayi — wajah:</span> {count.status_reason}
        </div>
      ) : null}
      {count.status === 'COUNTING' && count.round > 1 && count.recount_reason ? (
        <div role="status" className="flex items-start gap-2 rounded-control border border-warning-50 bg-warning-50 px-3.5 py-2.5 text-[13px] text-warning-700">
          <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <span className="font-semibold">Dobara ginti ke liye wapas aayi:</span> {count.recount_reason}. Peeli lines dobara ginein, phir &quot;Jama karein&quot;.
          </span>
        </div>
      ) : null}
      {count.status === 'SUBMITTED' && !canFinalise ? (
        <p role="status" className="rounded-control border border-info-50 bg-info-50 px-3.5 py-2.5 text-[13px] text-info-700">
          Jama ho gayi{count.submitted_at ? ` (${formatDateTime(count.submitted_at)})` : ''}. Owner ya Manager dekh kar post karenge, ya lines dobara ginwayenge.
        </p>
      ) : null}

      {changed && editing ? <ChangedElsewhereBar reloading={reloading} onReload={() => void reloadFresh()} /> : null}
      {review ? (
        <CountReview
          key={`${count.id}:${count.round}:${count.status}:${epoch}`}
          count={count}
          title={title}
          meta={meta}
          extraActions={cancelAction}
          onChanged={setCount}
          onStale={reload}
          onBusyChange={setReviewBusy}
        />
      ) : (
        <CountSheet
          key={`${count.id}:${count.round}:${count.status}:${epoch}`}
          count={count}
          editable={count.status === 'COUNTING' && canEnter}
          onChanged={setCount}
        />
      )}

      {cancelling ? (
        <CountReasonDialog
          title={`${count.count_number} radd karein?`}
          intro="Stock nahi badlega. Gini hui miqdar history mein rehti hai. Radd ginti dobara nahi khulti; zaroorat ho to nayi ginti karein."
          hint="Ginti aur audit mein likhi rehti hai."
          confirmLabel="Ginti radd karein"
          danger
          onConfirm={async reason => {
            try {
              const updated = await cancelCount(count.id, reason);
              setCancelling(false);
              setCount(updated);
              toast.success({ title: `${updated.count_number} radd ho gayi`, detail: 'Stock nahi badla.' });
            } catch (error) {
              if (error instanceof ApiError && error.code === 'COUNT_STATUS_CONFLICT') reload();
              throw error;
            }
          }}
          onClose={() => setCancelling(false)}
        />
      ) : null}
    </div>
  );
}
