import { useEffect, useRef, useState } from 'react';
import { Button, FormField, Modal } from '../../design-system/components';
import { ApiError, apiClient } from '../../lib/api-client';
import { formatTime, formatQuantity, unitLabel } from '../../lib/format';
import { useAuth } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { getDemand } from '../stock/demands/api';
import { MAX_REASON_CHARS, type Requisition, type RequisitionDecisionInput, type RequisitionLine } from '../stock/demands/types';
import { waitingLinesOf, type Notification, type NotificationChannel } from './types';

/**
 * In-app Approve / Reject of a demand approval notification (design 4.2,
 * 4.3). A notification is never trusted: the buttons call the NORMAL
 * decisions API with the headers that link the attempt to the notification.
 *
 * Approve: the demand is read fresh; if the lines waiting now are exactly the
 * ones the notification named, one tap approves them all at the requested
 * quantity; otherwise the fresh list is shown with one "Approve these" button.
 * Reject: a reason is required (ADR-0019) and applies to every waiting line.
 * The four "already handled" answers are shown as the outcome, never as an error.
 */
export const ALREADY_DONE_CODES = ['ALREADY_DECIDED', 'LINE_ALREADY_CLOSED', 'APPROVAL_NOT_NEEDED', 'REQUISITION_STATUS_CONFLICT'] as const;

type Result = { tone: 'success' | 'neutral' | 'danger'; text: string; stillWaiting?: number };

const isWaiting = (line: RequisitionLine) => line.approval_state === 'WAITING' && !line.closed;
const isOpenDemand = (demand: Requisition) => demand.status === 'OPEN' || demand.status === 'PARTLY_SENT';
const waitingOf = (demand: Requisition) => (isOpenDemand(demand) ? demand.lines.filter(isWaiting) : []);
const sameIds = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

const STATUS_TEXT: Partial<Record<Requisition['status'], string>> = {
  CANCELLED: 'Demand cancelled',
  SENT: 'Demand sent',
  CLOSED: 'Demand closed',
};

interface DecidedLine { decision: 'APPROVE' | 'REJECT'; decided_by_name: string | null; decided_at: string | null }

/** The text for an "already handled" answer (design 4.2 table). */
export function alreadyDoneText(code: string, details: Record<string, unknown> | undefined, demand: Requisition | null, me: string | null): string {
  if (code === 'ALREADY_DECIDED') {
    const lines = Array.isArray(details?.lines) ? (details.lines as DecidedLine[]) : [];
    const first = lines[0];
    if (!first) return 'Already decided';
    const verb = first.decision === 'APPROVE' ? 'approved' : 'rejected';
    // The person's own earlier tap (a retry after a lost answer): just the outcome.
    if (me && lines.every(l => l.decided_by_name === me && l.decision === first.decision)) return verb === 'approved' ? 'Approved' : 'Rejected';
    const at = first.decided_at ? ` · ${formatTime(first.decided_at)}` : '';
    return `Already ${verb}${first.decided_by_name ? ` by ${first.decided_by_name}` : ''}${at}`;
  }
  if (code === 'LINE_ALREADY_CLOSED') return 'Line closed by the store';
  if (code === 'APPROVAL_NOT_NEEDED') return 'No longer needs approval';
  return (demand && STATUS_TEXT[demand.status]) ?? 'Demand no longer open';
}

interface ApprovalActionsProps {
  notification: Notification;
  channel: NotificationChannel;
  /** Opens the record (the demand screen). */
  onOpen: () => void;
  /** P1b: Reject on a phone notification opens the app here with the reason dialog already open. */
  autoStart?: 'reject' | undefined;
}

