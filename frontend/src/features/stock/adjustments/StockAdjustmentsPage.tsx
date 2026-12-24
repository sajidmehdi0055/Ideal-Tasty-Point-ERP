import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Button,
  EmptyState,
  ErrorState,
  getButtonClassName,
  Input,
  LoadingState,
  LoadMore,
  NoAccessState,
  PageIntro,
  Select,
  SummaryTiles,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  type SummaryTile,
} from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatDateTime, formatTime, karachiDayKey, karachiToday, plural } from '../../../lib/format';
import { LIVE_REFETCH_DEBOUNCE_MS, useLiveRows } from '../../../lib/live';
import { setNavBadge } from '../../../lib/nav-badges';
import { usePagedList, type PageResult } from '../../../lib/paging';
import type { Item } from '../../items/types';
import { useNotifications } from '../../notifications/NotificationsProvider';
import { ReasonPrompt } from '../../purchasing/purchase-orders/ReasonDialog';
import { listLocations } from '../api';
import { ItemPicker } from '../ledger/ItemPicker';
import { PrintTable, ReportActions, type PrintColumn } from '../reports/shared';
import type { StockLocation } from '../types';
import { AdjustmentDetailDialog } from './AdjustmentDetailDialog';
import { downloadAdjustmentsCsv, getAdjustmentSummary, listAdjustmentLines, listAdjustments } from './api';
import {
  ADJUSTMENT_REASONS_PATH,
  countsAtOnce,
  describeAdjustmentError,
  DIRECTION_TEXT,
  DIRECTIONS,
  NEW_ADJUSTMENT_PATH,
  OLD_ENTRY,
  placesFor,
  quantityText,
  REJECT_REASON_LIMITS,
  rsText,
  STATUS_CHIP,
  STATUSES,
} from './messages';
import { DirectionTag, PressedGroup, StatusChip, useAdjustmentDecision, useAdjustmentReasons } from './parts';
import type { AdjustmentDocument, AdjustmentFilters, AdjustmentLineRow, AdjustmentStatus, AdjustmentSummary, AdjustmentView, ReasonSummaryRow } from './types';

/**
 * Stock Adjustments `/stock/adjustments` (docs/engineering/mahir-4.6-adjustment-contract.md
 * 1.4, 5; design docs/design/mahir-4.6/Main.dc.html): three cards; the views
 * "Har adjustment" (documents), "Item ke hisab se" (lines, with the old
 * free-text entries) and "Wajah ke hisab se" (the summary per reason); filters;
 * CSV and browser print; OK karein / Radd where the server says the caller may
 * decide (`can_decide`: an Owner or Manager holding `stock.adjust`). Every quantity and Rs figure is the server's: Rs appears
 * only where it was sent (`item.cost.view`). Store Keeper and Kitchen logins
 * see what the API gives them (their own places, D-5). `?open=<id>` opens a
 * document (the notification's link, and after a save).
 */
