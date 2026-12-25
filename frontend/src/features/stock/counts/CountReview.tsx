import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Badge, Button, Modal, PageIntro, SummaryTiles, useToast, type SummaryTile } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { CircleAlertIcon, PrinterIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { formatDateTime, formatQuantity, formatSignedQuantity, plural, unitLabel } from '../../../lib/format';
import { A4Print } from '../../pos/reports/DayReportPage';
import { PressedGroup } from '../adjustments/parts';
import { useReasonList } from '../components/ReasonSettings';
import { PrintTable } from '../reports/shared';
import { isZeroQuantity } from '../quantity';
import { finaliseCount, listCountReasons, sendBackCount, setCountReasons } from './api';
import { differenceSign, netRs, paisaText, reasonsForDifference, rsAmount, rsTone, signedRs, sumPaisa } from './closing';
import { CountReasonDialog } from './CountReasonDialog';
import { describeCountError, errorDetail } from './messages';
import { MovementsSinceDialog } from './MovementsSinceDialog';
import { MAX_COUNT_HEADER_NOTE_CHARS, MAX_COUNT_NOTE_CHARS, type CountReason, type CountReasonLineInput, type StockCount, type StockCountLine } from './types';

// Design Reconcile.dc.html: Item, System, Gini, Farq, Farq Rs, Wajah, Note, Dobara ginein.
const BASE_COLUMNS: ColumnDef[] = [
  // Minimum widths add up to the content width at 1024 px, so nothing is cut there; wider screens get the defaults.
  { id: 'item', label: 'Item', required: true, minWidth: 136, defaultWidth: 220 },
  { id: 'system', label: 'System', minWidth: 86, defaultWidth: 96, align: 'right' },
  { id: 'counted', label: 'Gini', required: true, minWidth: 72, defaultWidth: 88, align: 'right' },
  { id: 'difference', label: 'Farq', required: true, minWidth: 76, defaultWidth: 92, align: 'right' },
  { id: 'value', label: 'Farq Rs', minWidth: 132, defaultWidth: 136, align: 'right' },
  { id: 'reason', label: 'Wajah', required: true, minWidth: 166, defaultWidth: 280 },
  { id: 'note', label: 'Note', minWidth: 84, defaultWidth: 170 },
  { id: 'recount', label: 'Dobara', minWidth: 140, defaultWidth: 150 },
];
const COLUMN_SETS = {
  reviewRs: BASE_COLUMNS,
  review: BASE_COLUMNS.filter(column => column.id !== 'value'),
  resultRs: BASE_COLUMNS.filter(column => column.id !== 'recount'),
  result: BASE_COLUMNS.filter(column => column.id !== 'recount' && column.id !== 'value'),
};

interface Draft {
  reason_id: string;
  note: string;
}
type SaveState = { state: 'saving' } | { state: 'error'; message: string };

/** "− 1.5" / "+ 2" as in the design (the unit is in the item cell). */
function signedQuantityText(value: string): string {
  const text = formatSignedQuantity(value).text;
  return text.replace(/^([+\-−])\s*/, (_, sign: string) => `${sign === '+' ? '+' : '−'} `);
}

interface FinaliseFailure {
  message: string;
  lines: { name: string; detail: string }[];
}

interface CountReviewProps {
  count: StockCount;
  title: string;
  meta: ReactNode;
  /** The page's own action (Ginti radd karein). */
  extraActions?: ReactNode;
  onChanged: (count: StockCount) => void;
  /** 409 COUNT_STATUS_CONFLICT / COUNT_CHANGED: someone else changed the count. */
  onStale: () => void;
  /** Live data: true while a dialog is open or a reason is being saved (the page then shows a bar instead of reloading). */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * Reconciliation (Mahir 4.7; design Reconcile.dc.html; contract D-6 … D-8,
 * D-11; finaliser view, `count.finalise`). Per line the system stock when the
 * line was counted, the counted quantity, the difference and (with
 * `item.cost.view`) its Rs — today's cost "≈" while waiting, the stored figure
 * once posted. Every line with a difference needs a reason that fits its
 * direction (and a note where the reason asks for one) before "Post karein"
 * (PKQ-204): Post stays off and says why. Reasons are saved as they are
 * chosen (`PUT /:id/reasons`) and go with the Post too. Lines ticked "Dobara
 * ginein" go back to the counter ("Chuni lines dobara ginwayein").
 */
export function CountReview({ count, title, meta, extraActions, onChanged, onStale, onBusyChange }: CountReviewProps) {
  const toast = useToast();
  const can = useCan();
  const showRs = can('item.cost.view');
  const reviewing = count.status === 'SUBMITTED';
  const columns = COLUMN_SETS[`${reviewing ? 'review' : 'result'}${showRs ? 'Rs' : ''}` as keyof typeof COLUMN_SETS];
  const settings = useTableSettings(`stock-count-${reviewing ? 'reconcile' : 'result'}${showRs ? '-rs' : ''}`, columns);
  const reasons = useReasonList<CountReason>(listCountReasons, describeCountError, true);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(count.lines.map(line => [line.id, { reason_id: line.reason?.id ?? '', note: line.reason?.note ?? '' }])),
  );
  const [saves, setSaves] = useState<Record<string, SaveState>>({});
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [view, setView] = useState<'diff' | 'all'>('diff');
  const [dialog, setDialog] = useState<'send-back' | 'finalise' | null>(null);
  const [movementsOf, setMovementsOf] = useState<StockCountLine | null>(null);
  const [failure, setFailure] = useState<FinaliseFailure | null>(null);
  const [printing, setPrinting] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const saving = Object.values(saves).some(entry => entry.state === 'saving');
  useEffect(() => {
    onBusyChange?.(dialog !== null || saving);
  }, [dialog, saving, onBusyChange]);

  const differenceOf = (line: StockCountLine) => line.result?.difference_quantity ?? line.difference_quantity ?? null;
  const withDifference = count.lines.filter(line => differenceSign(differenceOf(line)) !== 0);
  const nameById = useMemo(() => new Map(count.lines.map(line => [line.id, line.item_name])), [count.lines]);
  const reasonById = useMemo(() => new Map((reasons.state.status === 'live' ? reasons.state.reasons : []).map(reason => [reason.id, reason])), [reasons.state]);
  const draftOf = (line: StockCountLine): Draft => drafts[line.id] ?? { reason_id: line.reason?.id ?? '', note: line.reason?.note ?? '' };
  const noteNeeded = (line: StockCountLine) => {
    const draft = draftOf(line);
    return draft.reason_id !== '' && reasonById.get(draft.reason_id)?.note_required === true && draft.note.trim() === '';
  };

  const shortLines = withDifference.filter(line => differenceSign(differenceOf(line)) < 0);
  const overLines = withDifference.filter(line => differenceSign(differenceOf(line)) > 0);
  const estimated = count.lines.some(line => line.value_estimated === true);
  const hasRs = showRs && count.lines.some(line => line.difference_value !== undefined);
  const shortPaisa = sumPaisa(shortLines.map(line => line.difference_value));
  const overPaisa = sumPaisa(overLines.map(line => line.difference_value));

  const missingReason = reviewing ? withDifference.filter(line => draftOf(line).reason_id === '') : [];
  const missingNote = reviewing ? withDifference.filter(noteNeeded) : [];
  const chosenForRecount = count.lines.filter(line => selected.has(line.id));
  const waiting = reviewing ? count.lines.filter(line => (line.incoming_transfers_pending ?? 0) > 0) : [];
  const minus = reviewing ? count.lines.filter(line => line.adjustment_blocked) : [];
  const postBlocked = missingReason.length > 0 || missingNote.length > 0 || chosenForRecount.length > 0 || saving;

  /** A side's Rs card: the sum of the stored / estimated values; "— (cost nahi)" when none of its lines has a cost. */
  const sideValue = (lines: StockCountLine[], paisa: bigint) =>
    lines.length > 0 && lines.every(line => line.difference_value === null || line.difference_value === undefined) ? '— (cost nahi)' : rsAmount(paisaText(paisa), estimated);
  const sideNote = (lines: StockCountLine[]) => {
    const missing = lines.filter(line => line.difference_value === null).length;
    return `${plural(lines.length, 'line', 'lines')}${missing > 0 && missing < lines.length ? `, ${missing} bina cost` : ''}`;
  };
  const tiles: SummaryTile[] = [
    { id: 'lines', label: 'Lines', value: count.lines.length, note: `${count.lines.length - withDifference.length} barabar, ${withDifference.length} mein farq` },
    { id: 'short', label: 'Kam nikla', value: hasRs ? sideValue(shortLines, shortPaisa) : shortLines.length, note: hasRs ? sideNote(shortLines) : plural(shortLines.length, 'line', 'lines') },
    { id: 'over', label: 'Zyada nikla', value: hasRs ? sideValue(overLines, overPaisa) : overLines.length, note: hasRs ? sideNote(overLines) : plural(overLines.length, 'line', 'lines') },
    ...(hasRs ? [{ id: 'net', label: 'Net', value: withDifference.length > 0 && withDifference.every(line => line.difference_value === null) ? '— (cost nahi)' : netRs(paisaText(shortPaisa + overPaisa), estimated), note: reviewing ? 'Post par stock ledger mein' : 'stock ledger mein' }] : []),
  ];

  function saveReason(line: StockCountLine, draft: Draft) {
    if (!reviewing || draft.reason_id === '') return;
    const reason = reasonById.get(draft.reason_id);
    const note = draft.note.trim();
    if (note.length > MAX_COUNT_NOTE_CHARS) {
      setSaves(current => ({ ...current, [line.id]: { state: 'error', message: `Note: zyada se zyada ${MAX_COUNT_NOTE_CHARS} huroof.` } }));
      return;
    }
    // A reason that needs a note is saved once the note is there (D-6); Post stays off until then.
    if (reason?.note_required && note === '') return;
    if (draft.reason_id === (line.reason?.id ?? '') && note === (line.reason?.note ?? '')) return;
    setSaves(current => ({ ...current, [line.id]: { state: 'saving' } }));
    queue.current = queue.current.then(async () => {
      try {
        const updated = await setCountReasons(count.id, [{ line_id: line.id, reason_id: draft.reason_id, note: note === '' ? null : note }]);
        setSaves(current => {
          const next = { ...current };
          delete next[line.id];
          return next;
        });
        onChanged(updated);
      } catch (error) {
        if (error instanceof ApiError && error.code === 'COUNT_STATUS_CONFLICT') onStale();
        setSaves(current => ({ ...current, [line.id]: { state: 'error', message: describeCountError(error) } }));
      }
    });
  }

  function chooseReason(line: StockCountLine, reasonId: string) {
    const draft = { ...draftOf(line), reason_id: reasonId };
    setDrafts(current => ({ ...current, [line.id]: draft }));
    saveReason(line, draft);
  }

  function toggle(lineId: string) {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(lineId)) next.delete(lineId);
      else next.add(lineId);
      return next;
    });
  }

  function handleFinaliseError(error: unknown) {
    if (error instanceof ApiError && (error.code === 'COUNT_STATUS_CONFLICT' || error.code === 'COUNT_CHANGED')) onStale();
    const raw = errorDetail(error, 'lines');
    const lineIds = errorDetail(error, 'line_ids');
    const rows = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
    const lines = [
      ...rows.map(entry => {
        const name = String(entry.item_name ?? nameById.get(String(entry.line_id)) ?? '');
        if (Array.isArray(entry.transfer_numbers)) return { name, detail: `raaste mein: ${(entry.transfer_numbers as string[]).join(', ')}` };
        if (typeof entry.book_now === 'string' && typeof entry.difference_quantity === 'string') {
          return { name, detail: `system ab ${formatQuantity(entry.book_now).text}, farq ${signedQuantityText(entry.difference_quantity)}` };
        }
        return { name, detail: '' };
      }),
      ...(Array.isArray(lineIds) ? (lineIds as unknown[]).map(id => ({ name: nameById.get(String(id)) ?? String(id), detail: 'wajah baqi' })) : []),
    ];
    setFailure({ message: describeCountError(error), lines });
  }

  /**
   * The Post body's reasons (contract 5.1): only lines whose reason or note on screen differs from the last saved
   * one (`line.reason`, the server's answer after each save); none when everything was saved already.
   */
  const reasonBody: CountReasonLineInput[] = withDifference.flatMap(line => {
    const draft = draftOf(line);
    const note = draft.note.trim() === '' ? null : draft.note.trim();
    if (!draft.reason_id || (draft.reason_id === line.reason?.id && note === (line.reason?.note ?? null))) return [];
    return [{ line_id: line.id, reason_id: draft.reason_id, note }];
  });

  const shown = view === 'diff' ? withDifference : count.lines;

  function reasonOptions(line: StockCountLine): CountReason[] {
    const offered = reasonsForDifference(reasons.state.status === 'live' ? reasons.state.reasons : [], differenceSign(differenceOf(line)));
    const chosen = reasonById.get(draftOf(line).reason_id);
    return chosen && !offered.includes(chosen) ? [...offered, chosen] : offered;
  }

  const cellsFor = (line: StockCountLine): Record<string, ReactNode> => {
    const difference = differenceOf(line);
    const sign = differenceSign(difference);
    const draft = draftOf(line);
    const save = saves[line.id];
    const moved = line.moved_since_count;
    return {
      item: (
        <DataCell key="item" wrap className="py-1.5">
          <span className="block font-semibold text-ink">
            {line.item_name} <span className="font-normal text-ink-muted">{unitLabel(line.base_uom)}</span>
          </span>
          <span className="flex flex-wrap items-center gap-1 text-[11.5px]">
            {moved && !isZeroQuantity(moved) ? (
              <button
                type="button"
                onClick={() => setMovementsOf(line)}
                className="rounded-control text-ink-secondary underline decoration-dotted underline-offset-4 hover:text-ink"
                aria-label={`Ginti ke baad ${line.item_name}`}
              >
                ginti ke baad {signedQuantityText(moved)}
              </button>
            ) : null}
            {line.adjusted_since_count ? <Badge tone="warning">Ginti ke baad adjustment</Badge> : null}
            {(line.incoming_transfers_pending ?? 0) > 0 && reviewing ? <Badge tone="danger">Transfer raaste mein</Badge> : null}
            {line.adjustment_blocked && reviewing ? <Badge tone="danger">Minus mein jayega</Badge> : null}
            {line.note ? (
              <span dir="auto" title={line.note} className="max-w-[200px] truncate text-ink-muted">
                “{line.note}”
              </span>
            ) : null}
          </span>
        </DataCell>
      ),
      system: (
        <DataCell key="system" numeric>
          {line.book_at_count ? formatQuantity(line.book_at_count).text : '—'}
        </DataCell>
      ),
      counted: (
        <DataCell key="counted" numeric className="font-semibold">
          {line.counted_quantity !== null ? formatQuantity(line.counted_quantity).text : '—'}
        </DataCell>
      ),
      difference: (
        <DataCell key="difference" numeric>
          {difference === null ? '—' : sign === 0 ? <span className="text-ink-secondary">0</span> : <span className={sign < 0 ? 'font-bold text-danger-700' : 'font-bold text-success-700'}>{signedQuantityText(difference)}</span>}
        </DataCell>
      ),
      value: (
        <DataCell key="value" numeric>
          <span className={rsTone(line.difference_value)}>{signedRs(line.difference_value, line.value_estimated === true) ?? '—'}</span>
        </DataCell>
      ),
      reason: (
        <DataCell key="reason" wrap className="py-1">
          {reviewing && sign !== 0 ? (
            <>
              <select
                aria-label={`Wajah ${line.item_name}`}
                value={draft.reason_id}
                onChange={event => chooseReason(line, event.target.value)}
                disabled={reasons.state.status !== 'live'}
                className={`h-9 w-full rounded-control border bg-canvas px-2 text-[13px] font-semibold text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                  draft.reason_id === '' || save?.state === 'error' ? 'border-warning-600' : 'border-line-strong'
                }`}
              >
                <option value="">— wajah chunein —</option>
                {reasonOptions(line).map(reason => (
                  <option key={reason.id} value={reason.id}>
                    {reason.name}
                    {reason.active ? '' : ' (band)'}
                  </option>
                ))}
              </select>
              {save?.state === 'saving' ? <span className="block text-[11px] text-ink-muted">Save ho raha…</span> : null}
              {save?.state === 'error' ? (
                <span role="alert" className="block text-[11px] font-medium text-danger-600">
                  {save.message}
                </span>
              ) : null}
            </>
          ) : (
            <span className={line.reason ? '' : 'text-ink-muted'}>{line.reason?.name ?? (sign === 0 ? '' : '—')}</span>
          )}
        </DataCell>
      ),
      note: (
        <DataCell key="note" wrap className="py-1">
          {reviewing && sign !== 0 ? (
            <input
              aria-label={`Note ${line.item_name}`}
              value={draft.note}
              dir="auto"
              placeholder={reasonById.get(draft.reason_id)?.note_required ? 'lazmi' : ''}
              aria-invalid={noteNeeded(line) ? true : undefined}
              onChange={event => setDrafts(current => ({ ...current, [line.id]: { ...draft, note: event.target.value } }))}
              onBlur={() => saveReason(line, draft)}
              className={`h-9 w-full rounded-control border bg-canvas px-2 text-[13px] outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${noteNeeded(line) ? 'border-warning-600' : 'border-line-strong'}`}
            />
          ) : (
            <span dir="auto" className="text-ink-secondary">
              {line.reason?.note ?? ''}
            </span>
          )}
        </DataCell>
      ),
      recount: (
        <DataCell key="recount" wrap className="py-1">
          <span className="flex flex-col items-start gap-1">
            {sign !== 0 && draft.reason_id === '' ? <Badge tone="warning">Wajah baqi</Badge> : null}
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] font-semibold text-ink">
              <input
                type="checkbox"
                aria-label={`Dobara ginein ${line.item_name}`}
                checked={selected.has(line.id)}
                onChange={() => toggle(line.id)}
                className="h-4 w-4 cursor-pointer accent-action"
              />
              Dobara ginein
            </label>
          </span>
        </DataCell>
      ),
    };
  };

  const names = (lines: StockCountLine[]) => lines.map(line => line.item_name).join(', ');
  const printTable = (
    <PrintTable<StockCountLine>
      label="Reconciliation print"
      rows={count.lines}
      columns={[
        { label: 'Item', text: line => `${line.item_name} (${unitLabel(line.base_uom)})` },
        { label: 'System', numeric: true, text: line => (line.book_at_count ? formatQuantity(line.book_at_count).text : '—') },
        { label: 'Gini', numeric: true, text: line => (line.counted_quantity !== null ? formatQuantity(line.counted_quantity).text : '—') },
        { label: 'Farq', numeric: true, text: line => (differenceOf(line) ? signedQuantityText(differenceOf(line)!) : '—') },
        ...(hasRs ? [{ label: 'Farq Rs', numeric: true, text: (line: StockCountLine) => signedRs(line.difference_value, line.value_estimated === true) ?? '—' }] : []),
        { label: 'Wajah', text: line => reasonById.get(draftOf(line).reason_id)?.name ?? line.reason?.name ?? '' },
        { label: 'Note', text: line => draftOf(line).note || line.reason?.note || '' },
      ]}
    />
  );

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title={title}
        description={
          <span className="flex flex-col gap-1.5">
            <span>
              {reviewing
                ? 'System ka stock ginti ke waqt, gini hui miqdar, farq miqdar aur Rs mein. Har farq wali line par wajah chunein, phir Post karein.'
                : 'System ka stock ginti ke waqt, gini hui miqdar, farq aur us ki wajah. Post ho chuki ginti badalti nahi.'}
            </span>
            {meta}
          </span>
        }
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => setPrinting(true)}>
              <PrinterIcon className="h-4 w-4" /> Print / PDF
            </Button>
            {reviewing ? (
              <>
                <Button variant="secondary" size="sm" onClick={() => setDialog('send-back')} disabled={selected.size === 0}>
                  Chuni lines dobara ginwayein{selected.size > 0 ? ` (${selected.size})` : ''}
                </Button>
                <Button size="sm" onClick={() => setDialog('finalise')} disabled={postBlocked} aria-describedby="post-blockers">
                  Post karein
                </Button>
              </>
            ) : null}
            {extraActions}
          </>
        }
      />
      {printing ? (
        <A4Print onDone={() => setPrinting(false)}>
          <h1 style={{ fontSize: '14px', fontWeight: 800 }}>{title}</h1>
          <p>printed {formatDateTime(new Date())}</p>
          {printTable}
        </A4Print>
      ) : null}
      <SummaryTiles ariaLabel="Reconciliation summary" tiles={tiles} columns={hasRs ? 4 : 3} />
      {failure ? (
        <div role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3.5 py-2.5 text-[13px] text-danger-700">
          <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="flex flex-col gap-1">
            <span className="font-semibold">{failure.message}</span>
            {failure.lines.length > 0 ? (
              <ul className="list-disc pl-4">
                {failure.lines.map(line => (
                  <li key={`${line.name}-${line.detail}`}>
                    {line.name}
                    {line.detail ? ` — ${line.detail}` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
      {reasons.state.status === 'error' && reviewing ? (
        <p role="alert" className="text-[13px] text-danger-700">
          Wajahein nahi milin: {reasons.state.message}{' '}
          <button type="button" className="font-semibold underline" onClick={reasons.retry}>
            Retry
          </button>
        </p>
      ) : null}
      <PressedGroup
        label="Dikhayein"
        value={view}
        options={[
          { id: 'diff', label: `Sirf farq wali lines (${withDifference.length})` },
          { id: 'all', label: `Saari lines (${count.lines.length})` },
        ]}
        onChange={setView}
      />
      <section aria-label="Farq" className="rounded-card border border-line bg-canvas shadow-card">
        {shown.length === 0 ? (
          <p className="px-4 py-8 text-center text-[13px] text-ink-muted">Kisi line mein farq nahi: post par stock nahi badlega.</p>
        ) : (
          <DataTable settings={settings} ariaLabel="Farq" maxHeight="max(360px, calc(100dvh - 460px))">
            {shown.map(line => {
              const cells = cellsFor(line);
              const blocked = reviewing && (line.adjustment_blocked || (line.incoming_transfers_pending ?? 0) > 0);
              return (
                <DataRow key={line.id} data-testid={`review-line-${line.id}`} className={blocked ? 'bg-danger-50/50' : ''}>
                  {settings.visibleColumns.map(column => cells[column.id])}
                </DataRow>
              );
            })}
          </DataTable>
        )}
        {hasRs && withDifference.length > 0 ? (
          <p className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 border-t border-line bg-canvas-sunken px-4 py-2.5 text-[13.5px] font-extrabold tabular-nums">
            <span>Kul</span>
            <span className={rsTone(paisaText(shortPaisa))}>{signedRs(paisaText(shortPaisa), estimated)}</span>
            <span className={rsTone(paisaText(overPaisa))}>{signedRs(paisaText(overPaisa), estimated)}</span>
            <span>Net {netRs(paisaText(shortPaisa + overPaisa), estimated)}</span>
          </p>
        ) : null}
      </section>

      {reviewing ? (
        <div className="grid gap-3.5 md:grid-cols-2">
          <section aria-label="Post karne par" className="flex flex-col gap-1.5 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
            <h2 className="text-[15px] font-extrabold text-ink">Post karne par</h2>
            <p className="text-[13.5px] leading-5 text-ink-secondary">
              Har farq wali line ka ek stock adjustment, {count.count_number} aur wajah ke saath. Stock minus mein nahi jayega; jo line minus karti ho woh
              rukegi aur dobara ginti mangegi.
            </p>
            {hasRs ? (
              <p className="text-[13.5px] leading-5 text-ink-secondary">
                Farq Rs = farq × average cost, post ke waqt. Baad mein nahi badalta. Average cost wahi rehti hai. Abhi ke figure andaza (≈) hain.
              </p>
            ) : null}
          </section>
          {postBlocked || waiting.length > 0 || minus.length > 0 ? (
            <section id="post-blockers" aria-label={postBlocked ? 'Abhi Post nahi ho sakta' : 'Post par rukegi'} className="flex flex-col gap-1.5 rounded-card border border-warning-50 bg-warning-50 px-4 py-3.5">
              <h2 className="text-[15px] font-extrabold text-ink">{postBlocked ? 'Abhi Post nahi ho sakta' : 'Post par rukegi'}</h2>
              {missingReason.length > 0 ? (
                <p className="text-[13.5px] leading-5 text-ink">
                  {missingReason.length} line ki wajah baqi hai: {names(missingReason)}.
                </p>
              ) : null}
              {missingNote.length > 0 ? (
                <p className="text-[13.5px] leading-5 text-ink">
                  {missingNote.length} line par note lazmi hai: {names(missingNote)}.
                </p>
              ) : null}
              {chosenForRecount.length > 0 ? (
                <p className="text-[13.5px] leading-5 text-ink">
                  {chosenForRecount.length} line dobara ginti ke liye chuni hai: {names(chosenForRecount)}. &quot;Chuni lines dobara ginwayein&quot; se ginti ginne
                  wale ke paas wapas jayegi.
                </p>
              ) : null}
              {saving ? <p className="text-[13.5px] leading-5 text-ink">Wajah save ho rahi hai…</p> : null}
              {waiting.length > 0 ? (
                <p className="text-[13.5px] leading-5 text-ink">Transfer raaste mein (pehle receive karein): {names(waiting)}.</p>
              ) : null}
              {minus.length > 0 ? <p className="text-[13.5px] leading-5 text-ink">Stock minus mein jayega (dobara ginwayein): {names(minus)}.</p> : null}
            </section>
          ) : null}
        </div>
      ) : null}

      {dialog === 'send-back' ? (
        <CountReasonDialog
          title={`${count.count_number}: lines dobara ginwayein?`}
          intro={
            <>
              Yeh lines khali ho kar dobara gini jayengi; baqi lines ki miqdar wahi rahegi: <span className="font-semibold text-ink">{names(chosenForRecount)}</span>.
            </>
          }
          hint="Ginne wala yeh wajah dekhta hai. Yahan miqdar na likhein."
          confirmLabel="Dobara ginwayein"
          onConfirm={async reason => {
            try {
              const updated = await sendBackCount(count.id, reason, [...selected]);
              setDialog(null);
              setSelected(new Set());
              onChanged(updated);
              toast.success({ title: `${updated.count_number} wapas bheji`, detail: `${selected.size} line dobara ginni hai · dafa ${updated.round}` });
            } catch (error) {
              if (error instanceof ApiError && error.code === 'COUNT_STATUS_CONFLICT') onStale();
              throw error;
            }
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'finalise' ? (
        <FinaliseDialog
          count={count}
          adjustments={withDifference.length}
          reasons={reasonBody}
          onFinalised={updated => {
            setDialog(null);
            setFailure(null);
            onChanged(updated);
            toast.success({ title: `${updated.count_number} post ho gayi`, detail: `${withDifference.length} stock adjustment likhe gaye` });
          }}
          onFailed={error => {
            setDialog(null);
            handleFinaliseError(error);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {movementsOf ? <MovementsSinceDialog count={count} line={movementsOf} onClose={() => setMovementsOf(null)} /> : null}
    </div>
  );
}

function FinaliseDialog({
  count,
  adjustments,
  reasons,
  onFinalised,
  onFailed,
  onClose,
}: {
  count: StockCount;
  adjustments: number;
  reasons: CountReasonLineInput[];
  onFinalised: (count: StockCount) => void;
  onFailed: (error: unknown) => void;
  onClose: () => void;
}) {
  const noteId = useId();
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const trimmed = note.trim();
  const tooLong = trimmed.length > MAX_COUNT_HEADER_NOTE_CHARS;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (tooLong) return;
    setSubmitting(true);
    try {
      onFinalised(await finaliseCount(count.id, count.round, trimmed || undefined, reasons));
    } catch (error) {
      setSubmitting(false);
      onFailed(error);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`${count.count_number} post karein?`}
      onClose={onClose}
      dismissible={!submitting}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Wapas
          </Button>
          <Button type="submit" form="finalise-count-form" loading={submitting}>
            Post karein
          </Button>
        </>
      )}
    >
      <form id="finalise-count-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-3">
        <p className="text-[13px] leading-5 text-ink-secondary">
          {adjustments === 0
            ? 'Kisi line mein farq nahi: stock nahi badlega, ginti sirf band hogi.'
            : `${count.location_name} par ${adjustments} stock adjustment likhe jayenge, har ek "Stock count ${count.count_number}" aur us ki wajah ke saath.`}{' '}
          Post ho chuki ginti badalti nahi; baad ki ghalti nayi ginti ya stock adjustment se theek hoti hai.
        </p>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={noteId} className="text-xs font-semibold text-ink">
            Note (marzi)
          </label>
          <textarea
            id={noteId}
            rows={2}
            value={note}
            dir="auto"
            onChange={event => setNote(event.target.value)}
            disabled={submitting}
            aria-invalid={tooLong ? true : undefined}
            className="resize-y rounded-control border border-line-strong bg-canvas px-3 py-2 text-[13px] leading-5 text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
          />
          {tooLong ? (
            <p role="alert" className="text-[11px] font-medium text-danger-600">
              Zyada se zyada {MAX_COUNT_HEADER_NOTE_CHARS} huroof.
            </p>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