export function ApprovalActions({ notification, channel, onOpen, autoStart }: ApprovalActionsProps) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  /** The fresh waiting lines differ from the notification's: show them, approve on a second tap. */
  const [review, setReview] = useState<{ demand: Requisition; lines: RequisitionLine[] } | null>(null);
  const [rejecting, setRejecting] = useState<{ demand: Requisition; lines: RequisitionLine[] } | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const headers = { 'X-Notification-Id': notification.id, 'X-Notification-Channel': channel };

  async function decide(demand: Requisition, input: RequisitionDecisionInput, successText: string) {
    try {
      await apiClient.post(`/api/inventory/requisitions/${encodeURIComponent(demand.id)}/decisions`, input, { headers });
      setResult({ tone: 'success', text: successText });
    } catch (error) {
      await explain(error, demand);
    }
  }

  async function explain(error: unknown, demand: Requisition | null) {
    if (error instanceof ApiError && (ALREADY_DONE_CODES as readonly string[]).includes(error.code)) {
      // Reload: an all-or-nothing call may have been refused because only one of its lines was handled.
      let fresh = demand;
      try { fresh = await getDemand(notification.entity_id); } catch { /* keep the old copy */ }
      const still = fresh ? waitingOf(fresh).length : 0;
      setResult({ tone: 'neutral', text: alreadyDoneText(error.code, error.details, fresh, user?.display_name ?? null), stillWaiting: still });
      return;
    }
    if (error instanceof ApiError && error.status === 403) {
      setResult({ tone: 'danger', text: error.code === 'FORBIDDEN' ? 'You can no longer approve this' : NO_PERMISSION_MESSAGE });
      return;
    }
    if (error instanceof ApiError && error.code === 'REQUISITION_NOT_FOUND') {
      setResult({ tone: 'danger', text: 'This demand is no longer available to you' });
      return;
    }
    setResult({ tone: 'danger', text: error instanceof ApiError ? error.message : 'Something went wrong. Try again.' });
  }

  /** Reads the demand fresh; answers with the waiting lines, or shows the outcome when nothing waits. */
  async function freshWaiting(): Promise<{ demand: Requisition; lines: RequisitionLine[] } | null> {
    let demand: Requisition;
    try {
      demand = await getDemand(notification.entity_id);
    } catch (error) {
      await explain(error, null);
      return null;
    }
    const lines = waitingOf(demand);
    if (lines.length === 0) {
      const decided = demand.lines.find(l => l.decided_by_name);
      const text = !isOpenDemand(demand)
        ? (STATUS_TEXT[demand.status] ?? 'Demand no longer open')
        : decided
          ? alreadyDoneText('ALREADY_DECIDED', { lines: [{
            decision: decided.approval_state === 'REJECTED' ? 'REJECT' : 'APPROVE', decided_by_name: decided.decided_by_name, decided_at: decided.decided_at,
          }] }, demand, user?.display_name ?? null)
          : 'No longer needs approval';
      setResult({ tone: 'neutral', text });
      return null;
    }
    return { demand, lines };
  }

  async function approve() {
    setBusy(true);
    setResult(null);
    try {
      if (review) {
        await decide(review.demand, approveAll(review.lines), 'Approved');
        setReview(null);
        return;
      }
      const fresh = await freshWaiting();
      if (!fresh) return;
      const named = waitingLinesOf(notification).map(l => l.line_id);
      if (sameIds(named, fresh.lines.map(l => l.id))) await decide(fresh.demand, approveAll(fresh.lines), 'Approved');
      else setReview(fresh);
    } finally {
      setBusy(false);
    }
  }

  async function startReject() {
    setBusy(true);
    setResult(null);
    try {
      const fresh = await freshWaiting();
      if (fresh) {
        setReason('');
        setReasonError(undefined);
        setRejecting(fresh);
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmReject() {
    if (!rejecting) return;
    const text = reason.trim();
    if (!text) return setReasonError('A rejection needs a reason.');
    if (text.length > MAX_REASON_CHARS) return setReasonError(`Use at most ${MAX_REASON_CHARS} characters.`);
    setBusy(true);
    try {
      await decide(rejecting.demand, { lines: rejecting.lines.map(l => ({ line_id: l.id, decision: 'REJECT', reason: text })) }, 'Rejected');
      setRejecting(null);
    } finally {
      setBusy(false);
    }
  }

  // Once per mount: the reason dialog for a tapped phone "Reject" (the fresh lines are read first, as for a tap here).
  const started = useRef(false);
  useEffect(() => {
    if (autoStart !== 'reject' || started.current) return;
    started.current = true;
    void startReject();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on arrival
  }, [autoStart]);

  if (result) {
    const tone = result.tone === 'success' ? 'text-success-700' : result.tone === 'danger' ? 'text-danger-700' : 'text-ink-secondary';
    return (
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]" role="status">
        <span className={`font-semibold ${tone}`}>{result.text}</span>
        {result.stillWaiting ? <span className="text-ink-muted">{result.stillWaiting} more waiting</span> : null}
        <Button size="sm" variant="ghost" onClick={onOpen}>Open</Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {review ? (
        <div className="rounded-control border border-line bg-canvas-muted px-2.5 py-2 text-[12.5px]">
          <p className="mb-1 font-semibold text-ink">The waiting lines changed. Waiting now:</p>
          <ul className="list-disc pl-4 text-ink-secondary">
            {review.lines.map(line => (
              <li key={line.id}>
                {line.item_name} · {formatQuantity(line.requested_quantity).text} {unitLabel(line.base_uom)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => void approve()} loading={busy && !rejecting} disabled={busy}>
          {review ? 'Approve these' : 'Approve'}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void startReject()} disabled={busy}>Reject</Button>
        <Button size="sm" variant="ghost" onClick={onOpen} disabled={busy}>Open</Button>
      </div>
      <Modal
        open={rejecting !== null}
        title={`Reject ${String(notification.payload.requisition_number ?? 'demand')}`}
        onClose={() => setRejecting(null)}
        dismissible={!busy}
        dirty={reason.trim().length > 0}
        footer={({ requestClose }) => (
          <>
            <Button variant="secondary" onClick={requestClose} disabled={busy}>Cancel</Button>
            <Button variant="danger" onClick={() => void confirmReject()} loading={busy}>Reject</Button>
          </>
        )}
      >
        <p className="mb-3 text-[13px] text-ink-secondary">
          Rejects every line waiting for approval ({rejecting?.lines.map(l => l.item_name).join(', ')}). A decision is final.
        </p>
        <FormField label="Reason" required error={reasonError}>
          {({ id, describedBy }) => (
            <textarea
              id={id}
              aria-describedby={describedBy}
              aria-invalid={reasonError ? true : undefined}
              value={reason}
              maxLength={MAX_REASON_CHARS}
              rows={3}
              disabled={busy}
              onChange={event => { setReason(event.target.value); setReasonError(undefined); }}
              className={`w-full resize-y rounded-control border bg-canvas px-3 py-2 text-[13px] leading-5 text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                reasonError ? 'border-danger-600' : 'border-line-strong'
              }`}
            />
          )}
        </FormField>
      </Modal>
    </div>
  );
}

function approveAll(lines: RequisitionLine[]): RequisitionDecisionInput {
  return { lines: lines.map(line => ({ line_id: line.id, decision: 'APPROVE', approved_quantity: line.requested_quantity })) };
}
