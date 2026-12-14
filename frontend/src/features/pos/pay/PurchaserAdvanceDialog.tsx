import { useEffect, useState } from 'react';
import { Button, Input, Modal, Select } from '../../../design-system/components';
import { ApiError, apiClient } from '../../../lib/api-client';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { describePosError } from '../messages';
import { formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import { retryable } from '../order/send-utils';
import type { ShiftDetail } from '../types';

/**
 * POS-owned "Purchaser advance" on My shift (docs/engineering/pur-2-contract.md
 * 13.4, owner PKQ-83; MODULE-BOUNDARIES B-1). The cashier gives a purchaser an
 * advance from his own open drawer: one request writes his shift's CASH_OUT
 * and the purchaser's ADVANCE. It calls the public Purchaser API (8.6a, 8.6)
 * through the shared client with its own minimal types and imports nothing
 * from features/purchaser/. The picker shows names only; no balance is ever
 * read or shown (the answer for a Cashier is `view: 'GIVER'`). One
 * Idempotency-Key per dialog, kept until success or close.
 */
interface AdvanceRecipient {
  purchaser_id: string;
  name: string;
}

/** The parts of the 8.6 answer this screen reads (no balance on any path). */
interface AdvanceAnswer {
  view: 'FULL' | 'GIVER';
  entry: { id: string; amount: string };
  pos?: { shift_id: string; counter_name: string; drawer_after: string };
}

const NOTE_MIN = 3;
const NOTE_MAX = 300;

export function listAdvanceRecipients(): Promise<AdvanceRecipient[]> {
  return apiClient.get<AdvanceRecipient[]>('/api/purchaser/advance-recipients');
}

export function giveDrawerAdvance(purchaserId: string, body: { amount: string; note?: string }, idempotencyKey: string): Promise<AdvanceAnswer> {
  return apiClient.post<AdvanceAnswer>(
    `/api/purchaser/accounts/${encodeURIComponent(purchaserId)}/advances`,
    { ...body, source: 'POS_DRAWER' },
    { headers: { 'Idempotency-Key': idempotencyKey } },
  );
}

type Recipients = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; list: AdvanceRecipient[] };

