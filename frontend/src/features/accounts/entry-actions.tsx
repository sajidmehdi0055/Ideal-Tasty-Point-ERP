import { useState, type ReactNode } from 'react';
import { Button, useToast } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { ReasonPrompt } from '../purchasing/purchase-orders/ReasonDialog';
import { useRequestKeys } from '../purchasing/supplier-ledger/hooks';
import { formatRsText } from '../stock/receiving/helpers';
import { decideEntry, reverseEntry } from './api';
import { describeAccountsError, describeReversalError, isStale, REASON_LABELS, STATE_CHIP } from './messages';
import type { EntryDetail, EntryRow } from './types';

export type EntryAction = 'APPROVE' | 'REJECT' | 'REVERSE';

/** The buttons the server allows on this entry now (`allowed`); "–" when there is none. */
export function EntryButtons({ row, onAction, busy }: { row: EntryRow; onAction: (action: EntryAction, row: EntryRow) => void; busy: string | null }) {
  const buttons: { action: EntryAction; label: string; variant: 'primary' | 'secondary' | 'danger-text' }[] = [];
  if (row.allowed.decide) buttons.push({ action: 'APPROVE', label: 'OK karein', variant: 'primary' }, { action: 'REJECT', label: 'Radd', variant: 'danger-text' });
  if (row.allowed.reverse) buttons.push({ action: 'REVERSE', label: 'Ulti entry', variant: 'secondary' });
  if (buttons.length === 0) return <>–</>;
  return (
    <span className="flex flex-wrap gap-2 py-1">
      {buttons.map(({ action, label, variant }) => (
        <Button
          key={action}
          size="sm"
          variant={variant}
          onClick={() => onAction(action, row)}
          loading={action === 'APPROVE' && busy === row.id}
          disabled={busy === row.id}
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
 * OK, Radd and Ulti entry of an accounting entry (contract 7; picture Voucher), shared by the list and the entry's own
 * dialog, in the way of the supplier payments (Mahir 4.4). OK acts at once; Radd and Ulti entry ask for the reason.
 * `onChanged` gets the saved entry (for Ulti entry: the new reversal), or null when someone else was first (409).
 */
export function useEntryActions(onChanged: (saved: EntryDetail | null) => void): {
  act: (action: EntryAction, row: EntryRow) => void;
  busy: string | null;
  overlay: ReactNode;
} {
  const toast = useToast();
  const owner = useCan()('accounts.entry.approve');
  const keyFor = useRequestKeys();
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ action: Exclude<EntryAction, 'APPROVE'>; row: EntryRow } | null>(null);

  /** Runs one write; a 409 "already done" closes the question and reads the list again, other errors are thrown on. */
  async function write(call: () => Promise<EntryDetail>) {
    try {
      const saved = await call();
      setAsking(null);
      toast.success({ title: `${saved.number}: ${STATE_CHIP[saved.state].label}`, detail: `${saved.narration} · ${formatRsText(saved.amount)}` });
      onChanged(saved);
    } catch (error) {
      if (!isStale(error)) throw error;
      setAsking(null);
      toast.error({ title: 'Pehle hi ho chuka', detail: describeAccountsError(error) });
      onChanged(null);
    }
  }

  async function approve(row: EntryRow) {
    if (busy) return;
    setBusy(row.id);
    try {
      await write(() => decideEntry(row.id, { decision: 'APPROVE' }, keyFor(`${row.id}:APPROVE`)));
    } catch (error) {
      toast.error({ title: `${row.number} OK nahi ho saki`, detail: describeAccountsError(error) });
    } finally {
      setBusy(null);
    }
  }

  let overlay: ReactNode = null;
  if (asking) {
    const { action, row } = asking;
    const what = (
      <p className="font-semibold text-ink">
        {row.narration} · {formatRsText(row.amount)}
      </p>
    );
    const prompt = { keepLabel: 'Wapas', hint: 'Lazmi. Record mein rehti hai.', labels: REASON_LABELS, describe: describeAccountsError, onClose: () => setAsking(null) };
    overlay =
      action === 'REJECT' ? (
        <ReasonPrompt
          {...prompt}
          title={`${row.number}: radd karein?`}
          explain={<>{what}<p>Radd hui entry hisaab mein kabhi nahi lagti. Wajah list mein nazar aati hai.</p></>}
          confirmLabel="Radd karein"
          onSubmit={reason => write(() => decideEntry(row.id, { decision: 'REJECT', reason }, keyFor(`${row.id}:REJECT:${reason}`)))}
        />
      ) : (
        <ReasonPrompt
          {...prompt}
          describe={describeReversalError}
          title={`${row.number}: ulti entry`}
          explain={
            <>
              {what}
              <p>
                {owner ? 'Ulti entry foran hisaab mein lag jayegi.' : 'Owner ki OK ke baad ulti entry hisaab mein lagegi.'} Us ki tareekh aaj ki hoti hai; jab tak purane baqaye save nahi hue, isi
                entry ki tareekh. Dono entries record mein rehti hain, koi delete nahi hoti.
              </p>
            </>
          }
          confirmLabel={owner ? 'Ulti entry karein' : 'Owner ko bhejein'}
          onSubmit={reason => write(() => reverseEntry(row.id, reason, keyFor(`${row.id}:REVERSE:${reason}`)))}
        />
      );
  }

  return {
    act: (action, row) => {
      if (action === 'APPROVE') void approve(row);
      else setAsking({ action, row });
    },
    busy,
    overlay,
  };
}
