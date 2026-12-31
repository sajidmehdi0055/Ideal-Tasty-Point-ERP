import { useState, type ReactNode } from 'react';
import { Button, Modal, useToast } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { formatRsText } from '../../stock/receiving/helpers';
import { ReasonPrompt } from '../purchase-orders/ReasonDialog';
import { countedText, methodText, partTextWithNumber, waitingCheques } from '../payment-parts/part-texts';
import { createReversal, decidePayment, decideReversal, recordCheque } from './api';
import { useRequestKeys } from './hooks';
import { describeLedgerError, isStale, OWNER_PASSWORD, REASON_LABELS, STATE_CHIP } from './messages';
import { ErrorBox } from './parts';
import { OwnerPasswordDialog } from './SupplierPaymentDialog';
import type { PaymentPart } from '../../stock/receiving/types';
import type { Approver, DecisionInput, PaymentRow, PaymentView } from './types';

export type PaymentAction = 'APPROVE' | 'REJECT' | 'CLEAR' | 'BOUNCE' | 'REVERSE';

const rowKey = (row: PaymentRow) => `${row.source}:${row.id}`;

type OnAction = (action: PaymentAction, row: PaymentRow, part?: PaymentPart) => void;
type ActionButton = { action: PaymentAction; label: string; variant: 'primary' | 'secondary' | 'danger-text' };
const CHEQUE_BUTTONS: ActionButton[] = [
  { action: 'CLEAR', label: 'Clear ho gaya', variant: 'secondary' },
  { action: 'BOUNCE', label: 'Bounce', variant: 'danger-text' },
];

/** The buttons of one waiting cheque; `named`: the payment has several, so each says which (Mahir 10.4a). */
export function ChequeButtons({ row, part, onAction, busy, named }: { row: PaymentRow; part: PaymentPart; onAction: OnAction; busy: string | null; named: boolean }) {
  if (!row.allowed.cheque || part.state !== 'CHEQUE_TO_CLEAR') return null;
  return (
    <span className="flex flex-wrap items-center gap-2 py-1">
      {CHEQUE_BUTTONS.map(({ action, label, variant }) => (
        <Button
          key={action}
          size="sm"
          variant={variant}
          onClick={() => onAction(action, row, part)}
          disabled={busy === rowKey(row)}
          aria-label={`${label}: ${row.number}${named ? `, cheque ${part.reference ?? part.part_no}` : ''}`}
          className={variant === 'danger-text' ? 'border border-line-strong' : ''}
        >
          {label}
        </Button>
      ))}
    </span>
  );
}

/** The buttons the server allows on this payment now (`allowed`), as in the picture; "–" when there is none. `cheques` false: they stand at their parts. */
export function PaymentButtons({ row, onAction, busy, cheques = true }: { row: PaymentRow; onAction: OnAction; busy: string | null; cheques?: boolean }) {
  const { allowed } = row;
  const buttons: ActionButton[] = [];
  const waiting = cheques && allowed.cheque ? waitingCheques(row) : [];
  if (allowed.decide || allowed.decide_reversal) {
    buttons.push({ action: 'APPROVE', label: 'OK karein', variant: 'primary' }, { action: 'REJECT', label: 'Radd', variant: 'danger-text' });
  }
  if (allowed.reverse) buttons.push({ action: 'REVERSE', label: 'Ulti entry', variant: 'secondary' });
  if (buttons.length === 0 && waiting.length === 0) return <>–</>;
  return (
    <span className="flex flex-wrap gap-2 py-1">
      {waiting.map(part => (
        <span key={part.id}>
          {waiting.length > 1 ? <span className="block text-xs text-ink-muted">Cheque {part.reference ?? part.part_no}</span> : null}
          <ChequeButtons row={row} part={part} onAction={onAction} busy={busy} named={waiting.length > 1} />
        </span>
      ))}
      {buttons.map(({ action, label, variant }) => (
        <Button
          key={action}
          size="sm"
          variant={variant}
          onClick={() => onAction(action, row)}
          loading={action === 'APPROVE' && busy === rowKey(row)}
          disabled={busy === rowKey(row)}
          aria-label={`${label}: ${row.number}`}
          className={variant === 'danger-text' ? 'border border-line-strong' : ''}
        >
          {label}
        </Button>
      ))}
    </span>
  );
}

