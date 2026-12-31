import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { describePosError } from '../messages';
import { formatRs } from '../money';
import { orderHandle } from '../order/shared';
import { retryable, withTimeout } from '../order/send-utils';
import { BillReceipt } from '../pay/receipt/Receipts';
import { RiderReceiptPrint } from '../riders/receipt/RiderReceipt';
import { receiveMethods, sumMoney } from '../riders/rider-math';
import type { PaymentMethod, PosOrderRow, RiderRow } from '../types';
import { payAmount, payJobs, type BulkItem, type PaidAnswer, type PayJob } from './bulk-payment';
import { PrintPages, type ReceiptText } from './order-actions';

/** The server's limit of a payment reference. */
const REFERENCE_MAX = 40;

/** A second press of a double click on Receive must not press the Close button that takes its place. */
const CLOSE_GUARD_MS = 600;

/** `lost`: not known if it was taken: only the same request again is safe. `refused`: the server said no, nothing taken. */
type Outcome = { status: 'paid' } | { status: 'refused' | 'lost'; message: string };

/** No answer, an unreadable one, or signed out: the server may have taken it. */
const unknown = (error: unknown) => retryable(error) || (error instanceof ApiError && (error.status < 400 || error.status === 401));

/**
 * UI Counter 6 "Bulk payment" (owner PKQ-336 c): the ticked bills by ONE method into one account and my own drawer.
 * The method and reference are fixed once sent. Bills go one request after another (bulk-payment.ts) and stop at the
 * first lost answer; each line shows its own result, and Retry sends the lost one again and those not sent yet.
 */
