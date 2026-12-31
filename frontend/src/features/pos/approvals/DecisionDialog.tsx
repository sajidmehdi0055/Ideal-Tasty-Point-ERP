import { useEffect, useState } from 'react';
import { Badge, Button, ErrorState, Input, LoadingState, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatDateTime, formatTime } from '../../../lib/format';
import { decideApprovalRequest, getApprovalRequest } from '../api';
import { BLACKLIST_APPROVAL_TEXT, describeBlacklistError, describePosError } from '../messages';
import { billNumberText, formatMoney, formatRs } from '../money';
import { orderHandle } from '../order/shared';
import { orderNowOf, type ApprovalKind, type ApprovalRequest, type RefundInput } from '../types';
import { KIND_LABELS, PrintedBillBanner, STAGE_TEXT } from './parts';
import { outcomeText } from './WaitingPanel';

/** The approve code of each kind (4.1): its holders decide, never their own request (3.3). */
export const APPROVE_CODE: Record<ApprovalKind, string> = {
  DISCOUNT: 'pos.discount.approve',
  CANCEL: 'pos.cancel.approve',
  REFUND: 'pos.refund.approve',
  // Mahir 1.11 amendment 1 (13.4): the code that already removes a blacklist (Manager, Owner); no new permission.
  BLACKLIST: 'customer.credit.manage',
};

/** 6.1: a decision note has 1 … 200 characters, or none. */
export const NOTE_MAX = 200;

export interface NotificationLink {
  id: string;
  channel: 'LIVE' | 'CENTRE' | 'PUSH';
}

type Result = { tone: 'success' | 'neutral' | 'danger'; text: string; stillOpen?: boolean };

/** "Already approved by Bilal · 14:05" (P1a "already handled"); the caller's own earlier tap reads "Approved by you · 14:05" (7.1). */
export function alreadyText(request: ApprovalRequest, me: string | null): string {
  const verb = request.status === 'APPROVED' ? 'approved' : request.status === 'REJECTED' ? 'rejected' : request.status === 'WITHDRAWN' ? 'withdrawn by the cashier' : 'closed: the order changed';
  const by = request.decided_by_name ? (me && request.decided_by_name === me ? ' by you' : ` by ${request.decided_by_name}`) : '';
  const at = request.decided_at ? ` · ${formatTime(request.decided_at)}` : '';
  if (request.status === 'WITHDRAWN') return `Already ${verb}`;
  return `Already ${verb}${by}${at}`;
}

/** The decision through the normal API, with the P1a headers when it comes from a notification (6.7, 7.1 – 7.3). */
export async function decideRequest(request: ApprovalRequest, decision: 'APPROVE' | 'REJECT' | 'MARK_STALE', note: string, me: string | null, notification?: NotificationLink): Promise<{ result: Result; request: ApprovalRequest | null }> {
  try {
    const text = note.trim();
    const answer = await decideApprovalRequest(request.id, { decision, ...(text && decision !== 'MARK_STALE' ? { note: text } : {}) }, notification);
    const done = decision === 'APPROVE' ? (answer.refund ? `Approved · Refund ${answer.refund.refund_number}` : 'Approved')
      : decision === 'MARK_STALE' ? (request.kind === 'BLACKLIST' ? BLACKLIST_APPROVAL_TEXT.staleClosed : 'Closed: the order changed. The cashier asks again with the new figures.') : 'Rejected';
    return { result: { tone: 'success', text: done }, request: answer.approval_request };
  } catch (error) {
    if (error instanceof ApiError) {
      const fresh = (error.details?.approval_request as ApprovalRequest | undefined) ?? null;
      if (error.code === 'ALREADY_DECIDED') return { result: { tone: 'neutral', text: fresh ? alreadyText(fresh, me) : 'Already decided' }, request: fresh };
      if (error.code === 'APPROVAL_STALE') return { result: { tone: 'danger', text: request.kind === 'BLACKLIST' ? BLACKLIST_APPROVAL_TEXT.staleClosed : 'The order changed; it cannot be approved. The request is closed — the cashier asks again.' }, request: fresh };
      if (error.status === 409) {
        // Mahir 1.11 (13.4): a BLACKLIST request's 409s (APPROVAL_NOT_STALE, ...) in the blacklist's own words.
        const text = request.kind === 'BLACKLIST' ? describeBlacklistError(error) : describePosError(error);
        return { result: { tone: 'danger', text: `${text} The request stays open.`, stillOpen: true }, request: null };
      }
    }
    return { result: { tone: 'danger', text: describePosError(error), stillOpen: true }, request: null };
  }
}

/**
 * The approver's decision (docs/engineering/pos-5-contract.md 7.2, 14.6): the request read fresh (never decided
 * on load, no lock-screen money decision) — the order, the requester, the reason, the summary and money, the
 * bill now and after, each line's stage now, for a refund the requester's drawer and each part's payout, the
 * amber "Unpaid bill printed hh:mm for Rs X" banner, and "The order changed since it was asked" when stale.
 * Approve / Reject (note). `ALREADY_DECIDED` is the outcome, `APPROVAL_STALE` closes the request, the action's
 * own 409 leaves it open.
 */
