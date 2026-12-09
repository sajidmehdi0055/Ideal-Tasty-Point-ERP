import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, Checkbox, useToast } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { CircleAlertIcon, CircleCheckIcon, InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { formatQuantity, unitLabel } from '../../../lib/format';
import type { Item } from '../../items/types';
import { ItemNameCode } from '../ledger/cells';
import { ItemPicker } from '../ledger/ItemPicker';
import { parseQuantity, QUANTITY_INPUT_PATTERN, toDecimalString } from '../quantity';
import { addCountLines, saveCountEntries, submitCount } from './api';
import { describeCountError } from './messages';
import { MAX_COUNT_NOTE_CHARS, type StockCount, type StockCountLine } from './types';

export const SHEET_COLUMNS: readonly ColumnDef[] = [
  { id: 'no', label: '#', required: true, minWidth: 48, defaultWidth: 56, align: 'right', resizable: false },
  { id: 'item', label: 'Item', required: true, minWidth: 180 },
  { id: 'unit', label: 'Unit', minWidth: 64, defaultWidth: 72 },
  { id: 'counted', label: 'Counted', required: true, minWidth: 130, defaultWidth: 150, align: 'right' },
  { id: 'note', label: 'Note', minWidth: 140, defaultWidth: 220 },
  { id: 'saved', label: 'Saved', minWidth: 110, defaultWidth: 170 },
];

interface Draft {
  qty: string;
  note: string;
}
type RowState = { state: 'saving' } | { state: 'saved' } | { state: 'error'; message: string };

const fromServer = (line: StockCountLine): Draft => {
  const parsed = line.counted_quantity === null ? null : parseQuantity(line.counted_quantity);
  return { qty: parsed === null ? '' : toDecimalString(parsed), note: line.note ?? '' };
};
const sameQuantity = (text: string, server: string | null) =>
  text.trim() === '' ? server === null : server !== null && parseQuantity(text) === parseQuantity(server);

interface CountSheetProps {
  count: StockCount;
  /** COUNTING and the user holds count.enter. Otherwise read-only. */
  editable: boolean;
  onChanged: (count: StockCount) => void;
}

/**
 * Count sheet (design 4, counter view). Item, unit, counted quantity and note
 * per line; every change is saved as you go (one line per request, on leaving
 * the field). No book quantity is ever shown (blind count, OQ-6): the counter
 * view of the API does not contain one. Lines sent back for recount are
 * highlighted and empty.
 */
export function CountSheet({ count, editable, onChanged }: CountSheetProps) {
  const toast = useToast();
  const settings = useTableSettings('stock-count-sheet', SHEET_COLUMNS);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(count.lines.map(line => [line.id, fromServer(line)])));
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [picked, setPicked] = useState<Item | null>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string>();
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  // Added lines get their server value; lines being typed in keep their draft.
  useEffect(() => {
    setDrafts(current => {
      const missing = count.lines.filter(line => !(line.id in current));
      if (missing.length === 0) return current;
      return { ...current, ...Object.fromEntries(missing.map(line => [line.id, fromServer(line)])) };
    });
  }, [count.lines]);

  const linesById = useMemo(() => new Map(count.lines.map(line => [line.id, line])), [count.lines]);
  const countedCount = count.lines.filter(line => line.counted_quantity !== null).length;
  const saving = Object.values(rows).some(row => row.state === 'saving');
  const visible = onlyOpen ? count.lines.filter(line => line.counted_quantity === null) : count.lines;

  function save(lineId: string) {
    const line = linesById.get(lineId);
    const draft = drafts[lineId];
    if (!line || !draft || !editable) return;
    const text = draft.qty.trim();
    const noteText = draft.note.trim();
    const qtyChanged = !sameQuantity(text, line.counted_quantity);
    const noteChanged = noteText !== (line.note ?? '');
    if (!qtyChanged && !noteChanged) return;
    if (text !== '' && !QUANTITY_INPUT_PATTERN.test(text)) {
      setRows(current => ({ ...current, [lineId]: { state: 'error', message: 'Enter 0 or more, with at most 6 decimals.' } }));
      return;
    }
    if (noteText.length > MAX_COUNT_NOTE_CHARS) {
      setRows(current => ({ ...current, [lineId]: { state: 'error', message: `Note: at most ${MAX_COUNT_NOTE_CHARS} characters.` } }));
      return;
    }
    setRows(current => ({ ...current, [lineId]: { state: 'saving' } }));
    // One save at a time, in the order typed: the server answer is then always the latest.
    queue.current = queue.current.then(async () => {
      try {
        const updated = await saveCountEntries(count.id, [
          { line_id: lineId, counted_quantity: text === '' ? null : text, ...(noteChanged ? { note: noteText === '' ? null : noteText } : {}) },
        ]);
        const saved = updated.lines.find(entry => entry.id === lineId);
        if (saved) setDrafts(current => ({ ...current, [lineId]: fromServer(saved) }));
        setRows(current => ({ ...current, [lineId]: { state: 'saved' } }));
        onChanged(updated);
      } catch (error) {
        setRows(current => ({ ...current, [lineId]: { state: 'error', message: describeCountError(error) } }));
      }
    });
  }

  async function handleSubmit() {
    setSubmitError(undefined);
    setSubmitting(true);
    try {
      await queue.current;
      const updated = await submitCount(count.id);
      onChanged(updated);
      toast.success({ title: `${updated.count_number} submitted`, detail: 'A Manager or Owner will review the differences and finalise.' });
    } catch (error) {
      setSubmitError(describeCountError(error));
      if (error instanceof ApiError && error.code === 'COUNT_INCOMPLETE') setOnlyOpen(true);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAdd() {
    if (!picked) return;
    setAddError(undefined);
    setAdding(true);
    try {
      const updated = await addCountLines(count.id, [picked.id]);
      setPicked(null);
      onChanged(updated);
    } catch (error) {
      setAddError(describeCountError(error));
    } finally {
      setAdding(false);
    }
  }

  const progress = (
    <span className="text-[13px] text-ink-secondary">
      <span className="font-semibold text-ink tabular-nums">
        {countedCount} of {count.lines.length}
      </span>{' '}
      lines counted
    </span>
  );

  return (
    <section aria-label="Count sheet" className="rounded-card border border-line bg-canvas shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-center gap-4">
          <h3 className="text-sm font-bold text-ink">Count sheet</h3>
          {progress}
        </div>
        <Checkbox label="Only lines not counted yet" checked={onlyOpen} onChange={setOnlyOpen} />
      </div>
      {editable ? (
        <div className="flex flex-wrap items-end gap-2 border-b border-line px-4 py-3">
          <div className="w-full max-w-[360px]">
            <ItemPicker value={picked} onChange={setPicked} disabled={adding} />
          </div>
          <Button variant="secondary" onClick={() => void handleAdd()} disabled={!picked} loading={adding}>
            Add to count
          </Button>
          {addError ? (
            <p role="alert" className="w-full text-xs font-medium text-danger-600">
              {addError}
            </p>
          ) : null}
        </div>
      ) : null}
      {visible.length === 0 ? (
        <p className="px-4 py-8 text-center text-[13px] text-ink-muted">Every line has a counted quantity.</p>
      ) : (
        <DataTable settings={settings} ariaLabel="Count lines" maxHeight="max(360px, calc(100dvh - 420px))">
          {visible.map(line => {
            const draft = drafts[line.id] ?? fromServer(line);
            const row = rows[line.id];
            const cells: Record<string, ReactNode> = {
              no: (
                <DataCell key="no" numeric className="text-ink-muted">
                  {line.line_no}
                </DataCell>
              ),
              item: (
                <DataCell key="item">
                  <span className="flex items-center gap-2">
                    <ItemNameCode name={line.item_name} code={line.item_code} density={settings.density} />
                    {line.to_recount ? <Badge tone="warning">Count again</Badge> : null}
                  </span>
                </DataCell>
              ),
              unit: (
                <DataCell key="unit" className="text-ink-secondary">
                  {unitLabel(line.base_uom)}
                </DataCell>
              ),
              counted: (
                <DataCell key="counted" numeric>
                  {editable ? (
                    <input
                      aria-label={`Counted ${line.item_name}`}
                      inputMode="decimal"
                      value={draft.qty}
                      onChange={event => setDrafts(current => ({ ...current, [line.id]: { ...draft, qty: event.target.value } }))}
                      onBlur={() => save(line.id)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') save(line.id);
                      }}
                      className={`h-8 w-[110px] rounded-control border px-2 text-right text-[13px] tabular-nums outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                        row?.state === 'error' ? 'border-danger-600' : 'border-line-strong'
                      }`}
                    />
                  ) : line.counted_quantity !== null ? (
                    <span className="font-semibold">{formatQuantity(line.counted_quantity).text}</span>
                  ) : (
                    <span className="text-ink-muted">—</span>
                  )}
                </DataCell>
              ),
              note: (
                <DataCell key="note">
                  {editable ? (
                    <input
                      aria-label={`Note for ${line.item_name}`}
                      value={draft.note}
                      placeholder="Optional"
                      onChange={event => setDrafts(current => ({ ...current, [line.id]: { ...draft, note: event.target.value } }))}
                      onBlur={() => save(line.id)}
                      className="h-8 w-full rounded-control border border-line-strong px-2 text-[13px] outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
                    />
                  ) : (
                    <span className="text-ink-secondary">{line.note ?? '—'}</span>
                  )}
                </DataCell>
              ),
              saved: (
                <DataCell key="saved" wrap className="py-1 text-xs">
                  {row?.state === 'saving' ? <span className="text-ink-muted">Saving…</span> : null}
                  {row?.state === 'error' ? (
                    <span role="alert" className="flex items-start gap-1 font-medium text-danger-600">
                      <CircleAlertIcon className="mt-px h-3.5 w-3.5 shrink-0" />
                      {row.message}
                    </span>
                  ) : null}
                  {row?.state === 'saved' || (!row && line.counted_quantity !== null) ? (
                    <span className="flex items-center gap-1 text-success-700">
                      <CircleCheckIcon className="h-3.5 w-3.5" />
                      {line.counted_by_name ? `Saved · ${line.counted_by_name}` : 'Saved'}
                    </span>
                  ) : null}
                </DataCell>
              ),
            };
            return (
              <DataRow key={line.id} data-testid={`sheet-line-${line.id}`} className={line.to_recount ? 'bg-warning-50/60' : ''}>
                {settings.visibleColumns.map(column => cells[column.id])}
              </DataRow>
            );
          })}
        </DataTable>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3">
        <p className="flex gap-1.5 text-xs text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          Count what is physically there, in the item's base unit (0 is allowed). Each line is saved when you leave the field.
        </p>
        {editable ? (
          <div className="flex flex-col items-end gap-1">
            <Button onClick={() => void handleSubmit()} loading={submitting} disabled={saving || count.lines.length === 0}>
              Submit for review
            </Button>
            {submitError ? (
              <p role="alert" className="max-w-[420px] text-right text-xs font-medium text-danger-600">
                {submitError}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
