import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, Modal, Select } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatTime } from '../../../lib/format';
import { listDays, listExpenseHeads, listExpenses, type ExpenseListQuery } from '../api';
import { describeTopBarError, TOP_BAR_TEXT } from '../messages';
import { formatRs, paisaOf } from '../money';
import { longDate } from '../reports/DaySummary80';
import type { BusinessDay, ExpenseHead, ExpenseListAnswer, ExpenseRow, ShiftDetail } from '../types';
import { PrintPortal } from './receipt/print';
import { ExpenseListSlip } from './receipt/Receipts';
import type { CorrectionTarget } from './shift-parts';

/**
 * Mahir 1.10 Expense List (docs/engineering/mahir-1.10-top-bar-contract.md 6.3, 9 F-3, D-10; design `dList`).
 * Without `pos.shift.manage` the server gives only the caller's own shifts: "Meri khuli shift" (his open shift) or
 * a business day of his. With it: every shift of the branch, filtered by day, head and "Meri shift" / "Sab cashiers".
 * Totals come from the server over the whole filter. "Ghalat hai — wapas karein" only on an uncorrected expense of
 * the caller's own open shift (D-9); Print = the 80 mm `ExpenseListSlip`.
 */
type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; answer: ExpenseListAnswer; more: 'idle' | 'loading' | 'error' };

const PAGE = 50;