export function StockAdjustmentsPage() {
  const can = useCan();
  if (!can('stock.adjust') && !can('stock.adjust.request')) {
    return <NoAccessState title="You don't have access to Stock Adjustments" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <AdjustmentsScreen />;
}

const VIEWS: { id: AdjustmentView; label: string }[] = [
  { id: 'documents', label: 'Har adjustment' },
  { id: 'lines', label: 'Item ke hisab se' },
  { id: 'reasons', label: 'Wajah ke hisab se' },
];

// Never narrower than a figure: a cut-off Rs would be a wrong Rs.
const RS_COLUMN: ColumnDef = { id: 'value', label: 'Rs', minWidth: 118, defaultWidth: 124, align: 'right' };
const withRs = (columns: ColumnDef[], before: string, showCost: boolean): ColumnDef[] =>
  showCost ? columns.flatMap(column => (column.id === before ? [RS_COLUMN, column] : [column])) : columns;

// Minimum widths hold the whole header word at 1024 px; long cell texts wrap instead of being cut.
const DOCUMENT_COLUMNS: ColumnDef[] = [
  { id: 'number', label: 'Number', required: true, minWidth: 120, defaultWidth: 150 },
  { id: 'location', label: 'Location', minWidth: 104, defaultWidth: 150 },
  { id: 'lines', label: 'Lines', minWidth: 68, defaultWidth: 72, align: 'right' },
  { id: 'direction', label: 'Kam / zyada', minWidth: 110, defaultWidth: 116 },
  { id: 'reason', label: 'Wajah', minWidth: 120 },
  { id: 'by', label: 'Kis ne', minWidth: 92, defaultWidth: 140 },
  { id: 'status', label: 'Halat', required: true, minWidth: 130, defaultWidth: 300 },
];
const LINE_COLUMNS: ColumnDef[] = [
  { id: 'item', label: 'Item', required: true, minWidth: 124 },
  { id: 'number', label: 'Number', minWidth: 112, defaultWidth: 150 },
  { id: 'location', label: 'Location', minWidth: 100, defaultWidth: 150 },
  { id: 'direction', label: 'Kam / zyada', minWidth: 110, defaultWidth: 116 },
  { id: 'quantity', label: 'Miqdar', minWidth: 86, defaultWidth: 120, align: 'right' },
  { id: 'reason', label: 'Wajah', minWidth: 116, defaultWidth: 220 },
  { id: 'status', label: 'Halat', required: true, minWidth: 132, defaultWidth: 140 },
];
/** Stable arrays for the table settings: with and without the Rs column. */
const COLUMN_SETS = {
  documents: { plain: DOCUMENT_COLUMNS, rs: withRs(DOCUMENT_COLUMNS, 'by', true) },
  lines: { plain: LINE_COLUMNS, rs: withRs(LINE_COLUMNS, 'status', true) },
};

const EMPTY_PAGE = { rows: [], nextCursor: null };
type SummaryLoad = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; value: AdjustmentSummary };

/** "24 Dec, 18:40"; today only the time. */
function whenText(at: string, today: string): string {
  return karachiDayKey(at) === today ? formatTime(at) : `${formatDate(at)}, ${formatTime(at)}`;
}

/** The document's Rs as sent: one total per direction it has lines of. */
function documentRs(document: AdjustmentDocument): string {
  const texts = documentRsLines(document);
  return texts.length > 0 ? texts.join(' · ') : '—';
}
function documentRsLines(document: AdjustmentDocument): string[] {
  const estimated = document.lines.some(line => line.value_estimated === true);
  const sides = DIRECTIONS.filter(direction => document.lines.some(line => line.direction === direction));
  return sides.flatMap(direction => {
    const text = rsText(direction === 'DOWN' ? document.total_down : document.total_up, estimated);
    return text === null ? [] : [sides.length > 1 ? `${direction === 'DOWN' ? '−' : '+'} ${text}` : text];
  });
}

/** The first line's reason, and how many other reasons the document has ("+1 aur"). */
function documentReason(document: AdjustmentDocument): { name: string; more: number; note: string | null } {
  const names = [...new Set(document.lines.map(line => line.reason.name))];
  return { name: names[0] ?? '—', more: Math.max(0, names.length - 1), note: document.lines.length === 1 ? (document.lines[0]?.note ?? null) : null };
}

const unitsText = (row: ReasonSummaryRow) => (row.quantity_by_unit.length > 0 ? row.quantity_by_unit.map(quantityText).join(' · ') : '—');

