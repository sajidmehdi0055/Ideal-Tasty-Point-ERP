import { useState, type ReactNode } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { payRiderDebt } from '../api';
import { useActionKey } from '../approvals/parts';
import { describePosError } from '../messages';
import { formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import type { Money, RiderDebtPayment, RiderRow } from '../types';
import { RiderDebtReceiptPrint } from './receipt/RiderDebtReceipt';
import { reasonError } from './DeliveryChargeDialog';

/**
 * "Receive debt" (docs/engineering/pos-5-contract.md 5.5, 6.14, 14.7; PKQ-70): `pos.rider.receive`, into the
 * caller's own open shift. The amount (at most what he owes), an optional note, `Idempotency-Key`; the debt
 * receipt prints in two copies (rider and shop) — "RIDER DEBT 4 · Imran · Rs 200 · owes now Rs 450".
 */
export function DebtDialog({
  rider,
  hasShift,
  receiptText,
  print,
  onDone,
  onClose,
}: {
  rider: Pick<RiderRow, 'id' | 'name' | 'debt'>;
  hasShift: boolean;
  receiptText: { header: string | null; footer: string | null };
  print: (node: ReactNode) => void;
  onDone: (result: { payment: RiderDebtPayment; rider: RiderRow }) => void;
  onClose: () => void;
}) {
  const [debt, setDebt] = useState<Money>(rider.debt);
  const [amount, setAmount] = useState(fromPaisa(paisaOf(rider.debt)));
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const keyFor = useActionKey();

  const paisa = parseAmount(amount);
  const amountProblem = paisa === null || paisa <= 0n ? 'Enter an amount like 200.' : paisa > paisaOf(debt) ? `Not more than he owes (${formatRs(debt)}).` : null;
  const noteProblem = note.trim() === '' ? null : reasonError(note);

  async function submit() {
    if (amountProblem || noteProblem || paisa === null || !hasShift) return;
    const body = { amount: fromPaisa(paisa), expected_debt: debt, ...(note.trim() ? { note: note.trim() } : {}) };
    setSaving(true);
    setProblem(null);
    try {
      const answer = await payRiderDebt(rider.id, body, keyFor(body));
      print(
        <>
          <RiderDebtReceiptPrint receipt={{ ...answer.receipt, header: answer.receipt.header ?? receiptText.header, footer: answer.receipt.footer ?? receiptText.footer }} copy="RIDER" />
          <div style={{ breakAfter: 'page' }} />
          <RiderDebtReceiptPrint receipt={{ ...answer.receipt, header: answer.receipt.header ?? receiptText.header, footer: answer.receipt.footer ?? receiptText.footer }} copy="SHOP" />
        </>,
      );
      onDone({ payment: answer.payment, rider: answer.rider });
    } catch (error) {
      if (error instanceof ApiError && (error.code === 'DEBT_CHANGED' || error.code === 'DEBT_EXCEEDED') && typeof error.details?.debt === 'string') setDebt(error.details.debt);
      setProblem(describePosError(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Receive debt — ${rider.name}`}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} loading={saving} disabled={!hasShift}>
            Receive {paisa !== null && paisa > 0n ? formatRs(fromPaisa(paisa)) : ''}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="debt-dialog">
        <p className="text-[15px] font-semibold text-ink" data-testid="debt-owed">
          Owes from write-off {formatRs(debt)}
        </p>
        <Input label="Amount (Rs)" value={amount} inputMode="decimal" onChange={event => setAmount(event.target.value)} error={amountProblem ?? undefined} autoComplete="off" data-autofocus />
        <Input label="Note (optional)" value={note} onChange={event => setNote(event.target.value)} error={noteProblem ?? undefined} autoComplete="off" />
        <p className="text-[12.5px] text-ink-secondary">Cash into your own shift. The receipt prints for the rider and the shop.</p>
        {!hasShift ? <p className="text-[13px] font-medium text-warning-700">Open your shift to receive cash.</p> : null}
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