export function DecisionPanel({
  requestId,
  notification,
  intro,
  onDecided,
}: {
  requestId: string;
  notification?: NotificationLink | undefined;
  intro?: string | undefined;
  onDecided?: ((request: ApprovalRequest | null) => void) | undefined;
}) {
  const user = useCurrentUser();
  const [request, setRequest] = useState<ApprovalRequest | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [busy, setBusy] = useState<'APPROVE' | 'REJECT' | 'MARK_STALE' | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    let ignore = false;
    getApprovalRequest(requestId).then(
      fresh => {
        if (ignore) return;
        setRequest(fresh);
        setLoadError(null);
      },
      (error: unknown) => {
        if (!ignore) setLoadError(describePosError(error));
      },
    );
    return () => {
      ignore = true;
    };
  }, [requestId, token]);

  if (loadError) return <ErrorState title="Couldn't read the request" message={loadError} onRetry={() => setToken(value => value + 1)} />;
  if (!request) return <LoadingState label="Reading the request…" rows={3} />;

  const mayDecide = can(user, APPROVE_CODE[request.kind]);
  const own = request.requested_by_name === user.display_name;
  const pending = request.status === 'PENDING';
  const stale = request.now?.stale === true;
  const orderNow = orderNowOf(request);
  const print = orderNow?.unpaid_bill_printed ?? request.unpaid_bill_printed;
  const order = request.order;
  const noteProblem = note.trim().length > NOTE_MAX ? `Use at most ${NOTE_MAX} characters.` : null;

  async function decide(decision: 'APPROVE' | 'REJECT' | 'MARK_STALE') {
    if (!request || noteProblem) return;
    setBusy(decision);
    const outcome = await decideRequest(request, decision, note, user.display_name, notification);
    setBusy(null);
    setResult(outcome.result);
    if (outcome.request) setRequest(outcome.request);
    if (outcome.result.stillOpen) setToken(value => value + 1);
    else onDecided?.(outcome.request);
  }

  const refund = request.kind === 'REFUND' ? (request.action as RefundInput) : null;
  return (
    <div className="flex flex-col gap-3" data-testid="decision-panel">
      {intro ? <p className="text-[13px] text-ink-secondary">{intro}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[18px] font-extrabold text-ink">
          {KIND_LABELS[request.kind]} · AR-{request.request_number}
        </span>
        <Badge tone={pending ? 'warning' : request.status === 'APPROVED' ? 'success' : 'danger'}>{pending ? 'Waiting' : outcomeText(request)}</Badge>
      </div>
      {order ? (
        <p className="text-[13.5px] text-ink">
          {orderHandle(order)} · #{order.order_number}
          {request.bill_number !== null ? ` · Bill ${billNumberText(request)}` : ''} · {order.counter_name} · asked by <strong>{request.requested_by_name}</strong> at{' '}
          {formatDateTime(request.created_at)}
        </p>
      ) : (
        // Mahir 1.11 amendment 1 (13.4, 13.5): a BLACKLIST request names a customer and has no order, bill or money.
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[14px]" data-testid="decision-blacklist">
          <dt className="text-ink-secondary">{BLACKLIST_APPROVAL_TEXT.customer}</dt>
          <dd className="font-bold text-ink">{request.customer?.name ?? '—'}</dd>
          <dt className="text-ink-secondary">{BLACKLIST_APPROVAL_TEXT.phone}</dt>
          <dd className="tabular-nums text-ink">{request.customer?.phone ?? '—'}</dd>
          <dt className="text-ink-secondary">{BLACKLIST_APPROVAL_TEXT.askedBy}</dt>
          <dd className="text-ink">
            <strong>{request.requested_by_name}</strong> · {formatDateTime(request.created_at)}
          </dd>
        </dl>
      )}
      {order ? (
        <p className="text-[14px] font-semibold text-ink" data-testid="decision-summary">
          {request.summary}
        </p>
      ) : null}
      <p className="text-[13.5px] text-ink">
        {order ? 'Reason' : BLACKLIST_APPROVAL_TEXT.reason}: <span className={order ? 'font-semibold' : 'font-semibold text-danger-700'}>{request.reason}</span>
      </p>
      {order ? <PrintedBillBanner print={print} testId="decision-unpaid-print" /> : <p className="text-[12.5px] text-ink-secondary">{BLACKLIST_APPROVAL_TEXT.effect}</p>}
      {order ? (
        <dl className="grid grid-cols-2 gap-2 rounded-control border border-line bg-canvas-muted px-3 py-2 sm:grid-cols-4" data-testid="decision-figures">
          <Fact label={request.kind === 'DISCOUNT' ? 'Discount' : request.kind === 'CANCEL' ? 'Cancelled' : 'Refund'} value={formatRs(request.amount)} strong />
          <Fact label={request.kind === 'REFUND' ? 'Refundable when asked' : 'Bill when asked'} value={formatRs(request.bill_total_before)} />
          {orderNow ? <Fact label={request.kind === 'REFUND' ? 'Refundable now' : 'Bill now'} value={formatRs(request.kind === 'REFUND' ? orderNow.figures.refundable : orderNow.figures.bill_total)} /> : null}
          <Fact label={request.kind === 'REFUND' ? 'Left after' : 'Bill after'} value={formatRs(request.bill_total_after)} strong />
        </dl>
      ) : null}
      {orderNow && orderNow.lines.length > 0 ? (
        <ul className="text-[13px] text-ink" aria-label="Kitchen state now">
          {orderNow.lines.map(line => (
            <li key={line.line_id}>
              {line.label} — <span className={line.stage === 'AFTER_READY' ? 'font-semibold text-warning-700' : 'text-ink-secondary'}>{STAGE_TEXT[line.stage]}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {refund ? (
        <div className="text-[13px] text-ink" data-testid="decision-refund">
          <p>
            {refund.parts.some(part => part.payout_kind === 'CASH') ? (
              <>
                Cash from {request.shift_counter_name ?? "the cashier's"} drawer
                {orderNow?.drawer ? <strong> (drawer now {formatRs(orderNow.drawer)})</strong> : null}
              </>
            ) : (
              'No cash leaves a drawer.'
            )}
          </p>
          {refund.cancel ? <p>Items returned: {refund.cancel.scope === 'ORDER' ? 'the whole order' : `${refund.cancel.lines?.length ?? 0} item(s)`} (the kitchen is told).</p> : null}
        </div>
      ) : null}
      {stale && pending ? (
        <p role="alert" className="rounded-control border-2 border-danger-600 bg-danger-50 px-3 py-2 text-[13.5px] font-bold text-danger-700" data-testid="decision-stale">
          {order ? 'The order changed since it was asked — it cannot be approved. Mark it stale: the cashier asks again with the new figures.' : BLACKLIST_APPROVAL_TEXT.stale}
        </p>
      ) : null}
      {result ? (
        <p role="status" className={`text-[14px] font-bold ${result.tone === 'success' ? 'text-success-700' : result.tone === 'danger' ? 'text-danger-700' : 'text-ink-secondary'}`} data-testid="decision-result">
          {result.text}
        </p>
      ) : null}
      {pending && mayDecide && !own && !(result && !result.stillOpen) ? (
        <div className="flex flex-col gap-2">
          {rejecting ? <Input label="Note for the cashier (optional)" value={note} onChange={event => setNote(event.target.value)} error={noteProblem ?? undefined} maxLength={NOTE_MAX + 10} autoComplete="off" /> : null}
          <div className="flex flex-wrap gap-2">
            {rejecting ? (
              <>
                <Button variant="secondary" onClick={() => setRejecting(false)} disabled={busy !== null}>
                  Back
                </Button>
                <Button variant="danger" onClick={() => void decide('REJECT')} loading={busy === 'REJECT'} className="min-h-11">
                  Reject
                </Button>
              </>
            ) : (
              <>
                {stale ? (
                  // 21.8 (QA MINOR): a changed order cannot be approved; the approver closes the request STALE (7.3).
                  <Button variant="danger" onClick={() => void decide('MARK_STALE')} loading={busy === 'MARK_STALE'} disabled={busy !== null} className="min-h-11">
                    Mark stale
                  </Button>
                ) : (
                  <Button onClick={() => void decide('APPROVE')} loading={busy === 'APPROVE'} disabled={busy !== null} className="min-h-11">
                    Approve
                  </Button>
                )}
                <Button variant="secondary" onClick={() => setRejecting(true)} disabled={busy !== null} className="min-h-11">
                  Reject
                </Button>
              </>
            )}
          </div>
        </div>
      ) : null}
      {pending && own ? <p className="text-[12.5px] font-medium text-ink-secondary">You asked for this yourself. Another Owner or Manager decides it.</p> : null}
      {pending && !mayDecide && !own ? <p className="text-[12.5px] font-medium text-ink-secondary">An Owner or Manager decides this.</p> : null}
    </div>
  );
}

function Fact({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex flex-col">
      <dt className="text-[11.5px] font-semibold text-ink-muted">{label}</dt>
      <dd className={`tabular-nums ${strong ? 'text-[17px] font-extrabold text-ink' : 'text-[14px] font-semibold text-ink'}`}>{value}</dd>
    </div>
  );
}

/** The decision panel in a dialog (the approvals page and a notification row's Approve / Reject). */
export function DecisionDialog({
  requestId,
  notification,
  onDecided,
  onClose,
}: {
  requestId: string;
  notification?: NotificationLink | undefined;
  onDecided?: ((request: ApprovalRequest | null) => void) | undefined;
  onClose: () => void;
}) {
  return (
    <Modal open size="medium" title="Approval request" onClose={onClose}>
      <DecisionPanel requestId={requestId} notification={notification} onDecided={onDecided} intro="These are the figures now. Check them, then decide." />
    </Modal>
  );
}

/** "Rs 255" or "10 %" of a discount request's action, for lists. */
export function actionValue(request: ApprovalRequest): string {
  const action = request.action;
  if (request.kind === 'DISCOUNT' && 'kind' in action) return action.kind === 'PERCENT' ? `${formatMoney(action.value)} %` : formatRs(action.value);
  return formatRs(request.amount);
}
