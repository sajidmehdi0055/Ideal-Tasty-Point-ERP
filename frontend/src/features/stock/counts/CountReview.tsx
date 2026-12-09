import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Badge, Button, Modal, SummaryTiles, useToast, type SummaryTile } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { CircleAlertIcon, InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { formatDateTime, formatSignedQuantity } from '../../../lib/format';
import { ItemNameCode, QuantityText, SignedQuantity } from '../ledger/cells';
import { isZeroQuantity, parseQuantity } from '../quantity';
import { finaliseCount, sendBackCount } from './api';
import { CountReasonDialog } from './CountReasonDialog';
import { describeCountError } from './messages';
import { MovementsSinceDialog } from './MovementsSinceDialog';
import { MAX_COUNT_HEADER_NOTE_CHARS, type StockCount, type StockCountLine } from './types';

export const REVIEW_COLUMNS: readonly ColumnDef[] = [
  { id: 'select', label: 'Recount', required: true, minWidth: 84, defaultWidth: 88, resizable: false },
  { id: 'item', label: 'Item', required: true, minWidth: 150 },
  { id: 'counted', label: 'Counted', required: true, minWidth: 100, defaultWidth: 120, align: 'right' },
  { id: 'book_at_count', label: 'Book at count', required: true, minWidth: 104, defaultWidth: 128, align: 'right' },
  { id: 'moved', label: 'Moved since', minWidth: 96, defaultWidth: 130, align: 'right' },
  { id: 'book_now', label: 'Book now', minWidth: 96, defaultWidth: 112, align: 'right' },
  { id: 'difference', label: 'Difference', required: true, minWidth: 100, defaultWidth: 112, align: 'right' },
  { id: 'after', label: 'Balance after', minWidth: 104, defaultWidth: 124, align: 'right' },
  { id: 'flags', label: 'Check', minWidth: 96, defaultWidth: 170 },
];
const FINAL_COLUMNS: readonly ColumnDef[] = REVIEW_COLUMNS.filter(column => column.id !== 'select').map(column =>
  column.id === 'book_now' ? { ...column, label: 'At finalise', minWidth: 104 } : column,
);

const sign = (value: string | null | undefined) => {
  const parsed = value ? parseQuantity(value) : null;
  return parsed === null ? 0 : parsed > 0n ? 1 : parsed < 0n ? -1 : 0;
};

/** Difference = counted − book at count time; red when less was found, green when more (design 4). */
function Difference({ value, unit }: { value: string | null | undefined; unit: string }) {
  if (!value) return <span className="text-ink-muted">—</span>;
  if (isZeroQuantity(value)) return <span className="font-semibold text-ink-secondary">0</span>;
  return <SignedQuantity value={value} unit={unit} />;
}

interface FinaliseFailure {
  message: string;
  lines: { name: string; detail: string }[];
}

interface CountReviewProps {
  count: StockCount;
  onChanged: (count: StockCount) => void;
  /** 409 COUNT_STATUS_CONFLICT / COUNT_CHANGED: someone else changed the count. */
  onStale: () => void;
  /** Live data: true while a Send back / Finalise dialog is open (the page then shows a bar instead of reloading). */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * Count review (design 4 / 5.3, finaliser view, `count.finalise`): per line the
 * counted quantity, the book balance when it was counted, what moved since,
 * book now, the difference (counted − book at count) and the balance after
 * finalising (book now + difference). The finaliser ticks the lines to count
 * again — none are pre-selected (Master decision 2) — or finalises, which
 * writes one adjustment "Stock count CNT-…" per line with a difference.
 */
export function CountReview({ count, onChanged, onStale, onBusyChange }: CountReviewProps) {
  const toast = useToast();
  const reviewing = count.status === 'SUBMITTED';
  const settings = useTableSettings(reviewing ? 'stock-count-review' : 'stock-count-result', reviewing ? REVIEW_COLUMNS : FINAL_COLUMNS);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dialog, setDialog] = useState<'send-back' | 'finalise' | null>(null);
  const [movementsOf, setMovementsOf] = useState<StockCountLine | null>(null);
  const [failure, setFailure] = useState<FinaliseFailure | null>(null);
  useEffect(() => {
    onBusyChange?.(dialog !== null);
  }, [dialog, onBusyChange]);

  const withDifference = count.lines.filter(line => sign(line.result?.difference_quantity ?? line.difference_quantity) !== 0);
  const waiting = count.lines.filter(line => (line.incoming_transfers_pending ?? 0) > 0);
  const minus = count.lines.filter(line => line.adjustment_blocked);
  const nameById = useMemo(() => new Map(count.lines.map(line => [line.id, line.item_name])), [count.lines]);

  const tiles: SummaryTile[] = [
    { id: 'lines', label: 'Lines', value: count.lines.length, note: `round ${count.round}` },
    {
      id: 'difference',
      label: 'Lines with a difference',
      value: withDifference.length,
      tone: withDifference.length > 0 ? 'info' : 'neutral',
      note: reviewing ? 'one adjustment each on finalise' : 'adjusted',
    },
    ...(reviewing
      ? [
          { id: 'waiting', label: 'Blocked: transfer waiting', value: waiting.length, tone: waiting.length > 0 ? 'info' : 'neutral', note: 'receive it first' } as SummaryTile,
          { id: 'minus', label: 'Blocked: would go minus', value: minus.length, tone: minus.length > 0 ? 'info' : 'neutral', note: 'send back for recount' } as SummaryTile,
        ]
      : []),
  ];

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
    const details = error instanceof ApiError ? error.details : undefined;
    const raw = Array.isArray(details?.lines) ? (details.lines as Record<string, unknown>[]) : [];
    const lines = raw.map(entry => {
      const name = String(entry.item_name ?? nameById.get(String(entry.line_id)) ?? '');
      if (Array.isArray(entry.transfer_numbers)) return { name, detail: `waiting: ${(entry.transfer_numbers as string[]).join(', ')}` };
      if (typeof entry.book_now === 'string' && typeof entry.difference_quantity === 'string') {
        return { name, detail: `book now ${formatSignedQuantity(entry.book_now).text.replace(/^\+/, '')}, difference ${formatSignedQuantity(entry.difference_quantity).text}` };
      }
      return { name, detail: '' };
    });
    setFailure({ message: describeCountError(error), lines });
  }

  const columnsFor = (line: StockCountLine): Record<string, ReactNode> => {
    const unit = line.base_uom;
    const final = line.result ?? null;
    const moved = line.moved_since_count;
    const movedCount = line.movements_since_count ?? 0;
    return {
      select: (
        <DataCell key="select">
          <input
            type="checkbox"
            aria-label={`Count ${line.item_name} again`}
            checked={selected.has(line.id)}
            onChange={() => toggle(line.id)}
            className="h-4 w-4 cursor-pointer accent-action"
          />
        </DataCell>
      ),
      item: (
        <DataCell key="item">
          <ItemNameCode name={line.item_name} code={line.item_code} density={settings.density} />
        </DataCell>
      ),
      counted: (
        <DataCell key="counted" numeric className="py-1 leading-tight">
          {line.counted_quantity !== null ? <QuantityText value={line.counted_quantity} unit={unit} /> : <span className="text-ink-muted">—</span>}
          {line.counted_at ? (
            <span className="block truncate text-[11px] font-normal text-ink-muted" title={`Counted ${formatDateTime(line.counted_at)}`}>
              {line.counted_by_name ? `by ${line.counted_by_name}` : formatDateTime(line.counted_at)}
            </span>
          ) : null}
        </DataCell>
      ),
      book_at_count: (
        <DataCell key="book_at_count" numeric>
          {line.book_at_count ? <QuantityText value={line.book_at_count} unit={unit} /> : <span className="text-ink-muted">—</span>}
        </DataCell>
      ),
      moved: (
        <DataCell key="moved" numeric>
          {moved && !isZeroQuantity(moved) ? (
            <button
              type="button"
              onClick={() => setMovementsOf(line)}
              className="rounded-control underline decoration-dotted underline-offset-4 hover:bg-canvas-hover"
              aria-label={`Movements of ${line.item_name} since count`}
            >
              <SignedQuantity value={moved} unit={unit} />
              {final ? null : <span className="ml-1 text-[11px] text-ink-muted">({movedCount})</span>}
            </button>
          ) : (
            <span className="text-ink-muted">0</span>
          )}
        </DataCell>
      ),
      book_now: (
        <DataCell key="book_now" numeric>
          {line.book_now ? <QuantityText value={final ? final.book_at_finalise : line.book_now} unit={unit} /> : '—'}
        </DataCell>
      ),
      difference: (
        <DataCell key="difference" numeric>
          <Difference value={final ? final.difference_quantity : line.difference_quantity} unit={unit} />
        </DataCell>
      ),
      after: (
        <DataCell key="after" numeric>
          {line.balance_after_finalise ? <QuantityText value={line.balance_after_finalise} unit={unit} /> : '—'}
        </DataCell>
      ),
      flags: (
        <DataCell key="flags" wrap className="py-1">
          <span className="flex flex-wrap gap-1">
            {reviewing && (line.incoming_transfers_pending ?? 0) > 0 ? <Badge tone="danger">Transfer waiting</Badge> : null}
            {reviewing && line.adjustment_blocked ? <Badge tone="danger">Would go below zero</Badge> : null}
            {final?.adjustment_movement_id ? <Badge tone="warning">Adjusted</Badge> : null}
            {final && !final.adjustment_movement_id ? <Badge tone="success">No difference</Badge> : null}
            {line.note ? <span title={line.note} className="max-w-[160px] truncate text-xs text-ink-muted">“{line.note}”</span> : null}
          </span>
        </DataCell>
      ),
    };
  };

  return (
    <div className="flex flex-col gap-5">
      <SummaryTiles ariaLabel="Count review summary" tiles={tiles} />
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
      <section aria-label="Count review" className="rounded-card border border-line bg-canvas shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h3 className="text-sm font-bold text-ink">{reviewing ? 'Review differences' : 'Result'}</h3>
          {reviewing ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" onClick={() => setDialog('send-back')} disabled={selected.size === 0}>
                Send back for recount{selected.size > 0 ? ` (${selected.size})` : ''}
              </Button>
              <Button onClick={() => setDialog('finalise')} className="font-semibold">
                Finalise
              </Button>
            </div>
          ) : null}
        </div>
        <DataTable settings={settings} ariaLabel="Count review lines" maxHeight="max(360px, calc(100dvh - 460px))">
          {count.lines.map(line => {
            const cells = columnsFor(line);
            const blocked = reviewing && (line.adjustment_blocked || (line.incoming_transfers_pending ?? 0) > 0);
            return (
              <DataRow key={line.id} data-testid={`review-line-${line.id}`} className={blocked ? 'bg-danger-50/50' : ''}>
                {settings.visibleColumns.map(column => cells[column.id])}
              </DataRow>
            );
          })}
        </DataTable>
        <p className="flex gap-1.5 border-t border-line px-4 py-3 text-xs text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            Difference = counted − book at the moment the line was counted. Anything entered after that (moved since count) is already in book now,
            so balance after finalising = book now + difference. {reviewing ? 'Tick lines to have them counted again; nothing is ticked for you.' : ''}
          </span>
        </p>
      </section>

      {dialog === 'send-back' ? (
        <CountReasonDialog
          title={`Send ${count.count_number} back for recount?`}
          intro={
            <>
              These lines are emptied and counted again; the other lines keep their quantities:{' '}
              <span className="font-semibold text-ink">{[...selected].map(id => nameById.get(id)).join(', ')}</span>.
            </>
          }
          hint="The counter sees this reason. Do not write quantities here."
          confirmLabel="Send back"
          onConfirm={async reason => {
            try {
              const updated = await sendBackCount(count.id, reason, [...selected]);
              setDialog(null);
              setSelected(new Set());
              onChanged(updated);
              toast.success({ title: `${updated.count_number} sent back`, detail: `${selected.size} line(s) to count again · round ${updated.round}` });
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
          onFinalised={updated => {
            setDialog(null);
            setFailure(null);
            onChanged(updated);
            toast.success({ title: `${updated.count_number} finalised`, detail: `${withDifference.length} adjustment(s) written` });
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
  onFinalised,
  onFailed,
  onClose,
}: {
  count: StockCount;
  adjustments: number;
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
      onFinalised(await finaliseCount(count.id, count.round, trimmed || undefined));
    } catch (error) {
      setSubmitting(false);
      onFailed(error);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Finalise ${count.count_number}?`}
      onClose={onClose}
      dismissible={!submitting}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Back
          </Button>
          <Button type="submit" form="finalise-count-form" loading={submitting}>
            Finalise
          </Button>
        </>
      )}
    >
      <form id="finalise-count-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-3">
        <p className="text-[13px] leading-5 text-ink-secondary">
          {adjustments === 0
            ? 'No line has a difference: nothing in stock changes, the count is only closed.'
            : `${adjustments} adjustment${adjustments === 1 ? '' : 's'} will be written at ${count.location_name}, each with the reason “Stock count ${count.count_number}”.`}{' '}
          A finalised count cannot be changed; a later mistake is corrected with a new count or a manual adjustment.
        </p>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={noteId} className="text-xs font-semibold text-ink">
            Note (optional)
          </label>
          <textarea
            id={noteId}
            rows={2}
            value={note}
            onChange={event => setNote(event.target.value)}
            disabled={submitting}
            aria-invalid={tooLong ? true : undefined}
            className="resize-y rounded-control border border-line-strong px-3 py-2 text-[13px] leading-5 text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
          />
          {tooLong ? <p role="alert" className="text-[11px] font-medium text-danger-600">Use at most {MAX_COUNT_HEADER_NOTE_CHARS} characters.</p> : null}
        </div>
      </form>
    </Modal>
  );
}