export function BulkPaymentDialog({
  items,
  skipped,
  methods,
  hasShift,
  printAfter,
  print,
  receiptText,
  onPaid,
  onClose,
}: {
  items: readonly BulkItem[];
  /** Ticked orders that cannot be paid here. */
  skipped: number;
  methods: readonly PaymentMethod[];
  hasShift: boolean;
  printAfter: boolean;
  print: (node: ReactNode) => void;
  receiptText: ReceiptText;
  onPaid: (orders: readonly PosOrderRow[], rider: RiderRow | null) => void;
  onClose: () => void;
}) {
  const offered = useMemo(() => receiveMethods(methods), [methods]);
  const [methodId, setMethodId] = useState(offered[0]?.id ?? null);
  const [reference, setReference] = useState('');
  const [jobs, setJobs] = useState<readonly PayJob[] | null>(null);
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(new Map());
  const [sending, setSending] = useState(false);
  // Two presses before the next render must not build the requests (and their keys) twice.
  const running = useRef(false);
  const endedAt = useRef(0);
  useEffect(() => {
    if (!sending) endedAt.current = Date.now();
  }, [sending]);
  // Signed out or left the page: the bills not sent yet stay unsent.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const method = offered.find(entry => entry.id === methodId) ?? null;
  // Mahir 11.3: a digital method takes each bill's digital total (two tax rates); otherwise this is `due` as before.
  const amountOf = (row: BulkItem['row']) => (method ? payAmount(row, method) : row.due);
  const total = sumMoney(items.map(item => amountOf(item.row)));
  const trimmed = reference.trim();
  const jobOf = new Map((jobs ?? []).flatMap(job => job.rows.map(row => [row.id, job] as const)));
  const received = sumMoney((jobs ?? []).filter(job => outcomes.get(job.key)?.status === 'paid').map(job => job.total));
  const again = (jobs ?? []).filter(job => (outcomes.get(job.key)?.status ?? 'lost') === 'lost');
  const refused = (jobs ?? []).some(job => outcomes.get(job.key)?.status === 'refused');
  const finished = jobs !== null && !sending;

  let blocked: string | null = null;
  if (!hasShift) blocked = 'Open your shift to receive money (it goes into your drawer).';
  else if (!method) blocked = 'No payment method is switched on.';
  else if (method.reference_required && trimmed === '') blocked = `Type the reference of the ${method.name} payment.`;

  async function run(all: readonly PayJob[], send: readonly PayJob[]) {
    if (running.current) return;
    running.current = true;
    setJobs(all);
    setSending(true);
    const papers: NonNullable<PaidAnswer['paper']>[] = [];
    for (const job of send) {
      if (!open.current) return;
      let outcome: Outcome;
      try {
        const answer = await withTimeout(job.send());
        if (answer.paper) papers.push(answer.paper);
        onPaid(answer.orders, answer.rider);
        outcome = { status: 'paid' };
      } catch (error) {
        // Once lost, only a success settles it: a later refusal does not say what became of the first request.
        const lost = unknown(error) || outcomes.get(job.key)?.status === 'lost';
        outcome = { status: lost ? 'lost' : 'refused', message: describePosError(error) };
      }
      setOutcomes(current => new Map(current).set(job.key, outcome));
      if (outcome.status === 'lost') break;
    }
    setSending(false);
    running.current = false;
    if (printAfter && papers.length > 0) {
      print(
        <PrintPages
          pages={papers.map(paper =>
            paper.kind === 'BILL' ? (
              <BillReceipt receipt={paper.receipt} />
            ) : (
              <RiderReceiptPrint receipt={paper.receipt} header={receiptText.header} footer={receiptText.footer} />
            ),
          )}
        />,
      );
    }
  }
  function submit() {
    if (blocked || !method || jobs) return;
    const built = payJobs(items, method, trimmed);
    void run(built, built);
  }

  function close() {
    if (jobs === null || Date.now() - endedAt.current > CLOSE_GUARD_MS) onClose();
  }

  return (
    <Modal
      open
      size="medium"
      title={printAfter ? 'Bulk payment & print' : 'Bulk payment'}
      onClose={close}
      dismissible={!sending}
      footer={({ requestClose }) =>
        finished ? (
          <>
            {again.length > 0 ? <Button onClick={() => void run(jobs, again)}>Retry</Button> : null}
            <Button variant={again.length > 0 ? 'secondary' : 'primary'} onClick={requestClose}>
              Close
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={requestClose} disabled={sending}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={blocked !== null} loading={sending}>
              Receive {formatRs(total)}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <ul className="max-h-[40vh] divide-y divide-line overflow-y-auto rounded-control border border-line" aria-label="Bills to pay">
          {items.map(({ row }) => {
            const job = jobOf.get(row.id);
            const outcome = job ? outcomes.get(job.key) : undefined;
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 px-3 py-2 text-[13px]" data-testid={`bulk-pay-${row.id}`} data-status={outcome?.status ?? 'open'}>
                <span className="w-20 font-extrabold text-ink">{orderHandle(row)}</span>
                <span className="min-w-0 flex-1 truncate text-ink">{row.customer_name ?? '—'}</span>
                <span className="text-ink-secondary">{row.rider_name ?? 'Not with a rider'}</span>
                <span className="w-24 text-right font-extrabold tabular-nums text-ink">{formatRs(amountOf(row))}</span>
                {outcome || finished ? (
                  <span className={`w-full text-[12px] font-semibold ${outcome?.status === 'paid' ? 'text-success-700' : 'text-danger-700'}`}>
                    {!outcome
                      ? 'Not sent yet'
                      : outcome.status === 'paid'
                        ? 'Received'
                        : `${outcome.status === 'lost' ? 'Not confirmed' : 'Not received'}: ${outcome.message}`}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
        {skipped > 0 ? (
          <p className="text-[12.5px] text-ink-secondary">
            {skipped} ticked {skipped === 1 ? 'order is' : 'orders are'} not in this payment (already paid, on a partner&apos;s account, waiting for an approval, or not allowed for you).
          </p>
        ) : null}
        <div className="flex items-center justify-between rounded-control bg-canvas-sunken px-3 py-2">
          <span className="text-[14px] font-bold text-ink">
            {finished ? 'Received' : `${items.length} ${items.length === 1 ? 'bill' : 'bills'}, total`}
          </span>
          <span className="text-[24px] font-extrabold tabular-nums text-ink" data-testid="bulk-total" role="status">
            {formatRs(finished ? received : total)}
          </span>
        </div>
        {finished ? (
          again.length > 0 || refused ? (
            <p role="alert" className="text-[13px] font-semibold text-danger-700">
              {again.length > 0
                ? 'An answer did not arrive, so it is not known if that bill was taken; the bills after it were not sent. Press Retry: the same request goes again and a bill is never taken twice. If it still fails, check the bill in the list before taking its money.'
                : 'The bills marked "Not received" were not taken by this payment. Close, check the list and tick them again.'}
            </p>
          ) : null
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <span className="text-[12.5px] font-bold text-ink-secondary">{items.length === 1 ? 'Paid by' : `All ${items.length} bills are paid by`}</span>
              <div role="radiogroup" aria-label="Payment method" className="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-1.5">
                {offered.map(entry => (
                  <button
                    key={entry.id}
                    type="button"
                    role="radio"
                    aria-checked={entry.id === methodId}
                    disabled={sending}
                    onClick={() => setMethodId(entry.id)}
                    className={`pos-3d min-h-10 rounded-control border px-2 text-[13px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                      entry.id === methodId ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'
                    }`}
                  >
                    {entry.name}
                    {entry.account_last4 ? ` ··${entry.account_last4}` : ''}
                  </button>
                ))}
              </div>
            </div>
            {method && method.kind !== 'CASH' ? (
              <Input
                label="Reference (for all these bills)"
                required={method.reference_required}
                value={reference}
                maxLength={REFERENCE_MAX}
                disabled={sending}
                onChange={event => setReference(event.target.value)}
                autoComplete="off"
              />
            ) : null}
            <p className={`text-[12.5px] ${blocked ? 'font-semibold text-warning-700' : 'text-ink-secondary'}`}>
              {blocked ?? (method?.kind === 'CASH' ? `Take ${formatRs(total)} cash. It goes into your drawer.` : `Check that ${formatRs(total)} has come into ${method?.name}.`)}
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