export function PurchaserAdvanceDialog({
  shift,
  onGiven,
  onShiftNotOpen,
  onClose,
}: {
  shift: ShiftDetail;
  onGiven: (purchaserName: string) => void;
  /** 409 NO_OPEN_SHIFT / SHIFT_NOT_OPEN: the page reads the shift again. */
  onShiftNotOpen: () => void;
  onClose: () => void;
}) {
  const [recipients, setRecipients] = useState<Recipients>({ status: 'loading' });
  const [recipientsToken, setRecipientsToken] = useState(0);
  const [purchaserId, setPurchaserId] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [drawer, setDrawer] = useState(() => paisaOf(shift.figures.expected_cash));
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [saving, setSaving] = useState(false);
  const [key] = useState(newIdempotencyKey);

  useEffect(() => {
    let ignore = false;
    listAdvanceRecipients().then(
      list => {
        if (ignore) return;
        setRecipients({ status: 'live', list });
        setPurchaserId(current => (list.some(entry => entry.purchaser_id === current) ? current : list.length === 1 ? list[0]!.purchaser_id : ''));
      },
      (failure: unknown) => {
        if (!ignore) setRecipients({ status: 'error', message: describePosError(failure) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [recipientsToken]);

  const list = recipients.status === 'live' ? recipients.list : [];
  const chosen = list.find(entry => entry.purchaser_id === purchaserId) ?? null;
  const amountPaisa = amount.trim() === '' ? null : parseAmount(amount);
  let amountError: string | undefined;
  if (amount.trim() !== '' && (amountPaisa === null || amountPaisa === 0n)) amountError = 'Type an amount above 0, like 5000.';
  else if (amountPaisa !== null && amountPaisa > drawer) amountError = `Only ${formatRs(drawer)} in your drawer.`;
  const noteText = note.trim();
  const noteError = noteText !== '' && noteText.length < NOTE_MIN ? `Write at least ${NOTE_MIN} characters, or leave it empty.` : noteText.length > NOTE_MAX ? `At most ${NOTE_MAX} characters.` : undefined;
  const valid = chosen !== null && amountPaisa !== null && amountPaisa > 0n && !amountError && !noteError;

  async function give() {
    if (!valid || !chosen || amountPaisa === null) return;
    setSaving(true);
    setError(null);
    setRetry(false);
    try {
      await giveDrawerAdvance(chosen.purchaser_id, { amount: fromPaisa(amountPaisa), ...(noteText ? { note: noteText } : {}) }, key);
      onGiven(chosen.name);
    } catch (failure) {
      if (retryable(failure)) {
        // Stay on the confirmation: Retry sends the same request with the same key.
        setRetry(true);
        setError('The advance did not reach the server (or its answer was lost). Retry saves it once — never twice.');
        return;
      }
      setConfirming(false);
      const code = failure instanceof ApiError ? failure.code : '';
      if (code === 'CASH_OUT_EXCEEDS_DRAWER') {
        const cash = failure instanceof ApiError && typeof failure.details?.expected_cash === 'string' ? failure.details.expected_cash : null;
        if (cash !== null) setDrawer(paisaOf(cash));
        setError(`Only ${formatRs(cash ?? drawer)} in your drawer.`);
      } else if (code === 'NO_OPEN_SHIFT' || code === 'SHIFT_NOT_OPEN') {
        setError('Your shift is not open.');
        onShiftNotOpen();
      } else if (code === 'PURCHASER_NOT_ACTIVE' || code === 'PURCHASER_NOT_FOUND') {
        setError('This purchaser cannot receive an advance now. The list was read again; choose again.');
        setPurchaserId('');
        setRecipientsToken(value => value + 1);
      } else setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title="Purchaser advance"
      onClose={onClose}
      dismissible={!saving}
      footer={
        confirming ? (
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={saving}>
              Back
            </Button>
            <Button onClick={() => void give()} loading={saving}>
              {retry ? 'Retry' : 'Give advance'}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => setConfirming(true)} disabled={!valid}>
              Give advance
            </Button>
          </>
        )
      }
    >
      {confirming && chosen && amountPaisa !== null ? (
        <div className="flex flex-col gap-3">
          <p className="text-[15px] font-semibold text-ink" data-testid="purchaser-advance-confirm">
            Give {formatRs(amountPaisa)} to {chosen.name} from your drawer?
          </p>
          {error ? (
            <p role="alert" className="text-[13px] font-medium text-danger-700">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={event => {
            event.preventDefault();
            if (valid) setConfirming(true);
          }}
        >
          <p className="text-[13.5px] text-ink-secondary" data-testid="purchaser-advance-drawer">
            {shift.counter_name} · In drawer <strong className="text-ink">{formatRs(drawer)}</strong>
          </p>
          {recipients.status === 'error' ? (
            <p role="alert" className="flex items-center justify-between gap-2 text-[13px] font-medium text-danger-700">
              <span>{recipients.message}</span>
              <Button size="sm" variant="ghost" onClick={() => {
                setRecipients({ status: 'loading' });
                setRecipientsToken(value => value + 1);
              }}>
                Retry
              </Button>
            </p>
          ) : (
            <Select
              label="Purchaser"
              placeholder={recipients.status === 'loading' ? 'Loading purchasers…' : list.length === 0 ? 'No active purchaser' : 'Choose the purchaser'}
              options={list.map(entry => ({ value: entry.purchaser_id, label: entry.name }))}
              value={purchaserId}
              onChange={event => setPurchaserId(event.target.value)}
              disabled={recipients.status !== 'live' || list.length === 0}
              required
            />
          )}
          <Input label="Amount" inputMode="decimal" autoComplete="off" value={amount} onChange={event => setAmount(event.target.value)} error={amountError} required autoFocus data-autofocus />
          <Input label="Note (optional)" value={note} maxLength={NOTE_MAX + 20} onChange={event => setNote(event.target.value.replace(/\r\n|\r|\n/g, ' '))} error={noteError} />
          {error ? (
            <p role="alert" className="text-[13px] font-medium text-danger-700">
              {error}
            </p>
          ) : null}
          <button type="submit" hidden />
        </form>
      )}
    </Modal>
  );
}
