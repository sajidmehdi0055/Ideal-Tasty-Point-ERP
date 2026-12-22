import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore, Modal, NoAccessState, PageIntro, Select, useToast } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatTime } from '../../../lib/format';
import { usePagedList } from '../../../lib/paging';
import { getShift, listDays, listShifts, reviewShift, type ShiftListQuery } from '../api';
import { describePosError } from '../messages';
import { formatRs, paisaOf } from '../money';
import { shortDate } from '../order/shared';
import type { BusinessDay, ShiftDetail, ShiftSummary } from '../types';
import { CLOSE_NOTE_MAX, CloseShiftDialog, Difference, ShiftFiguresView } from './shift-parts';

/**
 * Shifts (`/pos/shifts`, docs/engineering/pos-3-contract.md 13.7, 8.4;
 * `pos.shift.manage`): the day's shifts (default the open day) — Open, Closed,
 * Not reviewed — with expected, counted and the difference (short red, excess
 * amber, 0 green) and, on "Not reviewed" rows, the cash-out total. The drawer
 * shows the shift's figures read-only, Close shift for a shift left open
 * ("You are closing Ali's shift; count the drawer now") and Review — hidden for
 * the reviewer's own shift and for a shift he closed (ADR-0005, MINOR-2).
 */
export function ShiftsPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.shift.manage')) {
    return <NoAccessState title="You don't have access to Shifts" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ShiftsScreen />;
}

type Filter = 'ALL' | 'OPEN' | 'CLOSED' | 'NOT_REVIEWED';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: 'OPEN', label: 'Open' },
  { id: 'CLOSED', label: 'Closed' },
  { id: 'NOT_REVIEWED', label: 'Not reviewed' },
];

function queryOf(filter: Filter, dayId: string | null): ShiftListQuery {
  const day = dayId ? { day_id: dayId } : {};
  if (filter === 'OPEN') return { ...day, status: 'OPEN' };
  if (filter === 'CLOSED') return { ...day, status: 'CLOSED' };
  if (filter === 'NOT_REVIEWED') return { ...day, status: 'CLOSED', reviewed: false };
  return day;
}