export function ExpenseListDialog({
  openShift,
  canCorrect,
  canManage,
  refreshToken,
  onCorrect,
  onClose,
}: {
  /** The caller's open shift (null = none). */
  openShift: ShiftDetail | null;
  /** `pos.cash.inout`: may write the correction. */
  canCorrect: boolean;
  /** `pos.shift.manage`: every shift and the cashier filter. */
  canManage: boolean;
  /** Changes after a correction: the list is read again. */
  refreshToken: number;
  onCorrect: (target: CorrectionTarget) => void;
  onClose: () => void;
}) {
  const user = useCurrentUser();
  const canDays = can(user, 'pos.day.manage');
  const [dayId, setDayId] = useState(canManage ? (openShift?.business_day_id ?? '') : '');
  const [headId, setHeadId] = useState('');
  const [mine, setMine] = useState(false);
  const [heads, setHeads] = useState<ExpenseHead[]>([]);
  const [days, setDays] = useState<BusinessDay[]>([]);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [printing, setPrinting] = useState<ReactNode | null>(null);
  const donePrinting = useCallback(() => setPrinting(null), []);

  // The filters' lists: the active heads (6.1) and, for a holder of pos.day.manage, the recent business days.
  useEffect(() => {
    let ignore = false;
    listExpenseHeads().then(
      list => {
        if (!ignore) setHeads(list);
      },
      () => undefined, // the head filter is optional; the list itself shows its own error
    );
    if (canDays) {
      listDays({ limit: 31 }).then(
        page => {
          if (ignore) return;
          setDays(page.rows);
          if (canManage) setDayId(current => current || (page.rows[0]?.id ?? ''));
        },
        () => undefined,
      );
    }
    return () => {
      ignore = true;
    };
  }, [canDays, canManage]);

  // A Cashier without a day: his open shift (no open shift: nothing to ask).
  const ownOpenOnly = !canManage && dayId === '';
  const waitingForDay = canManage && dayId === '' && canDays && days.length === 0;
  const query: ExpenseListQuery = {
    day_id: dayId || undefined,
    head_id: headId || undefined,
    cashier_id: canManage && mine && user ? user.id : undefined,
    shift_id: ownOpenOnly ? openShift?.id : undefined,
    limit: PAGE,
  };
  const queryKey = JSON.stringify(query);
  const nothingToAsk = ownOpenOnly && !openShift;

  useEffect(() => {
    if (nothingToAsk || waitingForDay) return undefined;
    let ignore = false;
    // A new filter keeps the rows on screen until its answer arrives (11.6 pattern).
    listExpenses(JSON.parse(queryKey) as ExpenseListQuery).then(
      answer => {
        if (!ignore) setLoad({ status: 'live', answer, more: 'idle' });
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeTopBarError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [queryKey, nothingToAsk, waitingForDay, refreshToken, token]);

  function loadMore() {
    if (load.status !== 'live' || !load.answer.next_cursor) return;
    const cursor = load.answer.next_cursor;
    setLoad({ ...load, more: 'loading' });
    listExpenses({ ...query, cursor }).then(
      next =>
        setLoad(current =>
          current.status === 'live' ? { status: 'live', answer: { ...current.answer, items: [...current.answer.items, ...next.items], next_cursor: next.next_cursor }, more: 'idle' } : current,
        ),
      () => setLoad(current => (current.status === 'live' ? { ...current, more: 'error' } : current)),
    );
  }

  const correctable = (row: ExpenseRow) => canCorrect && openShift !== null && row.shift_id === openShift.id && row.cashier_id === user?.id && row.corrected === null;
  const dayLabel = dayId === '' ? TOP_BAR_TEXT.myOpenShift : (days.find(day => day.id === dayId)?.business_date ?? openShift?.business_date ?? '');
  const filterText = [
    dayId === '' ? TOP_BAR_TEXT.myOpenShift : `${TOP_BAR_TEXT.day} ${dayLabel ? longDate(dayLabel) : ''}`,
    headId ? (heads.find(head => head.id === headId)?.name ?? '') : TOP_BAR_TEXT.allHeads,
    ...(canManage ? [mine ? TOP_BAR_TEXT.myShift : TOP_BAR_TEXT.allCashiers] : []),
  ].join(' · ');

  const dayOptions = [
    ...(!canManage ? [{ value: '', label: TOP_BAR_TEXT.myOpenShift }] : []),
    ...days.map(day => ({ value: day.id, label: `${longDate(day.business_date)}${day.status === 'OPEN' ? ' (khula)' : ''}` })),
    // The open shift's day when the days list is not available (no pos.day.manage).
    ...(openShift && !days.some(day => day.id === openShift.business_day_id) && canManage ? [{ value: openShift.business_day_id, label: longDate(openShift.business_date) }] : []),
  ];

  let body: ReactNode;
  if (nothingToAsk) body = <p className="py-6 text-center text-[13.5px] text-ink-muted">{TOP_BAR_TEXT.noOpenShiftList}</p>;
  else if (load.status === 'loading' || waitingForDay)
    body = (
      <p className="py-6 text-center text-[13.5px] text-ink-muted" role="status">
        Loading expenses…
      </p>
    );
  else if (load.status === 'error')
    body = (
      <p role="alert" className="flex flex-wrap items-center justify-center gap-2 py-6 text-[13.5px] font-medium text-danger-700">
        {load.message}
        <Button size="xs" variant="secondary" onClick={() => setToken(value => value + 1)}>
          Try again
        </Button>
      </p>
    );
  else {
    const { items, totals } = load.answer;
    body = (
      <>
        <div className="max-h-[50vh] overflow-auto rounded-control border border-line">
          <table className="w-full text-[13.5px]" aria-label={TOP_BAR_TEXT.listTitle}>
            <thead className="sticky top-0 bg-canvas-muted text-left text-[12px] font-semibold text-ink-secondary">
              <tr>
                <th className="px-3 py-2">{TOP_BAR_TEXT.colTime}</th>
                <th className="px-3 py-2">{TOP_BAR_TEXT.colHead}</th>
                <th className="px-3 py-2">{TOP_BAR_TEXT.colDetail}</th>
                <th className="px-3 py-2">{TOP_BAR_TEXT.colBy}</th>
                <th className="px-3 py-2 text-right">{TOP_BAR_TEXT.colAmount}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {items.map(row => (
                <tr key={row.entry_id} data-testid={`expense-${row.entry_id}`}>
                  <td className="px-3 py-2 tabular-nums text-ink-secondary">
                    {formatTime(row.created_at)}
                    {dayId === '' ? null : <span className="block text-[11.5px]">{row.counter_name}</span>}
                  </td>
                  <td className="px-3 py-2 font-semibold text-ink">{row.head_name}</td>
                  <td className="px-3 py-2 text-ink-secondary">
                    {row.reason}
                    {row.corrected ? <span className="block text-[12px]">Wapas: {row.corrected.reason}</span> : null}
                  </td>
                  <td className="px-3 py-2">{row.cashier_name}</td>
                  <td className={`whitespace-nowrap px-3 py-2 text-right font-bold tabular-nums ${row.corrected ? 'text-ink-muted line-through' : 'text-ink'}`}>{formatRs(row.amount.replace(/^-/, ''))}</td>
                  <td className="px-3 py-2 text-right">
                    {row.corrected ? (
                      <Badge tone="warning">{TOP_BAR_TEXT.corrected}</Badge>
                    ) : correctable(row) ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        className="whitespace-nowrap"
                        onClick={() => onCorrect({ entry_id: row.entry_id, head_name: row.head_name, amount: row.amount.replace(/^-/, ''), reason: row.reason })}
                      >
                        {TOP_BAR_TEXT.undo}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-ink-muted">
                    {TOP_BAR_TEXT.noExpenses}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {load.answer.next_cursor ? (
          <div className="flex justify-center">
            <Button size="sm" variant="ghost" onClick={loadMore} loading={load.more === 'loading'}>
              {load.more === 'error' ? 'Try again' : TOP_BAR_TEXT.loadMore} ({items.length} / {totals.count})
            </Button>
          </div>
        ) : null}
        {totals.by_head.length > 0 ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-secondary" aria-label={TOP_BAR_TEXT.byHead}>
            {totals.by_head.map(head => (
              <li key={head.head_id}>
                {head.head_name} ({head.count}) <strong className="tabular-nums text-ink">{formatRs(head.net)}</strong>
              </li>
            ))}
          </ul>
        ) : null}
        {paisaOf(totals.corrected) !== 0n ? (
          <p className="flex justify-between text-[13px] text-ink-secondary" data-testid="expense-gross">
            <span>
              {TOP_BAR_TEXT.gross} {formatRs(totals.gross)} · {TOP_BAR_TEXT.correctedTotal} −{formatRs(totals.corrected.replace(/^-/, ''))}
            </span>
          </p>
        ) : null}
        <p className="flex justify-between text-[18px] font-extrabold text-ink" data-testid="expense-total">
          <span>{TOP_BAR_TEXT.total}</span>
          <span className="tabular-nums">{formatRs(totals.net)}</span>
        </p>
      </>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={TOP_BAR_TEXT.listTitle}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {TOP_BAR_TEXT.close}
          </Button>
          <Button
            variant="secondary"
            disabled={load.status !== 'live' || nothingToAsk}
            onClick={() => {
              if (load.status !== 'live') return;
              setPrinting(<ExpenseListSlip title={filterText} rows={load.answer.items} totals={load.answer.totals} printedAt={new Date().toISOString()} printedBy={user?.display_name ?? ''} />);
            }}
          >
            {TOP_BAR_TEXT.print}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="expense-list">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {dayOptions.length > 0 ? <Select label={TOP_BAR_TEXT.day} value={dayId} onChange={event => setDayId(event.target.value)} options={dayOptions} /> : null}
          <Select
            label={TOP_BAR_TEXT.colHead}
            value={headId}
            onChange={event => setHeadId(event.target.value)}
            options={[{ value: '', label: TOP_BAR_TEXT.allHeads }, ...heads.map(head => ({ value: head.id, label: head.active ? head.name : `${head.name} (band)` }))]}
          />
          {canManage ? (
            <Select
              label="Cashier"
              value={mine ? 'MINE' : 'ALL'}
              onChange={event => setMine(event.target.value === 'MINE')}
              options={[
                { value: 'MINE', label: TOP_BAR_TEXT.myShift },
                { value: 'ALL', label: TOP_BAR_TEXT.allCashiers },
              ]}
            />
          ) : null}
        </div>
        {body}
        <p className="text-[12px] text-ink-muted">{TOP_BAR_TEXT.listNote}</p>
      </div>
      {printing ? <PrintPortal onDone={donePrinting}>{printing}</PrintPortal> : null}
    </Modal>
  );
}