/**
 * OK, Radd, Clear, Bounce and Ulti entry of a supplier payment (contract 5, 7; picture Payments), shared by the list
 * and the payment's own dialog. OK acts at once; every other step asks first, Radd / Bounce / Ulti entry with a
 * reason. `onChanged` gets the saved payment, or null when someone else was first (409): read the list again.
 */
export function usePaymentActions(onChanged: (saved: PaymentView | null) => void): {
  act: OnAction;
  busy: string | null;
  overlay: ReactNode;
} {
  const toast = useToast();
  const owner = useCan()('supplier.payment.approve');
  const keyFor = useRequestKeys();
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ action: Exclude<PaymentAction, 'APPROVE'>; row: PaymentRow; part: PaymentPart | null } | null>(null);
  /** The checked reason of a reversal while the Owner types his password. */
  const [reversalReason, setReversalReason] = useState<string | null>(null);

  function close() {
    setAsking(null);
    setReversalReason(null);
  }

  /** Runs one write; a 409 "already done" closes the question and reads the list again, other errors are thrown on. */
  async function write(call: () => Promise<PaymentView>) {
    try {
      const saved = await call();
      close();
      toast.success({ title: `${saved.number}: ${STATE_CHIP[saved.state].label}`, detail: `${saved.supplier.name} · ${formatRsText(saved.amount)}` });
      onChanged(saved);
    } catch (error) {
      if (!isStale(error)) throw error;
      close();
      toast.error({ title: 'Pehle hi ho chuka', detail: describeLedgerError(error) });
      onChanged(null);
    }
  }

  function decide(row: PaymentRow, input: DecisionInput) {
    const slot = `${rowKey(row)}:${JSON.stringify(input)}`;
    const reversal = row.allowed.decide ? null : row.reversal;
    return write(() =>
      reversal ? decideReversal(row.id, reversal.id, input, keyFor(`${reversal.id}:${slot}`)) : decidePayment(row.id, input, keyFor(slot)),
    );
  }

  async function approve(row: PaymentRow) {
    if (busy) return;
    setBusy(rowKey(row));
    try {
      await decide(row, { decision: 'APPROVE' });
    } catch (error) {
      toast.error({ title: `${row.number} OK nahi ho saki`, detail: describeLedgerError(error) });
    } finally {
      setBusy(null);
    }
  }

  function reverse(row: PaymentRow, reason: string, approver?: Approver) {
    return write(() => createReversal(row.id, { reason, ...(approver ? { approver } : {}) }, keyFor(`${rowKey(row)}:REVERSE:${reason}`)));
  }

  let overlay: ReactNode = null;
  if (asking) {
    const { action, row, part } = asking;
    const partial = countedText(row);
    const what = part ? (
      <p className="font-semibold text-ink">
        {row.supplier.name} · {formatRsText(part.amount)} · {partTextWithNumber(part)}
      </p>
    ) : (
      <p className="font-semibold text-ink">
        {row.supplier.name} · {formatRsText(row.amount)} · {methodText(row)}
      </p>
    );
    const prompt = { keepLabel: 'Wapas', hint: 'Lazmi. Record mein rehti hai.', labels: REASON_LABELS, describe: describeLedgerError, onClose: close };
    if (action === 'CLEAR' && part) {
      overlay = (
        <ClearChequeDialog
          row={row}
          what={what}
          onConfirm={() => write(() => recordCheque(row, { outcome: 'CLEARED', part_id: part.id }, keyFor(`${rowKey(row)}:${part.id}:CLEARED`)))}
          onClose={close}
        />
      );
    } else if (action === 'BOUNCE' && part) {
      overlay = (
        <ReasonPrompt
          {...prompt}
          title={`${row.number}: cheque bounce?`}
          explain={<>{what}<p>Baqaya waisa hi rehta hai{row.parts.length > 1 ? ', baqi hisse apni jagah rehte hain' : ''}. Yeh likhne ke baad badalta nahi.</p></>}
          confirmLabel="Bounce likhein"
          onSubmit={reason => write(() => recordCheque(row, { outcome: 'BOUNCED', reason, part_id: part.id }, keyFor(`${rowKey(row)}:${part.id}:BOUNCED:${reason}`)))}
        />
      );
    } else if (action === 'REJECT') {
      overlay = (
        <ReasonPrompt
          {...prompt}
          title={row.allowed.decide ? `${row.number}: radd karein?` : `${row.number}: ulti entry radd karein?`}
          explain={<>{what}<p>{row.allowed.decide ? 'Baqaya nahi badlega. Wajah list mein nazar aati hai.' : 'Payment lagi rahegi, baqaya nahi badlega.'}</p></>}
          confirmLabel="Radd karein"
          onSubmit={reason => decide(row, { decision: 'REJECT', reason })}
        />
      );
    } else if (action === 'REVERSE') {
      overlay = (
        <>
          <ReasonPrompt
            {...prompt}
            title={`${row.number}: ulti entry`}
            explain={
              <>
                {what}
                {row.parts.length > 1 ? <p>Poori payment wapas hoti hai, jitni lagi thi: {formatRsText(row.counted_amount)}{partial ? ` (${partial})` : ''}.</p> : null}
                <p>
                  {owner ? 'Baqaya foran wapas theek ho jayega.' : 'Owner ki OK ke baad baqaya wapas theek ho jayega.'} Dono lines statement mein rehti hain.
                </p>
              </>
            }
            confirmLabel={owner ? 'Ulti entry karein' : 'Owner ko bhejein'}
            {...(owner ? {} : { alternative: { label: OWNER_PASSWORD.button, onSelect: setReversalReason } })}
            onSubmit={reason => reverse(row, reason)}
          />
          {reversalReason !== null ? (
            <OwnerPasswordDialog
              details={`${row.number} ki ulti entry · ${row.supplier.name} · ${formatRsText(row.counted_amount)}`}
              onSubmit={approver => reverse(row, reversalReason, approver)}
              onClose={() => setReversalReason(null)}
            />
          ) : null}
        </>
      );
    }
  }

  return {
    act: (action, row, part) => {
      if (action === 'APPROVE') void approve(row);
      else setAsking({ action, row, part: part ?? null });
    },
    busy,
    overlay,
  };
}

/** "Clear ho gaya" asks once: it moves the balance, and a receiving cheque has no reversal. */
function ClearChequeDialog({ row, what, onConfirm, onClose }: { row: PaymentRow; what: ReactNode; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function confirm() {
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm();
    } catch (failure) {
      setError(describeLedgerError(failure));
      setSubmitting(false);
    }
  }
  return (
    <Modal
      open
      size="small"
      title={`${row.number}: cheque clear ho gaya?`}
      onClose={onClose}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Wapas
          </Button>
          <Button onClick={() => void confirm()} loading={submitting}>
            Haan, clear ho gaya
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px] text-ink-secondary">
        {error ? <ErrorBox>{error}</ErrorBox> : null}
        {what}
        <p>
          Baqaya abhi {row.direction === 'TO_SUPPLIER' ? 'kam' : 'zyada'} ho jayega.{' '}
          {row.source === 'RECEIVING' ? 'Yeh maal lete waqt diya cheque hai: is ki ulti entry nahi hoti, is liye pehle bank se dekh lein.' : 'Yeh wapas nahi hota; ghalti sirf "Ulti entry" se theek hoti hai.'}
        </p>
      </div>
    </Modal>
  );
}