function AdjustmentsScreen() {
  const can = useCan();
  const user = useCurrentUser();
  const approver = countsAtOnce(user);
  const showCost = can('item.cost.view');
  const today = karachiToday();

  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const [opened, setOpened] = useState<string | null>(null);
  const [seenOpen, setSeenOpen] = useState<string | null>(null);
  if (openId && openId !== seenOpen) {
    setSeenOpen(openId);
    setOpened(openId);
  }
  const [rejecting, setRejecting] = useState<AdjustmentDocument | null>(null);

  const [view, setView] = useState<AdjustmentView>('documents');
  const [status, setStatus] = useState<AdjustmentStatus | ''>('');
  const [locationId, setLocationId] = useState('');
  const [reasonId, setReasonId] = useState('');
  const [item, setItem] = useState<Item | null>(null);
  const [fromDay, setFromDay] = useState(() => `${today.slice(0, 8)}01`);
  const [toDay, setToDay] = useState(today);
  const rangeError = fromDay && toDay && fromDay > toDay ? '"Kab se" pehle ka din ho.' : undefined;

  const filters = useMemo<AdjustmentFilters>(
    () => ({
      status: status || undefined,
      location_id: locationId || undefined,
      reason_id: reasonId || undefined,
      item_id: item?.id,
      ...(rangeError ? {} : { date_from: fromDay || undefined, date_to: toDay || undefined }),
    }),
    [status, locationId, reasonId, item, fromDay, toDay, rangeError],
  );
  const key = JSON.stringify(filters);
  // Only the view on screen asks the server.
  const loadDocuments = useCallback(
    (cursor: string | null): Promise<PageResult<AdjustmentDocument>> => (view === 'documents' ? listAdjustments(filters, { limit: 50, cursor }) : Promise.resolve(EMPTY_PAGE)),
    [view, filters],
  );
  const loadLines = useCallback(
    (cursor: string | null): Promise<PageResult<AdjustmentLineRow>> => (view === 'lines' ? listAdjustmentLines(filters, { limit: 50, cursor }) : Promise.resolve(EMPTY_PAGE)),
    [view, filters],
  );
  const documents = usePagedList<AdjustmentDocument>(view === 'documents' ? key : 'off', loadDocuments, describeAdjustmentError);
  const lines = usePagedList<AdjustmentLineRow>(view === 'lines' ? key : 'off', loadLines, describeAdjustmentError);

  const [locations, setLocations] = useState<StockLocation[]>([]);
  useEffect(() => {
    let ignore = false;
    listLocations().then(
      rows => {
        if (!ignore) setLocations(rows);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, []);
  const places = useMemo(() => placesFor(user, locations), [user, locations]);
  const reasons = useAdjustmentReasons(true);

  // One rule: the cards and "Wajah ke hisab se" follow the page's filters in every view.
  const summaryKey = key;
  const [summary, setSummary] = useState<SummaryLoad>({ status: 'loading' });
  const [refreshToken, setRefreshToken] = useState(0);
  useEffect(() => {
    let ignore = false;
    getAdjustmentSummary(JSON.parse(summaryKey) as AdjustmentFilters).then(
      value => {
        if (ignore) return;
        setSummary({ status: 'live', value });
        if (approver) setNavBadge('/stock/adjustments', value.pending_count);
      },
      (error: unknown) => {
        if (!ignore) setSummary({ status: 'error', message: describeAdjustmentError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [refreshToken, approver, summaryKey]);

  // Contract 2: no live type of its own. A stock change (STOCK_POSITION) or a new / resolved
  // approval notification re-reads the visible list and the cards, once per burst.
  const retryDocuments = documents.retry;
  const retryLines = lines.retry;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      retryDocuments();
      retryLines();
      setRefreshToken(value => value + 1);
    }, LIVE_REFETCH_DEBOUNCE_MS);
  }, [retryDocuments, retryLines]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  useLiveRows('STOCK_POSITION', { onData: refresh, onReset: refresh });
  const actionCount = useNotifications()?.actionCount;
  const seenActions = useRef(actionCount);
  useEffect(() => {
    if (seenActions.current !== actionCount) {
      seenActions.current = actionCount;
      refresh();
    }
  }, [actionCount, refresh]);

  /** A decision answered by the server updates its own row (ADR-0021 D-01.1), the lines view and the cards. */
  const patchDocuments = documents.patch;
  const applyDocument = useCallback(
    (saved: AdjustmentDocument) => {
      patchDocuments(rows => (status && saved.status !== status ? rows.filter(row => row.id !== saved.id) : rows.map(row => (row.id === saved.id ? saved : row))));
      retryLines();
      setRefreshToken(value => value + 1);
    },
    [patchDocuments, retryLines, status],
  );
  const decide = useAdjustmentDecision(applyDocument);

  function closeOpened() {
    setOpened(null);
    if (openId) {
      params.delete('open');
      setParams(params, { replace: true });
      setSeenOpen(null);
    }
  }

  const documentSettings = useTableSettings(`stock-adjustments-${showCost ? 'rs' : 'plain'}`, COLUMN_SETS.documents[showCost ? 'rs' : 'plain']);
  const lineSettings = useTableSettings(`stock-adjustment-lines-${showCost ? 'rs' : 'plain'}`, COLUMN_SETS.lines[showCost ? 'rs' : 'plain']);

  function documentCell(row: AdjustmentDocument, id: string): ReactNode {
    switch (id) {
      case 'number':
        return (
          <DataCell key={id} wrap className="py-1.5" title={formatDateTime(row.created_at)}>
            <button type="button" onClick={() => setOpened(row.id)} className="block max-w-full text-left font-bold text-ink underline-offset-2 hover:underline">
              {row.number}
            </button>
            <span className="block text-[12px] text-ink-muted">{whenText(row.created_at, today)}</span>
          </DataCell>
        );
      case 'location':
        return (
          <DataCell key={id} wrap className="py-1.5">
            {row.location.name}
          </DataCell>
        );
      case 'lines':
        return (
          <DataCell key={id} numeric>
            {row.lines.length}
          </DataCell>
        );
      case 'direction':
        return (
          <DataCell key={id}>
            <span className="flex flex-wrap gap-x-2">
              {DIRECTIONS.filter(direction => row.lines.some(line => line.direction === direction)).map(direction => (
                <DirectionTag key={direction} direction={direction} />
              ))}
            </span>
          </DataCell>
        );
      case 'reason': {
        const reason = documentReason(row);
        const second = reason.more > 0 ? `+${reason.more} aur` : reason.note;
        return (
          <DataCell key={id} wrap className="py-1.5">
            <span className="block">{reason.name}</span>
            {second ? (
              <span dir="auto" className="block break-words text-[12px] text-ink-muted">
                {second}
              </span>
            ) : null}
          </DataCell>
        );
      }
      case 'value':
        return (
          <DataCell key={id} numeric wrap className="py-1.5">
            {documentRsLines(row).length > 0
              ? documentRsLines(row).map(text => (
                  <span key={text} className="block whitespace-nowrap">
                    {text}
                  </span>
                ))
              : '—'}
          </DataCell>
        );
      case 'by':
        return (
          <DataCell key={id} wrap className="py-1.5">
            {row.created_by.name}
          </DataCell>
        );
      case 'status':
        return (
          <DataCell key={id} wrap className="py-1.5">
            <span className="flex flex-wrap items-center gap-1.5">
              <StatusChip status={row.status} />
              {row.can_decide && row.status === 'PENDING' ? (
                <>
                  <Button size="xs" onClick={() => setOpened(row.id)} aria-label={`OK karein ${row.number}`}>
                    OK karein
                  </Button>
                  <Button size="xs" variant="danger-text" onClick={() => setRejecting(row)} aria-label={`Radd ${row.number}`}>
                    Radd
                  </Button>
                </>
              ) : null}
            </span>
            {row.status === 'REJECTED' && row.decision ? (
              <span dir="auto" className="block break-words text-[12px] text-ink-muted">
                {row.decision.decided_by.name}
                {row.decision.reason ? `: ${row.decision.reason}` : ''}
              </span>
            ) : null}
          </DataCell>
        );
      default:
        return null;
    }
  }

  function lineCell(row: AdjustmentLineRow, id: string): ReactNode {
    switch (id) {
      case 'item':
        return (
          <DataCell key={id} wrap className="py-1.5">
            <span className="font-semibold">{row.item.name}</span> <span className="text-ink-muted">{row.item.code}</span>
          </DataCell>
        );
      case 'number':
        return (
          <DataCell key={id} wrap className="py-1.5" title={formatDateTime(row.at)}>
            {row.document ? (
              <button type="button" onClick={() => setOpened(row.document!.id)} className="block max-w-full text-left font-bold text-ink underline-offset-2 hover:underline">
                {row.document.number}
              </button>
            ) : (
              <span className="block text-ink-secondary">{OLD_ENTRY}</span>
            )}
            <span className="block text-[12px] text-ink-muted">{whenText(row.at, today)}</span>
          </DataCell>
        );
      case 'location':
        return (
          <DataCell key={id} wrap className="py-1.5">
            {row.location.name}
          </DataCell>
        );
      case 'direction':
        return (
          <DataCell key={id}>
            <DirectionTag direction={row.direction} />
          </DataCell>
        );
      case 'quantity':
        return (
          <DataCell key={id} numeric>
            {quantityText(row)}
          </DataCell>
        );
      case 'reason': {
        const name = row.reason?.name ?? row.reason_text ?? '—';
        return (
          <DataCell key={id} wrap className="py-1.5">
            <span className="block">{name}</span>
            {row.note ? (
              <span dir="auto" className="block break-words text-[12px] text-ink-muted">
                {row.note}
              </span>
            ) : null}
          </DataCell>
        );
      }
      case 'value':
        return (
          <DataCell key={id} numeric>
            {rsText(row.value, row.value_estimated) ?? '—'}
          </DataCell>
        );
      case 'status':
        // An old free-text entry is a ledger row, not a document: it always counted.
        return (
          <DataCell key={id}>
            <StatusChip status={row.document?.status ?? 'POSTED'} />
          </DataCell>
        );
      default:
        return null;
    }
  }

  const live = summary.status === 'live' ? summary.value : null;
  const byReason = live?.by_reason ?? [];
  const reasonRs = showCost && byReason.some(row => row.value !== undefined);
  const reasonPrevious = showCost && byReason.some(row => row.previous_month_value !== undefined);

  let body: ReactNode;
  if (view === 'reasons') {
    if (summary.status === 'loading') body = <LoadingState label="Loading the summary…" rows={4} />;
    else if (summary.status === 'error') body = <ErrorState title="Couldn't load the summary" message={summary.message} onRetry={() => setRefreshToken(value => value + 1)} />;
    else if (byReason.length === 0) body = <EmptyState title="In tareekhon mein koi laga hua adjustment nahi" message="Tareekh ya filter badlein." />;
    else
      body = (
        <Table>
          <TableHead>
            <tr>
              <TableHeaderCell>Wajah</TableHeaderCell>
              <TableHeaderCell>Taraf</TableHeaderCell>
              <TableHeaderCell className="text-right">Lines</TableHeaderCell>
              <TableHeaderCell className="text-right">Miqdar</TableHeaderCell>
              {reasonRs ? <TableHeaderCell className="text-right">Rs</TableHeaderCell> : null}
              {reasonPrevious ? <TableHeaderCell className="text-right">Pichle mahine</TableHeaderCell> : null}
            </tr>
          </TableHead>
          <TableBody>
            {byReason.map(row => (
              <TableRow key={`${row.reason_id ?? 'old'}:${row.direction}`}>
                <TableCell className="font-semibold">{row.name}</TableCell>
                <TableCell>
                  <DirectionTag direction={row.direction} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{row.lines}</TableCell>
                <TableCell className="text-right tabular-nums">{unitsText(row)}</TableCell>
                {reasonRs ? <TableCell className="text-right tabular-nums">{rsText(row.value) ?? '—'}</TableCell> : null}
                {reasonPrevious ? <TableCell className="text-right tabular-nums">{rsText(row.previous_month_value) ?? '—'}</TableCell> : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      );
  } else {
    const list = view === 'documents' ? documents : lines;
    if (list.state.status === 'loading') body = <LoadingState label="Loading adjustments…" rows={5} />;
    else if (list.state.status === 'error') body = <ErrorState title="Couldn't load adjustments" message={list.state.message} onRetry={list.retry} />;
    else if (list.state.rows.length === 0)
      body = (
        <EmptyState
          title={status === 'PENDING' ? 'Koi adjustment OK ke intezar mein nahi' : 'In filters mein koi adjustment nahi'}
          message="Tareekh ya filter badlein, ya naya adjustment likhein."
        />
      );
    else if (view === 'documents' && documents.state.status === 'live')
      body = (
        <DataTable settings={documentSettings} ariaLabel="Adjustments" maxHeight="max(360px, calc(100dvh - 430px))">
          {documents.state.rows.map(row => (
            <DataRow key={row.id} data-testid={`adjustment-row-${row.id}`}>
              {documentSettings.visibleColumns.map(column => documentCell(row, column.id))}
            </DataRow>
          ))}
        </DataTable>
      );
    else if (lines.state.status === 'live')
      body = (
        <DataTable settings={lineSettings} ariaLabel="Item ke hisab se" maxHeight="max(360px, calc(100dvh - 430px))">
          {lines.state.rows.map(row => (
            <DataRow key={row.id} data-testid={`adjustment-line-${row.id}`}>
              {lineSettings.visibleColumns.map(column => lineCell(row, column.id))}
            </DataRow>
          ))}
        </DataTable>
      );
  }

  // The design's card names fit the page's starting dates (this month); other dates drop "Is mahine".
  const thisMonth = fromDay === `${today.slice(0, 8)}01` && toDay === today;
  const tiles: SummaryTile[] | null = live
    ? [
        { id: 'pending', label: approver ? 'Aap ki OK ka intezar' : 'OK ka intezar', value: live.pending_count, note: 'stock abhi nahi badla' },
        ...DIRECTIONS.map(direction => {
          const side = direction === 'DOWN' ? live.month.down : live.month.up;
          const rs = rsText(side.value);
          return {
            id: direction,
            label: `${thisMonth ? 'Is mahine ' : ''}${direction === 'DOWN' ? 'kam' : 'zyada'} kiya`.replace(/^k|^z/, letter => letter.toUpperCase()),
            value: rs ?? side.lines,
            note: rs === null ? 'lines' : plural(side.lines, 'line', 'lines'),
          };
        }),
      ]
    : null;

  const shownDocuments = documents.state.status === 'live' ? documents.state.rows : [];
  const shownLines = lines.state.status === 'live' ? lines.state.rows : [];
  const printRows = view === 'documents' ? shownDocuments.length : view === 'lines' ? shownLines.length : byReason.length;
  const about = `${VIEWS.find(entry => entry.id === view)!.label} · ${fromDay || '…'} se ${toDay || '…'} tak${status ? ` · ${STATUS_CHIP[status].label}` : ''}`;
  const rsColumn = <Row,>(text: (row: Row) => string): PrintColumn<Row>[] => (showCost ? [{ label: 'Rs', numeric: true, text }] : []);
  const printTable =
    view === 'documents' ? (
      <PrintTable<AdjustmentDocument>
        label="Adjustments print"
        rows={shownDocuments}
        columns={[
          { label: 'Number', text: row => row.number },
          { label: 'Tareekh', text: row => formatDateTime(row.created_at) },
          { label: 'Location', text: row => row.location.name },
          { label: 'Lines', numeric: true, text: row => String(row.lines.length) },
          { label: 'Wajah', text: row => [...new Set(row.lines.map(line => line.reason.name))].join(', ') },
          ...rsColumn<AdjustmentDocument>(documentRs),
          { label: 'Kis ne', text: row => row.created_by.name },
          { label: 'Halat', text: row => STATUS_CHIP[row.status].label },
        ]}
      />
    ) : view === 'lines' ? (
      <PrintTable<AdjustmentLineRow>
        label="Item ke hisab se print"
        rows={shownLines}
        columns={[
          { label: 'Item', text: row => `${row.item.name} (${row.item.code})` },
          { label: 'Number', text: row => row.document?.number ?? OLD_ENTRY },
          { label: 'Tareekh', text: row => formatDateTime(row.at) },
          { label: 'Location', text: row => row.location.name },
          { label: 'Kam / zyada', text: row => DIRECTION_TEXT[row.direction] },
          { label: 'Miqdar', numeric: true, text: quantityText },
          { label: 'Wajah', text: row => `${row.reason?.name ?? row.reason_text ?? '—'}${row.note ? `: ${row.note}` : ''}` },
          ...rsColumn<AdjustmentLineRow>(row => rsText(row.value, row.value_estimated) ?? '—'),
          { label: 'Halat', text: row => STATUS_CHIP[row.document?.status ?? 'POSTED'].label },
        ]}
      />
    ) : (
      <PrintTable<ReasonSummaryRow>
        label="Wajah ke hisab se print"
        rows={byReason}
        columns={[
          { label: 'Wajah', text: row => row.name },
          { label: 'Taraf', text: row => DIRECTION_TEXT[row.direction] },
          { label: 'Lines', numeric: true, text: row => String(row.lines) },
          { label: 'Miqdar', numeric: true, text: unitsText },
          ...rsColumn<ReasonSummaryRow>(row => rsText(row.value) ?? '—'),
        ]}
      />
    );

  const list = view === 'documents' ? documents : view === 'lines' ? lines : null;

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Stock Adjustments"
        description="Stock ki durusti, wajah ke saath. Har line stock ledger mein jati hai. Kharab maal Wastage mein jata hai, yahan nahi."
        actions={
          <>
            <ReportActions disabled={printRows === 0 || Boolean(rangeError)} download={() => downloadAdjustmentsCsv(view, filters)} print={{ title: 'Stock Adjustments', about, table: printTable }} />
            {can('stock.adjust.reason.manage') ? (
              <Link to={ADJUSTMENT_REASONS_PATH} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
                Wajahein
              </Link>
            ) : null}
            <Link to={NEW_ADJUSTMENT_PATH} className={getButtonClassName({ size: 'sm' })}>
              Naya adjustment
            </Link>
          </>
        }
      />
      {tiles ? <SummaryTiles tiles={tiles} columns={3} ariaLabel="Adjustment summary" /> : null}
      {summary.status === 'error' && view !== 'reasons' ? (
        <p role="alert" className="text-[13px] text-danger-700">
          {summary.message}{' '}
          <button type="button" className="font-semibold underline" onClick={() => setRefreshToken(value => value + 1)}>
            Retry
          </button>
        </p>
      ) : null}
      <PressedGroup label="Dikhayein" value={view} options={VIEWS} onChange={setView} />
      {/* Above the table's sticky header (z-10 / z-20): the item suggestions open over the rows. */}
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="relative z-30 grid grid-cols-2 items-start gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Select
            label="Halat"
            value={status}
            options={[{ value: '', label: 'Sab' }, ...STATUSES.map(entry => ({ value: entry, label: STATUS_CHIP[entry].label }))]}
            onChange={event => setStatus(event.target.value as AdjustmentStatus | '')}
          />
          <Select
            label="Location"
            value={locationId}
            options={[{ value: '', label: 'Sab' }, ...places.map(location => ({ value: location.id, label: location.name }))]}
            onChange={event => setLocationId(event.target.value)}
          />
          <Select
            label="Wajah"
            value={reasonId}
            options={[{ value: '', label: 'Sab' }, ...(reasons.state.status === 'live' ? reasons.state.reasons.map(reason => ({ value: reason.id, label: reason.name })) : [])]}
            onChange={event => setReasonId(event.target.value)}
          />
          <ItemPicker value={item} onChange={setItem} placeholder="Sab (naam ya code)" />
          <Input label="Kab se" type="date" value={fromDay} onChange={event => setFromDay(event.target.value)} />
          <Input label="Kab tak" type="date" value={toDay} onChange={event => setToDay(event.target.value)} error={rangeError} />
      </form>
      <section aria-label="Adjustment list" className="rounded-card border border-line bg-canvas shadow-card">
        {body}
        {list?.state.status === 'live' && list.state.nextCursor ? (
          <div className="px-4 py-3">
            <LoadMore noun={view === 'documents' ? 'adjustments' : 'lines'} state={list.state.more} onLoadMore={list.loadMore} />
          </div>
        ) : null}
      </section>
      <p className="text-[13px] leading-5 text-ink-secondary">
        {showCost ? 'Rs sirf unhein dikhte hain jo cost dekh sakte hain; "≈" = aaj ki cost, abhi likhi nahi gayi. ' : ''}
        &quot;OK ka intezar&quot; wali line stock nahi badalti jab tak Owner ya Manager OK na kare.
      </p>
      {opened ? (
        <AdjustmentDetailDialog
          id={opened}
          version={refreshToken}
          onApprove={document => decide(document)}
          onReject={document => {
            closeOpened();
            setRejecting(document);
          }}
          onClose={closeOpened}
        />
      ) : null}
      {rejecting ? (
        <ReasonPrompt
          title={`${rejecting.number}: radd karein?`}
          explain={`${rejecting.location.name} · ${plural(rejecting.lines.length, 'line', 'lines')}. Stock nahi badlega. Wajah list mein nazar aati hai, aur yeh faisla badalta nahi.`}
          keepLabel="Wapas"
          confirmLabel="Radd karein"
          hint={`${REJECT_REASON_LIMITS.min} se ${REJECT_REASON_LIMITS.max} huroof.`}
          labels={{ reason: 'Radd ki wajah', missing: 'Radd ki wajah likhein.' }}
          limits={REJECT_REASON_LIMITS}
          describe={describeAdjustmentError}
          onSubmit={async reason => {
            await decide(rejecting, reason);
            setRejecting(null);
          }}
          onClose={() => setRejecting(null)}
        />
      ) : null}
    </div>
  );
}