function ShiftsScreen() {
  const [days, setDays] = useState<BusinessDay[] | null>(null);
  const [dayId, setDayId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [notReviewed, setNotReviewed] = useState<number | null>(null);
  // Mahir 8.1: a row of the Registers report opens its shift here (`?open=<shift id>`).
  const [params] = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(params.get('open'));

  useEffect(() => {
    let ignore = false;
    listDays({ limit: 30 }).then(
      page => {
        if (ignore) return;
        setDays(page.rows);
        setDayId(current => current ?? (page.rows.find(day => day.status === 'OPEN') ?? page.rows[0])?.id ?? null);
      },
      () => {
        if (!ignore) setDays([]);
      },
    );
    return () => {
      ignore = true;
    };
  }, []);

  const load = useCallback(
    async (cursor: string | null) => {
      const page = await listShifts({ ...queryOf(filter, dayId), limit: 50, cursor });
      if (page.notReviewed !== null) setNotReviewed(page.notReviewed);
      return page;
    },
    [filter, dayId],
  );
  const ready = days !== null;
  const { state, loadMore, retry, patch } = usePagedList<ShiftSummary>(ready ? `shifts-${dayId ?? 'all'}-${filter}` : 'waiting', ready ? load : waitForDays, describePosError);

  /** A close or review answered: the row changes in place (ADR-0021). */
  const applyDetail = (detail: ShiftDetail) => {
    patch(rows => {
      const fits = filter === 'ALL' || (filter === 'OPEN' ? detail.status === 'OPEN' : filter === 'CLOSED' ? detail.status === 'CLOSED' : detail.status === 'CLOSED' && !detail.reviewed);
      return fits ? rows.map(row => (row.id === detail.id ? summaryOf(detail) : row)) : rows.filter(row => row.id !== detail.id);
    });
  };

  let body;
  if (!ready || state.status === 'loading') body = <LoadingState label="Loading shifts…" rows={4} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load shifts" message={state.message} onRetry={retry} />;
  else if (state.rows.length === 0) body = <EmptyState title="No shift here" message={filter === 'NOT_REVIEWED' ? 'Every closed shift of this day is reviewed.' : 'Shifts appear when cashiers open them.'} />;
  else
    body = (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-[13.5px]" aria-label="Shifts">
          <thead className="bg-canvas-muted text-left text-[12px] font-semibold text-ink-secondary">
            <tr>
              <th className="px-3 py-2">Counter</th>
              <th className="px-3 py-2">Cashier</th>
              <th className="px-3 py-2">Opened</th>
              <th className="px-3 py-2">Closed</th>
              <th className="px-3 py-2 text-right">Expected</th>
              <th className="px-3 py-2 text-right">Counted</th>
              <th className="px-3 py-2 text-right">Difference</th>
              <th className="px-3 py-2 text-right">Cash out</th>
              <th className="px-3 py-2">Reviewed</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {state.rows.map(row => (
              <tr key={row.id} className="cursor-pointer hover:bg-canvas-hover" onClick={() => setOpenId(row.id)} data-testid={`shift-row-${row.id}`}>
                <td className="px-3 py-2.5 font-semibold text-ink">
                  <button type="button" className="text-left hover:underline" onClick={() => setOpenId(row.id)} aria-label={`Open ${row.cashier_name}'s shift at ${row.counter_name}`}>
                    {row.counter_name}
                  </button>
                </td>
                <td className="px-3 py-2.5">{row.cashier_name}</td>
                <td className="px-3 py-2.5 tabular-nums">{formatTime(row.opened_at)}</td>
                <td className="px-3 py-2.5 tabular-nums">
                  {row.status === 'OPEN' ? (
                    <Badge tone="success" dot>
                      Open
                    </Badge>
                  ) : row.closed_at ? (
                    `${formatTime(row.closed_at)}${row.closed_by_name && row.closed_by_name !== row.cashier_name ? ` (${row.closed_by_name})` : ''}`
                  ) : (
                    ''
                  )}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{row.expected_cash ? formatRs(row.expected_cash) : '—'}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{row.counted_cash ? formatRs(row.counted_cash) : '—'}</td>
                <td className="px-3 py-2.5 text-right">
                  <Difference value={row.cash_difference} />
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums" data-testid="cash-out-total">
                  {row.status === 'CLOSED' && !row.reviewed && paisaOf(row.cash_out_total) > 0n ? formatRs(row.cash_out_total) : row.status === 'CLOSED' && !row.reviewed ? 'Rs 0' : ''}
                  {/* POS-5 (5.6, 14.8): cash refunds beside cash out on the "Not reviewed" rows. */}
                  {row.status === 'CLOSED' && !row.reviewed && paisaOf(row.cash_refund_total ?? '0.00') > 0n ? (
                    <span className="block text-[12px] text-ink-secondary" data-testid="cash-refund-total">
                      refunds {formatRs(row.cash_refund_total)}
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-2.5">
                  {row.status === 'CLOSED' ? (
                    row.reviewed ? (
                      <Badge tone="success" dot>
                        Reviewed
                      </Badge>
                    ) : (
                      <Badge tone="warning">Not reviewed</Badge>
                    )
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Shifts"
        description="Every cashier's shift with its cash figures. Close a shift left open; review closed shifts (never your own, nor one you closed)."
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-56">
          <Select
            label="Business day"
            value={dayId ?? ''}
            onChange={event => setDayId(event.target.value || null)}
            options={(days ?? []).map(day => ({ value: day.id, label: `${shortDate(day.business_date)}${day.status === 'OPEN' ? ' (open)' : ''}` }))}
          />
        </div>
        <div role="tablist" aria-label="Shift filter" className="flex flex-wrap gap-1.5">
          {FILTERS.map(entry => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={filter === entry.id}
              onClick={() => setFilter(entry.id)}
              className={`min-h-10 rounded-control border px-4 text-[13.5px] font-semibold ${
                filter === entry.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
              }`}
            >
              {entry.label}
              {entry.id === 'NOT_REVIEWED' && notReviewed !== null ? <span className="ml-1.5 tabular-nums">({notReviewed})</span> : null}
            </button>
          ))}
        </div>
      </div>
      <section aria-label="Shifts" className="rounded-card border border-line bg-canvas shadow-card">
        {body}
        {state.status === 'live' && state.nextCursor ? <LoadMore noun="shifts" state={state.more} onLoadMore={loadMore} /> : null}
      </section>
      {openId ? (
        <ShiftDrawer
          shiftId={openId}
          onChanged={detail => {
            applyDetail(detail);
            if (detail.status === 'CLOSED' && detail.reviewed) setNotReviewed(current => (current === null ? current : Math.max(0, current - 1)));
          }}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </div>
  );
}

const waitForDays = () => new Promise<never>(() => {});

export function summaryOf(detail: ShiftDetail): ShiftSummary {
  return {
    id: detail.id, business_day_id: detail.business_day_id, business_date: detail.business_date, counter_id: detail.counter_id,
    counter_name: detail.counter_name, cashier_id: detail.cashier_id, cashier_name: detail.cashier_name, status: detail.status,
    opened_at: detail.opened_at, closed_at: detail.closed_at, closed_by_name: detail.closed_by_name, expected_cash: detail.expected_cash,
    counted_cash: detail.counted_cash, cash_difference: detail.cash_difference, cash_out_total: detail.cash_out_total,
    closed_by_id: detail.closed_by_id, reviewed: detail.reviewed, cash_refund_total: detail.cash_refund_total,
  };
}

function ShiftDrawer({ shiftId, onChanged, onClose }: { shiftId: string; onChanged: (detail: ShiftDetail) => void; onClose: () => void }) {
  const user = useCurrentUser();
  const toast = useToast();
  const [shift, setShift] = useState<ShiftDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [closing, setClosing] = useState(false);
  const [reviewNote, setReviewNote] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    getShift(shiftId).then(
      detail => {
        if (!ignore) setShift(detail);
      },
      (failure: unknown) => {
        if (!ignore) setError(describePosError(failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, [shiftId, token]);

  const own = shift?.cashier_id === user.id;
  // MINOR-2: never his own shift, never a shift he closed — hidden; the server answers 403 OWN_SHIFT_REVIEW otherwise.
  const canReview = shift !== null && shift.status === 'CLOSED' && !shift.reviewed && !own && shift.closed_by_id !== user.id;

  async function review() {
    if (!shift) return;
    const note = reviewNote.trim();
    if (note.length > CLOSE_NOTE_MAX) return;
    setReviewing(true);
    setReviewError(null);
    try {
      const detail = await reviewShift(shift.id, note ? { note } : {});
      setShift(detail);
      onChanged(detail);
      toast.success({ title: 'Shift reviewed', detail: `${detail.cashier_name} · ${detail.counter_name}` });
    } catch (failure) {
      setReviewError(describePosError(failure));
    } finally {
      setReviewing(false);
    }
  }

  let body;
  if (error && !shift) body = <ErrorState title="Couldn't load the shift" message={error} onRetry={() => setToken(value => value + 1)} />;
  else if (!shift) body = <LoadingState label="Loading the shift…" rows={4} />;
  else
    body = (
      <div className="flex flex-col gap-4">
        <p className="text-[13.5px] text-ink-secondary">
          {shift.cashier_name} · {shift.counter_name} · {shortDate(shift.business_date)} · opened {formatTime(shift.opened_at)}
          {shift.closed_at ? ` · closed ${formatTime(shift.closed_at)}${shift.closed_by_name ? ` by ${shift.closed_by_name}` : ''}` : ''}
        </p>
        <ShiftFiguresView shift={shift} compact />
        {canReview ? (
          <section aria-label="Review" className="flex flex-col gap-2 rounded-card border border-line px-4 py-3">
            <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Review</h3>
            <p className="text-[13px] text-ink-secondary">
              Difference <Difference value={shift.cash_difference} /> · cash out {formatRs(shift.cash_out_total)}
              {shift.close_note ? ` · cashier's reason: ${shift.close_note}` : ''}
            </p>
            <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
              Review note (optional)
              <textarea
                value={reviewNote}
                rows={2}
                maxLength={CLOSE_NOTE_MAX + 20}
                onChange={event => setReviewNote(event.target.value)}
                className="rounded-control border border-line-strong px-3 py-2 text-[13.5px] font-normal text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
              />
            </label>
            {reviewError ? (
              <p role="alert" className="text-[13px] font-medium text-danger-700">
                {reviewError}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
    );

  return (
    <>
      <Modal
        open={!closing}
        size="medium"
        title="Shift"
        onClose={onClose}
        dismissible={!reviewing}
        footer={
          <>
            <Button variant="secondary" onClick={onClose} disabled={reviewing}>
              Close
            </Button>
            {shift && shift.status === 'OPEN' && own ? (
              <Link to="/pos/shift" className="inline-flex h-10 items-center rounded-control border border-line-strong px-4 text-[13px] font-semibold text-ink hover:bg-canvas-hover">
                Close it on My shift
              </Link>
            ) : null}
            {shift && shift.status === 'OPEN' && !own ? (
              <Button variant="danger" onClick={() => setClosing(true)}>
                Close shift
              </Button>
            ) : null}
            {canReview ? (
              <Button onClick={() => void review()} loading={reviewing}>
                Review
              </Button>
            ) : null}
          </>
        }
      >
        {body}
      </Modal>
      {closing && shift ? (
        <CloseShiftDialog
          shift={shift}
          closingOther
          onClosed={detail => {
            setShift(detail);
            setClosing(false);
            onChanged(detail);
            toast.success({ title: `${detail.cashier_name}'s shift closed` });
          }}
          onFigures={figures => setShift({ ...shift, figures })}
          onClose={() => setClosing(false)}
        />
      ) : null}
    </>
  );
}
