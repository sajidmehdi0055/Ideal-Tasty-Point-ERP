import { useEffect, useState } from 'react';
import { Badge, Button, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { formatTime } from '../../../lib/format';
import { decideCreditRequest, getCreditRequest } from '../api';
import { describePosError } from '../messages';
import { billNumberText, formatRs, paisaOf } from '../money';
import type { CreditRequest } from '../types';

/**
 * Approve / Reject of a credit bill over the customer's limit
 * (docs/engineering/pos-3-contract.md 9.2, 13.8; `pos.credit.approve`). The
 * same pieces serve `/pos/credit-approvals`, the notification page (a tapped
 * phone push opens `/notifications/<id>?do=approve`, which reads the request
 * fresh and never decides on load — review M-2: no lock-screen money decision)
 * and the in-app notification row. `409 ALREADY_DECIDED` is shown as the
 * outcome ("Already approved by Imran · 10:42"); `409 CREDIT_REQUEST_STALE`
 * shows the new figures and "Ask the cashier to send it again" (review M-1).
 */
export const DECISION_NOTE_MAX = 200;

/** 6.1: a decision note has 3 … 200 characters, or none. */
export function decisionNoteOk(note: string): boolean {
  const length = note.trim().length;
  return length === 0 || (length >= 3 && length <= DECISION_NOTE_MAX);
}

export interface NotificationLink {
  id: string;
  channel: 'LIVE' | 'CENTRE' | 'PUSH';
}

export type DecisionResult =
  | { kind: 'DONE'; tone: 'success' | 'neutral' | 'danger'; text: string; request: CreditRequest | null }
  | { kind: 'STALE'; text: string; figures: StaleFigures };

export interface StaleFigures {
  reason: 'BILL_TOTAL_CHANGED' | 'BALANCE_OR_LIMIT_CHANGED' | string;
  bill_total_now?: string;
  outstanding_now?: string;
  advance_now?: string;
  credit_limit_now?: string;
  over_by_now?: string;
}

/** "Already approved by Imran · 10:42" (P1a "already handled"). */
export function decidedText(request: CreditRequest): string {
  const at = request.decided_at ? ` · ${formatTime(request.decided_at)}` : '';
  if (request.status === 'APPROVED') return `Already approved${request.decided_by_name ? ` by ${request.decided_by_name}` : ''}${at}`;
  if (request.status === 'REJECTED') return `Already rejected${request.decided_by_name ? ` by ${request.decided_by_name}` : ''}${at}`;
  if (request.status === 'CANCELLED') return request.cancel_reason === 'PAID_OTHERWISE' ? 'Paid by cash / card instead' : 'Withdrawn by the cashier';
  return 'Waiting';
}

/** One decision through the normal API (with the P1a headers when it comes from a notification). */
export async function decide(requestId: string, decision: 'APPROVE' | 'REJECT', note: string, notification?: NotificationLink): Promise<DecisionResult> {
  try {
    const text = note.trim();
    const answer = await decideCreditRequest(requestId, { decision, ...(text ? { note: text } : {}) }, notification);
    return { kind: 'DONE', tone: 'success', text: decision === 'APPROVE' ? `Approved · Bill ${answer.bill ? billNumberText(answer.bill) : ''}`.trim() : 'Rejected', request: answer.credit_request };
  } catch (error) {
    if (error instanceof ApiError) {
      const details = error.details ?? {};
      if (error.code === 'ALREADY_DECIDED') {
        const request = (details.credit_request as CreditRequest | undefined) ?? null;
        return { kind: 'DONE', tone: 'neutral', text: request ? decidedText(request) : 'Already decided', request };
      }
      if (error.code === 'ORDER_ALREADY_PAID') return { kind: 'DONE', tone: 'neutral', text: 'The order is already paid', request: null };
      if (error.code === 'CREDIT_REQUEST_STALE') {
        return { kind: 'STALE', text: 'The figures changed since the cashier asked. Ask the cashier to send it again.', figures: details as unknown as StaleFigures };
      }
    }
    return { kind: 'DONE', tone: 'danger', text: describePosError(error), request: null };
  }
}

function minutesWaiting(createdAt: string, now: number): number {
  const at = Date.parse(createdAt);
  return Number.isNaN(at) ? 0 : Math.max(0, Math.floor((now - at) / 60_000));
}

function Fact({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex flex-col">
      <dt className="text-[11.5px] font-semibold text-ink-muted">{label}</dt>
      <dd className={`tabular-nums ${strong ? 'text-[17px] font-extrabold text-ink' : 'text-[14px] font-semibold text-ink'}`}>{value}</dd>
    </div>
  );
}

/** The new figures of a stale approval (M-1). */
export function StalePanel({ text, figures }: { text: string; figures: StaleFigures }) {
  return (
    <div role="alert" className="flex flex-col gap-1 rounded-control border-2 border-warning-600 bg-warning-50 px-3 py-2 text-[13.5px] text-warning-700" data-testid="stale-panel">
      <p className="font-bold">{text}</p>
      {figures.reason === 'BILL_TOTAL_CHANGED' && figures.bill_total_now ? <p>The bill total is now {formatRs(figures.bill_total_now)}.</p> : null}
      {figures.reason !== 'BILL_TOTAL_CHANGED' ? (
        <p>
          Now:{' '}
          {figures.advance_now && paisaOf(figures.advance_now) > 0n
            ? `advance ${formatRs(figures.advance_now)}`
            : `outstanding ${formatRs(figures.outstanding_now ?? '0')}`}
          {figures.credit_limit_now ? ` · limit ${formatRs(figures.credit_limit_now)}` : ''}
          {figures.over_by_now ? ` · over by ${formatRs(figures.over_by_now)}` : ''}
        </p>
      ) : null}
    </div>
  );
}

/** A request with its figures and, while PENDING, Approve / Reject. */
export function CreditRequestCard({
  request: initial,
  notification,
  onDecided,
  highlighted = false,
  intro,
}: {
  request: CreditRequest;
  notification?: NotificationLink | undefined;
  onDecided?: (request: CreditRequest | null) => void;
  highlighted?: boolean;
  intro?: string | undefined;
}) {
  const [decided, setRequest] = useState<CreditRequest | null>(null);
  const request = decided && decided.id === initial.id ? decided : initial;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DecisionResult | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [now] = useState(() => Date.now());

  async function run(decision: 'APPROVE' | 'REJECT') {
    setBusy(true);
    try {
      const outcome = await decide(request.id, decision, decision === 'REJECT' ? note : '', notification);
      setResult(outcome);
      if (outcome.kind === 'DONE' && outcome.request) {
        setRequest(outcome.request);
        onDecided?.(outcome.request);
      }
      setRejecting(false);
    } finally {
      setBusy(false);
    }
  }

  const pending = request.status === 'PENDING';
  const handle = request.table_name ? `Table ${request.table_name}` : request.token_no !== null ? `Token ${request.token_no}` : `Order #${request.order_number}`;
  const cash = request.parts.filter(part => part.method_kind === 'CASH').reduce((sum, part) => sum + paisaOf(part.amount), 0n);
  return (
    <article
      className={`flex flex-col gap-3 rounded-card border bg-canvas px-4 py-3 shadow-card ${highlighted ? 'border-action ring-2 ring-primary-100' : 'border-line'}`}
      aria-label={`Credit request CR-${request.request_number}`}
      data-testid={`credit-request-${request.id}`}
    >
      {intro ? (
        <p role="note" className="rounded-control bg-canvas-muted px-3 py-2 text-[13px] text-ink-secondary">
          {intro}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[16px] font-extrabold text-ink">CR-{request.request_number}</span>
        <span className="text-[15px] font-bold text-ink">{request.customer.name}</span>
        <span className="text-[13px] text-ink-secondary">{request.customer.phone}</span>
        {pending ? (
          <Badge tone="warning" dot>
            Waiting {minutesWaiting(request.created_at, now)} min
          </Badge>
        ) : (
          <Badge tone={request.status === 'APPROVED' ? 'success' : request.status === 'REJECTED' ? 'danger' : 'neutral'}>{decidedText(request).replace(/^Already /, '')}</Badge>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Fact label="Credit" value={formatRs(request.credit_amount)} strong />
        <Fact label="Bill total" value={formatRs(request.bill_total)} />
        {paisaOf(request.advance_before) > 0n ? (
          <Fact label="Advance before" value={formatRs(request.advance_before)} />
        ) : (
          <Fact label="Outstanding before" value={formatRs(request.outstanding_before)} />
        )}
        <Fact label="Limit" value={formatRs(request.credit_limit)} />
        <Fact label="Over by" value={formatRs(request.over_by)} strong />
      </dl>
      <p className="text-[13px] text-ink-secondary">
        {handle} · Order #{request.order_number} · {request.requested_by_name} at {request.counter_name}
        {request.parts.length > 1 ? ` · paid with: ${request.parts.map(part => `${part.method_name} ${formatRs(part.amount)}`).join(', ')}` : ''}
        {cash > 0n ? ' (the cashier holds the cash part)' : ''}
      </p>
      {request.note ? <p className="text-[13.5px] text-ink">“{request.note}”</p> : null}
      {result?.kind === 'STALE' ? <StalePanel text={result.text} figures={result.figures} /> : null}
      {result?.kind === 'DONE' ? (
        <p
          role="status"
          className={`text-[13.5px] font-semibold ${result.tone === 'success' ? 'text-success-700' : result.tone === 'danger' ? 'text-danger-700' : 'text-ink-secondary'}`}
          data-testid="decision-result"
        >
          {result.text}
        </p>
      ) : null}
      {pending && result?.kind !== 'STALE' ? (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void run('APPROVE')} loading={busy && !rejecting} disabled={busy} className="min-h-11">
            Approve {formatRs(request.credit_amount)}
          </Button>
          <Button variant="secondary" onClick={() => setRejecting(true)} disabled={busy} className="min-h-11">
            Reject
          </Button>
        </div>
      ) : null}
      <Modal
        open={rejecting}
        size="small"
        title={`Reject CR-${request.request_number}`}
        onClose={() => setRejecting(false)}
        dismissible={!busy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRejecting(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void run('REJECT')} loading={busy} disabled={!decisionNoteOk(note)}>
              Reject
            </Button>
          </>
        }
      >
        {!decisionNoteOk(note) ? <p className="mb-2 text-[12.5px] font-medium text-danger-700">A note has 3 to {DECISION_NOTE_MAX} characters (or none).</p> : null}
        <p className="mb-3 text-[13px] text-ink-secondary">The order stays unpaid; the cashier takes cash or card instead. A decision is final.</p>
        <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
          Note for the cashier (optional)
          <textarea
            data-autofocus
            value={note}
            rows={2}
            maxLength={DECISION_NOTE_MAX + 20}
            onChange={event => setNote(event.target.value)}
            className="rounded-control border border-line-strong px-3 py-2 text-[13.5px] font-normal text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
          />
        </label>
      </Modal>
    </article>
  );
}

/**
 * The phone's landing (`/notifications/<id>?do=approve`) and the centre: the
 * request read fresh — its current figures — before anyone decides (M-2).
 */
export function FreshCreditRequest({ requestId, notification, intro }: { requestId: string; notification: NotificationLink; intro?: string | undefined }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; request: CreditRequest }>({ status: 'loading' });
  useEffect(() => {
    let ignore = false;
    getCreditRequest(requestId).then(
      request => {
        if (!ignore) setState({ status: 'live', request });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [requestId]);
  if (state.status === 'loading') return <p className="px-4 py-3 text-[13px] text-ink-muted">Reading the request…</p>;
  if (state.status === 'error')
    return (
      <p role="alert" className="px-4 py-3 text-[13px] text-danger-700">
        {state.message}
      </p>
    );
  return <CreditRequestCard request={state.request} notification={notification} intro={state.request.status === 'PENDING' ? intro : undefined} />;
}

/**
 * The in-app notification row of `pos.credit_approval_needed` (9.2, O-10: the
 * in-app payload may carry the amounts, the customer name and the note):
 * the figures and Approve / Reject. The server checks everything again under
 * lock (stale, already decided).
 */
export function CreditNotificationActions({
  notificationId,
  channel,
  payload,
  onOpen,
}: {
  notificationId: string;
  channel: NotificationLink['channel'];
  payload: Record<string, unknown>;
  onOpen: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DecisionResult | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const text = (key: string) => (typeof payload[key] === 'string' ? (payload[key] as string) : null);
  const requestId = text('request_id');
  const advance = text('advance_before');

  async function run(decision: 'APPROVE' | 'REJECT') {
    if (!requestId) return;
    setBusy(true);
    try {
      setResult(await decide(requestId, decision, decision === 'REJECT' ? note : '', { id: notificationId, channel }));
      setRejecting(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="credit-notification">
      <p className="text-[12.5px] text-ink" data-testid="credit-payload">
        <strong>{text('customer_name')}</strong> · credit <strong>{formatRs(text('credit_amount') ?? '0')}</strong> of {formatRs(text('bill_total') ?? '0')} ·{' '}
        {advance && paisaOf(advance) > 0n ? `advance ${formatRs(advance)}` : `outstanding ${formatRs(text('outstanding_before') ?? '0')}`} · limit{' '}
        {formatRs(text('credit_limit') ?? '0')} · over by <strong>{formatRs(text('over_by') ?? '0')}</strong>
        {text('note') ? <span className="block text-ink-secondary">“{text('note')}”</span> : null}
      </p>
      {result?.kind === 'STALE' ? <StalePanel text={result.text} figures={result.figures} /> : null}
      {result?.kind === 'DONE' ? (
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]" role="status">
          <span className={`font-semibold ${result.tone === 'success' ? 'text-success-700' : result.tone === 'danger' ? 'text-danger-700' : 'text-ink-secondary'}`}>{result.text}</span>
          <Button size="sm" variant="ghost" onClick={onOpen}>
            Open
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {rejecting ? (
            <>
              <input
                aria-label="Note for the cashier (optional)"
                placeholder="Note (optional)"
                value={note}
                maxLength={DECISION_NOTE_MAX}
                onChange={event => setNote(event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-control border border-line-strong px-2 text-[12.5px]"
              />
              <Button size="sm" variant="danger" onClick={() => void run('REJECT')} loading={busy} disabled={!decisionNoteOk(note)}>
                Reject
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRejecting(false)} disabled={busy}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" onClick={() => void run('APPROVE')} loading={busy} disabled={busy || !requestId}>
                Approve
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setRejecting(true)} disabled={busy || !requestId}>
                Reject
              </Button>
              <Button size="sm" variant="ghost" onClick={onOpen} disabled={busy}>
                Open
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
