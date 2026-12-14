import { formatDateTime } from '../../lib/format';
import { balanceRs, paisaOr0, rs, signedRs } from './cash';
import { formatDay } from './format';
import { ACCOUNT_TEXT, ENTRY_KIND_TEXT, ENTRY_KIND_TEXT_MANAGER } from './messages';
import type { CashEntry } from './types';

/**
 * Pieces of the cash-account screens (pur-2-contract 13.1, 13.2): the kind
 * label of an entry ("Purchase PUR-000123 / PO-000045", "Returned at
 * settlement SET-000004"), the signed amount (green +, red −) and the
 * balance in words.
 */
export function entryTitle(entry: CashEntry, manager = false): string {
  const kinds = manager ? ENTRY_KIND_TEXT_MANAGER : ENTRY_KIND_TEXT;
  const base = kinds[entry.kind];
  if ((entry.kind === 'PURCHASE' || entry.kind === 'PURCHASE_CANCELLED') && entry.purchase) {
    return `${base} ${entry.purchase.purchase_number} / ${entry.purchase.po_number}`;
  }
  if ((entry.kind === 'RETURNED' || entry.kind === 'PAID_TO_PURCHASER') && entry.settlement_number) {
    return `${base} ${entry.settlement_number}`;
  }
  return base;
}

/** "by Ali · from Counter 1 drawer" / "by Ali · in hand" for an advance; "by Ali" otherwise. */
export function entrySource(entry: CashEntry): string {
  const by = ACCOUNT_TEXT.byWhom(entry.recorded_by_name);
  if (entry.kind !== 'ADVANCE') return by;
  if (entry.source === 'POS_DRAWER') return `${by} · ${ACCOUNT_TEXT.fromDrawer(entry.pos_counter_name ?? 'POS')}`;
  return `${by} · ${ACCOUNT_TEXT.inHand}`;
}

export function SignedAmount({ value, className = '' }: { value: string; className?: string }) {
  const amount = paisaOr0(value);
  const tone = amount > 0n ? 'text-success-700' : amount < 0n ? 'text-danger-700' : 'text-ink';
  return (
    <span className={`font-bold tabular-nums ${tone} ${className}`} data-testid="signed-amount">
      {signedRs(amount)}
    </span>
  );
}

/** The balance in words (13.1): "You hold Rs 16,500.00" / "Restaurant owes you Rs 300.00" / "Settled". */
export function balanceWords(balance: string): string {
  const amount = paisaOr0(balance);
  if (amount > 0n) return ACCOUNT_TEXT.holds(rs(amount));
  if (amount < 0n) return ACCOUNT_TEXT.owes(rs(amount));
  return ACCOUNT_TEXT.settled;
}

/** A balance with its sign and colour for the Manager's screens. */
export function BalanceValue({ value, className = '' }: { value: string; className?: string }) {
  const amount = paisaOr0(value);
  const tone = amount > 0n ? 'text-ink' : amount < 0n ? 'text-danger-700' : 'text-ink-muted';
  return <span className={`font-semibold tabular-nums ${tone} ${className}`}>{balanceRs(amount)}</span>;
}

/** One entry of a phone list. */
export function EntryCard({ entry }: { entry: CashEntry }) {
  return (
    <li className="flex flex-col gap-1 rounded-card border border-line bg-canvas px-4 py-3 shadow-card" data-testid={`entry-${entry.id}`}>
      <span className="flex items-start justify-between gap-2">
        <span className="min-w-0 text-[14.5px] font-bold text-ink">{entryTitle(entry)}</span>
        <SignedAmount value={entry.amount} className="shrink-0 text-[15px]" />
      </span>
      {entry.reason ? <span className="text-[13.5px] text-ink-secondary">{entry.reason}</span> : null}
      <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[12.5px] text-ink-muted">
        <span className="tabular-nums">
          {formatDay(entry.entry_date)} · {entry.origin === 'MIGRATION' ? ACCOUNT_TEXT.opening : formatDateTime(entry.created_at)}
        </span>
        <span className="tabular-nums">{ACCOUNT_TEXT.balanceAfter(balanceRs(entry.balance_after))}</span>
      </span>
      {entry.kind === 'ADVANCE' ? <span className="text-[12.5px] text-ink-muted">{entrySource(entry)}</span> : null}
    </li>
  );
}
