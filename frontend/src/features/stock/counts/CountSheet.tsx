import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Checkbox, getButtonClassName, useToast } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { CircleAlertIcon, CircleCheckIcon, TriangleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { formatQuantity, unitLabel } from '../../../lib/format';
import type { Item } from '../../items/types';
import { ItemNameCode } from '../ledger/cells';
import { ItemPicker } from '../ledger/ItemPicker';
import { parseQuantity, QUANTITY_INPUT_PATTERN, toDecimalString } from '../quantity';
import { addCountLines, listPendingTransfersIn, saveCountEntries, submitCount } from './api';
import { CLOSING_PATH } from './closing';
import { describeCountError } from './messages';
import { MAX_COUNT_NOTE_CHARS, type PendingTransferIn, type StockCount, type StockCountLine } from './types';

// Design New.dc.html: Item, Unit, Gini hui miqdar, Note; the save state sits under the quantity.
export const SHEET_COLUMNS: readonly ColumnDef[] = [
  { id: 'item', label: 'Item', required: true, minWidth: 180, defaultWidth: 280 },
  { id: 'unit', label: 'Unit', minWidth: 72, defaultWidth: 90 },
  { id: 'counted', label: 'Gini hui miqdar', required: true, minWidth: 160, defaultWidth: 190, align: 'right' },
  { id: 'note', label: 'Note', minWidth: 160, defaultWidth: 300 },
];

interface Draft {
  qty: string;
  note: string;
}
/** `server`: the value is fine but the server did not save it (the save can be tried again); without it the value was refused on the screen. */
type RowState = { state: 'saving' } | { state: 'saved' } | { state: 'error'; message: string; server?: true };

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
 * Count sheet (Mahir 4.7 design New.dc.html, counter view). Item, unit, counted quantity and note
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
  // The lines that were not saved, readable at once by "Jama karein" after it waited for the saves (state is one render behind).
  const unsaved = useRef(new Set<string>());
  // Of those, the lines whose save failed on the server: "Jama karein" tries them again.
  const failedOnServer = useRef(new Set<string>());
  // The unsaved lines that stopped the last "Jama karein": its text under the button shows only while one of them is still unsaved.
  const [blockedBy, setBlockedBy] = useState<readonly string[]>([]);
  function setRow(lineId: string, row: RowState | null) {
    if (row?.state === 'error') unsaved.current.add(lineId);
    else unsaved.current.delete(lineId);
    failedOnServer.current.delete(lineId);
    setRows(current => {
      if (row) return { ...current, [lineId]: row };
      return Object.fromEntries(Object.entries(current).filter(([id]) => id !== lineId));
    });
  }
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [picked, setPicked] = useState<Item | null>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string>();
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [waiting, setWaiting] = useState<PendingTransferIn[]>([]);

  // Design: stock still on the way to this location makes a difference; only a warning (Post checks it again).
  useEffect(() => {
    if (!editable) return;
    let ignore = false;
    Promise.resolve(listPendingTransfersIn(count.location_id)).then(
      transfers => {
        if (!ignore && Array.isArray(transfers)) setWaiting(transfers);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [editable, count.location_id]);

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
  // Under the button, only while a line that stopped "Jama karein" is still unsaved: it goes once the line is corrected and saved.
  const stillBlocking = blockedBy.map(id => rows[id]).filter(row => row?.state === 'error');
  const blockedText =
    stillBlocking.length === 0
      ? undefined
      : stillBlocking.every(row => row?.state === 'error' && row.server)
        ? 'Ek line save nahi ho saki: wajah line par likhi hai. Dobara "Jama karein" dabayein.'
        : 'Ek line save nahi hui: us ki ghalti line par likhi hai. Theek kar ke dobara "Jama karein" dabayein.';
  // "Sirf jo abhi nahi likhe" never hides a line that is not saved: its error is on the line, and "Jama karein" waits for it.
  const visible = onlyOpen ? count.lines.filter(line => line.counted_quantity === null || rows[line.id]?.state === 'error') : count.lines;

  function save(lineId: string) {
    const line = linesById.get(lineId);
    const draft = drafts[lineId];
    if (!line || !draft || !editable) return;
    const text = draft.qty.trim();
    const noteText = draft.note.trim();
    const qtyChanged = !sameQuantity(text, line.counted_quantity);
    const noteChanged = noteText !== (line.note ?? '');
    if (!qtyChanged && !noteChanged) {
      // Back to what is saved: an earlier refusal of this line no longer holds.
      if (unsaved.current.has(lineId)) setRow(lineId, null);
      return;
    }
    if (text !== '' && !QUANTITY_INPUT_PATTERN.test(text)) {
      setRow(lineId, { state: 'error', message: '0 ya zyada likhein, zyada se zyada 6 decimal.' });
      return;
    }
    if (noteText.length > MAX_COUNT_NOTE_CHARS) {
      setRow(lineId, { state: 'error', message: `Note: zyada se zyada ${MAX_COUNT_NOTE_CHARS} huroof.` });
      return;
    }
    setRow(lineId, { state: 'saving' });
    // One save at a time, in the order typed: the server answer is then always the latest.
    queue.current = queue.current.then(async () => {
      try {
        const updated = await saveCountEntries(count.id, [
          { line_id: lineId, counted_quantity: text === '' ? null : text, ...(noteChanged ? { note: noteText === '' ? null : noteText } : {}) },
        ]);
        const saved = updated.lines.find(entry => entry.id === lineId);
        if (saved) setDrafts(current => ({ ...current, [lineId]: fromServer(saved) }));
        setRow(lineId, { state: 'saved' });
        onChanged(updated);
      } catch (error) {
        unsaved.current.add(lineId);
        failedOnServer.current.add(lineId);
        setRows(current => ({ ...current, [lineId]: { state: 'error', message: describeCountError(error), server: true } }));
      }
    });
  }

  /** "Save karein": every line typed in but not yet saved, then one confirmation. */
  async function saveAll() {
    count.lines.forEach(line => save(line.id));
    await queue.current;
    toast.success({ title: 'Save ho gaya', detail: 'Ginti beech mein save hoti rehti hai.' });
  }

  async function handleSubmit() {
    setSubmitError(undefined);
    setBlockedBy([]);
    setSubmitting(true);
    try {
      // A line the server did not save at an earlier try is saved again now (its value is fine). A value refused on the screen is not.
      [...failedOnServer.current].forEach(save);
      // A field left by this very click is being saved too: wait for all of them. A line that is still not saved stops here, with its error on the line.
      await queue.current;
      if (unsaved.current.size > 0) {
        setBlockedBy([...unsaved.current]);
        return;
      }
      const updated = await submitCount(count.id);
      onChanged(updated);
      toast.success({ title: `${updated.count_number} jama ho gayi`, detail: 'Owner ya Manager farq dekh kar post karenge.' });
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

  return (
    <section aria-label="Count" className="flex flex-col gap-4">
      {editable && waiting.length > 0 ? (
        <div role="status" className="flex items-start gap-2 rounded-card bg-warning-50 px-3.5 py-3 text-[14px] leading-6 text-ink">
          <TriangleAlertIcon className="mt-1 h-4 w-4 shrink-0 text-warning-700" />
          <span>
            {count.location_name} ke liye {waiting.length === 1 ? '1 transfer abhi raaste mein hai' : `${waiting.length} transfers abhi raaste mein hain`} (
            {waiting.map(transfer => transfer.transfer_number).join(', ')}). Pehle receive karwa lein, warna ginti mein farq aayega.
          </span>
        </div>
      ) : null}
      <div className="rounded-card border border-line bg-canvas shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
          <span className="text-[13px] text-ink-secondary">
            <span className="font-semibold text-ink tabular-nums">
              {count.lines.length} mein se {countedCount}
            </span>{' '}
            likhe gaye
          </span>
          <Checkbox label="Sirf jo abhi nahi likhe" checked={onlyOpen} onChange={setOnlyOpen} />
        </div>
        {editable ? (
          <div className="relative z-30 flex flex-wrap items-end gap-2 border-b border-line px-4 py-3">
            <div className="w-full max-w-[360px]">
              <ItemPicker value={picked} onChange={setPicked} disabled={adding} />
            </div>
            <Button variant="secondary" onClick={() => void handleAdd()} disabled={!picked} loading={adding}>
              Item jodein
            </Button>
            {addError ? (
              <p role="alert" className="w-full text-xs font-medium text-danger-600">
                {addError}
              </p>
            ) : null}
          </div>
        ) : null}
        {visible.length === 0 ? (
          <p className="px-4 py-8 text-center text-[13px] text-ink-muted">Har line likhi ja chuki hai.</p>
        ) : (
          <DataTable settings={settings} ariaLabel="Ginti lines" maxHeight="max(360px, calc(100dvh - 420px))">
            {visible.map(line => {
              const draft = drafts[line.id] ?? fromServer(line);
              const row = rows[line.id];
              const cells: Record<string, ReactNode> = {
                item: (
                  <DataCell key="item">
                    <span className="flex items-center gap-2">
                      <ItemNameCode name={line.item_name} code={line.item_code} density={settings.density} />
                      {line.to_recount ? <Badge tone="warning">Dobara ginein</Badge> : null}
                    </span>
                  </DataCell>
                ),
                unit: (
                  <DataCell key="unit" className="text-ink-secondary">
                    {unitLabel(line.base_uom)}
                  </DataCell>
                ),
                counted: (
                  <DataCell key="counted" numeric wrap className="py-1">
                    {editable ? (
                      <span className="flex items-center justify-end gap-1.5">
                        {row?.state === 'saved' || (!row && line.counted_quantity !== null) ? (
                          <CircleCheckIcon className="h-3.5 w-3.5 shrink-0 text-success-700" aria-label={line.counted_by_name ? `Save · ${line.counted_by_name}` : 'Save'} />
                        ) : null}
                        <input
                          aria-label={`Gini hui miqdar ${line.item_name}`}
                          inputMode="decimal"
                          placeholder="likhein"
                          value={draft.qty}
                          onChange={event => setDrafts(current => ({ ...current, [line.id]: { ...draft, qty: event.target.value } }))}
                          onBlur={() => save(line.id)}
                          onKeyDown={event => {
                            if (event.key === 'Enter') save(line.id);
                          }}
                          className={`h-8 w-[110px] rounded-control border bg-canvas px-2 text-right text-[13px] tabular-nums outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                            row?.state === 'error' ? 'border-danger-600' : 'border-line-strong'
                          }`}
                        />
                      </span>
                    ) : line.counted_quantity !== null ? (
                      <span className="font-semibold">{formatQuantity(line.counted_quantity).text}</span>
                    ) : (
                      <span className="text-ink-muted">—</span>
                    )}
                    {row?.state === 'saving' ? <span className="block text-[11px] text-ink-muted">Save ho raha…</span> : null}
                    {row?.state === 'error' ? (
                      <span role="alert" className="flex items-start justify-end gap-1 text-left text-[11px] font-medium text-danger-600">
                        <CircleAlertIcon className="mt-px h-3 w-3 shrink-0" />
                        {row.message}
                      </span>
                    ) : null}
                  </DataCell>
                ),
                note: (
                  <DataCell key="note">
                    {editable ? (
                      <input
                        aria-label={`Note ${line.item_name}`}
                        value={draft.note}
                        dir="auto"
                        onChange={event => setDrafts(current => ({ ...current, [line.id]: { ...draft, note: event.target.value } }))}
                        onBlur={() => save(line.id)}
                        className="h-8 w-full rounded-control border border-line-strong bg-canvas px-2 text-[13px] outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
                      />
                    ) : (
                      <span className="text-ink-secondary">{line.note ?? ''}</span>
                    )}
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
      </div>
      <p className="text-[13.5px] leading-5 text-ink-secondary">
        {count.lines.length} mein se {countedCount} likhe gaye.{editable ? ' Beech mein save hota rehta hai; doosra phone ya computer bhi wahi ginti khol sakta hai.' : ''}
      </p>
      {editable ? (
        <div className="flex flex-col items-end gap-1">
          <div className="flex flex-wrap justify-end gap-2">
            <Link to={CLOSING_PATH} className={getButtonClassName({ variant: 'secondary' })}>
              Wapas
            </Link>
            <Button variant="secondary" onClick={() => void saveAll()} disabled={saving || submitting}>
              Save karein
            </Button>
            {/* Not disabled while a field saves: the save starts when the field is left, and disabling the button then lost the click that left it. */}
            <Button onClick={() => void handleSubmit()} loading={submitting} disabled={count.lines.length === 0}>
              Jama karein
            </Button>
          </div>
          {(submitError ?? blockedText) ? (
            <p role="alert" className="max-w-[480px] text-right text-xs font-medium text-danger-600">
              {submitError ?? blockedText}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
