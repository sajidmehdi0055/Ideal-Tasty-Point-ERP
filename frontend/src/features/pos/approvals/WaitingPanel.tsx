import { useState } from 'react';
import { Badge, Button } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { formatTime } from '../../../lib/format';
import { withdrawApprovalRequest } from '../api';
import { describePosError } from '../messages';
import { formatMoney, formatRs } from '../money';
import { isFullApprovalRequest, type ApprovalKind, type ApprovalRequest, type ApprovalRequestRef, type PosOrder } from '../types';
import { KIND_LABELS } from './parts';

/** "10 % discount", "1 × Pizza Large (Ready)", "Refund Rs 500" — the waiting line's short text (14.6). */
export function requestText(request: ApprovalRequest | ApprovalRequestRef): string {
  if (!isFullApprovalRequest(request)) return KIND_LABELS[request.kind];
  if (request.kind === 'DISCOUNT' && 'kind' in request.action) {
    const action = request.action;
    return action.kind === 'PERCENT' ? `${formatMoney(action.value)} % discount` : `${formatRs(action.value)} discount`;
  }
  if (request.kind === 'REFUND') return `Refund ${formatRs(request.amount)}`;
  return `Cancel ${formatRs(request.amount)}`;
}

export const WAITING_LABELS: Record<ApprovalKind, string> = { DISCOUNT: 'Discount waiting', CANCEL: 'Cancel waiting', REFUND: 'Refund waiting' };

/** "Approved by Bilal · 14:05", "Not approved by Ahmed: <note>", "The order changed — ask again". */
export function outcomeText(request: ApprovalRequest | ApprovalRequestRef): string | null {
  const full = isFullApprovalRequest(request) ? request : null;
  const by = full?.decided_by_name ? ` by ${full.decided_by_name}` : '';
  const at = full?.decided_at ? ` · ${formatTime(full.decided_at)}` : '';
  switch (request.status) {
    case 'APPROVED':
      return `Approved${by}${at}`;
    case 'REJECTED':
      return `Not approved${by}${full?.decision_note ? `: ${full.decision_note}` : ''}`;
    case 'STALE':
      return `Not approved: the order changed${full?.decided_by_name ? ` (${full.decided_by_name})` : ''} — ask again`;
    case 'WITHDRAWN':
      return 'Request withdrawn';
    default:
      return null;
  }
}

/**
 * The requester's waiting panel (docs/engineering/pos-5-contract.md 14.6): "Waiting for approval: 10 %
 * discount (AR-12)", the summary, Withdraw (the requester), for a refund with cash "Keep your shift open"; once
 * decided, the outcome (APPROVED / REJECTED / STALE with "Ask again").
 */
export function WaitingPanel({
  order,
  onChanged,
  onAskAgain,
}: {
  order: PosOrder;
  onChanged: (order: PosOrder) => void;
  /** STALE (or REJECTED): open the dialog again with the asked values and fresh figures. */
  onAskAgain?: ((request: ApprovalRequest) => void) | undefined;
}) {
  const user = useCurrentUser();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const request = order.approval_request;
  if (!request) return null;
  const full = isFullApprovalRequest(request) ? request : null;
  const pending = request.status === 'PENDING';
  if (!pending && request.status === 'WITHDRAWN') return null;
  const mine = full ? full.requested_by_name === user.display_name : false;

  async function withdraw() {
    setBusy(true);
    setProblem(null);
    try {
      const answer = await withdrawApprovalRequest(request!.id);
      onChanged(answer.order);
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setBusy(false);
    }
  }

  const cashRefund = full?.kind === 'REFUND' && full.shift_counter_name !== null;
  return (
    <section
      aria-label="Approval request"
      data-testid="waiting-panel"
      className={`mt-3 flex flex-col gap-1.5 rounded-control border-2 px-3 py-2 ${pending ? 'border-warning-600 bg-warning-50' : request.status === 'APPROVED' ? 'border-success-600 bg-success-50' : 'border-danger-600 bg-danger-50'}`}
    >
      {pending ? (
        <p className="flex flex-wrap items-center gap-2 text-[14px] font-bold text-warning-700">
          <Badge tone="warning" dot className="animate-pulse">
            Waiting for approval
          </Badge>
          {requestText(request)} (AR-{request.request_number})
        </p>
      ) : (
        <p className={`text-[14px] font-bold ${request.status === 'APPROVED' ? 'text-success-700' : 'text-danger-700'}`} data-testid="waiting-outcome">
          {requestText(request)} (AR-{request.request_number}): {outcomeText(request)}
        </p>
      )}
      {full && pending ? (
        <p className="text-[13px] text-ink">
          {full.summary} · asked by {full.requested_by_name} at {formatTime(full.created_at)} · {full.reason}
        </p>
      ) : null}
      {!full && pending ? (
        // 21.6: another cashier's request is shown reduced — who asked and when, no amount or reason.
        <p className="text-[13px] text-ink" data-testid="waiting-reduced">
          Asked by {request.requested_by_name} at {formatTime(request.created_at)}
        </p>
      ) : null}
      {pending && cashRefund ? <p className="text-[12.5px] font-semibold text-warning-700">Keep your shift open: the cash is paid from your drawer when approved.</p> : null}
      {pending ? <p className="text-[12.5px] text-ink-secondary">No payment or hand-over until an Owner or Manager decides.</p> : null}
      <div className="flex flex-wrap gap-2">
        {pending && mine ? (
          <Button size="sm" variant="secondary" onClick={() => void withdraw()} loading={busy}>
            Withdraw
          </Button>
        ) : null}
        {full && (request.status === 'STALE' || request.status === 'REJECTED') && onAskAgain ? (
          <Button size="sm" onClick={() => onAskAgain(full)}>
            Ask again
          </Button>
        ) : null}
      </div>
      {problem ? (
        <p role="alert" className="text-[12.5px] font-medium text-danger-700">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
