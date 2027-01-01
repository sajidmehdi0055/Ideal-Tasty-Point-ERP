import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  LoadMore,
  NoAccessState,
  PageIntro,
  SummaryTiles,
  useToast,
  type SummaryTile,
} from '../../../design-system/components';
import { DataCell, DataRow, DataTable, DataTableToolbar, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { DownloadIcon } from '../../../design-system/icons';
import { saveDownload } from '../../../lib/api-client';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatDateTime, formatQuantity, formatTime, karachiToday, unitLabel } from '../../../lib/format';
import { LIVE_REFETCH_DEBOUNCE_MS, useLiveRows } from '../../../lib/live';
import { setNavBadge } from '../../../lib/nav-badges';
import { usePagedList } from '../../../lib/paging';
import { useExtraLiveTopics } from '../../notifications/NotificationsProvider';
import { formatRs } from '../../pos/money';
import { ORDER_TYPE_LABELS } from '../../pos/order-types';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { presetRange, RangePicker, type RangeChoice } from '../sales-usage/range';
import type { StockLocation } from '../types';
import { downloadWastageCsv, getWastageSummary, listWastage } from './api';
import { useWastageDecision } from './decision';
import { describeWastageError, KIND_SHORT, KINDS, REASON_LABELS, REASON_SHORT, REASONS, STATUS_CHIP, thingName } from './messages';
import { RejectWastageDialog } from './RejectWastageDialog';
import type { Reason, WastageFilters, WastageKind, WastageRow, WastageStatus, WastageSummary } from './types';
import { WastageDetailDialog } from './WastageDetailDialog';
import { WastageForm } from './WastageForm';

export const WASTAGE_PATH = '/stock/wastage';

/**
 * Wastage `/stock/wastage` (docs/engineering/mahir-5.5-wastage-contract.md 5;
 * design docs/design/mahir-5/Wastage.dc.html; owner PKQ-111): the entry form
 * (`wastage.record`) beside the list (`wastage.view`). Three cards; tabs Sab /
 * Manzoori baqi / Manzoor / Rad; date range, location, kind and reason
 * filters; Rs only with `purchase.view`; Manzoor / Rad on rows the caller may
 * decide; old POS-5 spares read-only in "Sab"; Export Excel (CSV). Live: the
 * page asks for the `WASTAGE` topic while open and re-reads the page and the
 * cards (debounced) on a change; the sidebar badge shows the waiting entries
 * to an approver. `?open=<id>` (the notification's link) opens the entry.
 */
export function WastagePage() {
  const can = useCan();
  if (!can('wastage.view')) {
    return <NoAccessState title="You don't have access to Wastage" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <WastageScreen />;
}

type Tab = 'ALL' | WastageStatus;
const TABS: { id: Tab; label: string }[] = [
  { id: 'ALL', label: 'Sab' },
  { id: 'PENDING', label: 'Manzoori baqi' },
  { id: 'APPROVED', label: 'Manzoor' },
  { id: 'REJECTED', label: 'Rad' },
];

const BASE_COLUMNS: ColumnDef[] = [
  { id: 'time', label: 'Waqt', minWidth: 72, defaultWidth: 90 },
  { id: 'kind', label: 'Qism', minWidth: 80, defaultWidth: 110 },
  { id: 'thing', label: 'Cheez', required: true, minWidth: 140 },
  { id: 'quantity', label: 'Miqdar', minWidth: 80, defaultWidth: 110, align: 'right' },
  { id: 'location', label: 'Jagah', minWidth: 90, defaultWidth: 130 },
  { id: 'reason', label: 'Wajah', minWidth: 90, defaultWidth: 120 },
];
// Wide enough for an estimate in lakhs with paisa ("≈ Rs 363,435.28").
const COST_COLUMN: ColumnDef = { id: 'value', label: 'Rs*', minWidth: 152, defaultWidth: 152, align: 'right' };
const STATUS_COLUMN: ColumnDef = { id: 'status', label: 'Status', required: true, minWidth: 96, defaultWidth: 96 };
// Pinned to the right edge (as Item Master's Actions): Manzoor / Rad stay in view, whole, while the other columns scroll under them.
const ACTIONS_COLUMN: ColumnDef = { id: 'actions', label: 'Actions', required: true, hideLabel: true, minWidth: 172, defaultWidth: 172, resizable: false, pin: 'right' };

/** Rs stands right after the quantity, so whole amounts are in view at 1280 px with the side menu open. */
const COST_COLUMNS = BASE_COLUMNS.flatMap(column => (column.id === 'quantity' ? [column, COST_COLUMN] : [column]));
/** The four column sets (with / without Rs and decide buttons): stable arrays for the table settings. */
const COLUMN_SETS: Record<string, ColumnDef[]> = {
  '00': [...BASE_COLUMNS, STATUS_COLUMN],
  '10': [...COST_COLUMNS, STATUS_COLUMN],
  '01': [...BASE_COLUMNS, STATUS_COLUMN, ACTIONS_COLUMN],
  '11': [...COST_COLUMNS, STATUS_COLUMN, ACTIONS_COLUMN],
};

const KIND_OPTIONS: { value: WastageKind | ''; label: string }[] = [{ value: '', label: 'All kinds' }, ...KINDS.map(kind => ({ value: kind, label: KIND_SHORT[kind] }))];
const REASON_OPTIONS: { value: Reason | ''; label: string }[] = [{ value: '', label: 'All reasons' }, ...REASONS.map(reason => ({ value: reason, label: REASON_LABELS[reason] }))];

type SummaryLoad = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; value: WastageSummary };

function WastageScreen() {
  const can = useCan();
  const user = useCurrentUser();
  const toast = useToast();
  const isKitchen = user.role === 'KITCHEN';
  const mayRecord = can('wastage.record');
  // PKQ-111: only an Owner or Manager decides, even if the code is given to another role.
  const approver = can('wastage.approve') && (user.role === 'OWNER' || user.role === 'MANAGER');
  const showCost = can('purchase.view');
  const showStock = can('stock.view');

  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const [opened, setOpened] = useState<{ id: string; version?: string | undefined } | null>(null);
  const [seenOpen, setSeenOpen] = useState<string | null>(null);
  if (openId && openId !== seenOpen) {
    setSeenOpen(openId);
    setOpened({ id: openId });
  }
  const [rejecting, setRejecting] = useState<WastageRow | null>(null);

  const [tab, setTab] = useState<Tab>('ALL');
  const [range, setRange] = useState<RangeChoice>(() => presetRange('TODAY'));
  const [locationId, setLocationId] = useState('');
  const [kind, setKind] = useState<WastageKind | ''>('');
  const [reason, setReason] = useState<Reason | ''>('');
  const [downloading, setDownloading] = useState(false);
  const rangeError = range.fromDay && range.toDay && range.fromDay > range.toDay ? 'The first day must be on or before the last day.' : undefined;

  const filters = useMemo<WastageFilters>(
    () => ({
      status: tab === 'ALL' ? undefined : tab,
      kind: kind || undefined,
      location_id: locationId || undefined,
      reason: reason || undefined,
      // Waiting entries are shown whatever their day (the server ignores dates for PENDING).
      ...(tab === 'PENDING' || rangeError ? {} : { date_from: range.fromDay, date_to: range.toDay }),
    }),
    [tab, kind, locationId, reason, range, rangeError],
  );
  const key = JSON.stringify(filters);
  const load = useCallback((cursor: string | null) => listWastage(filters, { limit: 50, cursor }), [filters]);
  const { state, loadMore, retry, patch } = usePagedList<WastageRow>(key, load, describeWastageError);

  const [locations, setLocations] = useState<StockLocation[] | null>(null);
  useEffect(() => {
    let ignore = false;
    listLocations().then(
      rows => {
        if (!ignore) setLocations(rows);
      },
      () => {
        if (!ignore) setLocations([]);
      },
    );
    return () => {
      ignore = true;
    };
  }, []);
  // Contract 2: a Kitchen login writes at its kitchen and that kitchen's freezers; others at any active store, kitchen or freezer.
  const kitchenId = isKitchen ? (user.kitchen_location?.id ?? null) : null;
  const writable = useMemo(
    () =>
      (locations ?? []).filter(
        location => location.active && (!isKitchen || location.id === kitchenId || (location.location_type === 'FREEZER' && location.parent_id === kitchenId && kitchenId !== null)),
      ),
    [locations, isKitchen, kitchenId],
  );
  const filterLocations = useMemo(
    () => (isKitchen ? writable : (locations ?? [])),
    [isKitchen, writable, locations],
  );

  const [summary, setSummary] = useState<SummaryLoad>({ status: 'loading' });
  const [summaryToken, setSummaryToken] = useState(0);
  useEffect(() => {
    let ignore = false;
    getWastageSummary().then(
      value => {
        if (ignore) return;
        setSummary({ status: 'live', value });
        if (approver) setNavBadge(WASTAGE_PATH, value.pending_count);
      },
      (error: unknown) => {
        if (!ignore) setSummary({ status: 'error', message: describeWastageError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [summaryToken, approver]);

  // Live (contract 4 "Live"): a change re-reads the visible page and the cards, once per burst.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      retry();
      setSummaryToken(value => value + 1);
    }, LIVE_REFETCH_DEBOUNCE_MS);
  }, [retry]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  useExtraLiveTopics(['WASTAGE'], hello => {
    if (hello.fresh) refresh();
  });
  useLiveRows('WASTAGE', {
    onData: event => {
      refresh();
      const version = event.version;
      setOpened(current => (current && current.id === event.id ? { ...current, version } : current));
    },
    onReset: refresh,
  });

  const fits = useCallback(
    (row: WastageRow) =>
      (tab === 'ALL' || row.status === tab) &&
      (!kind || row.kind === kind) &&
      (!locationId || row.location?.id === locationId) &&
      (!reason || row.reason === reason) &&
      (tab === 'PENDING' || !filters.date_from || (row.business_date >= filters.date_from && row.business_date <= (filters.date_to ?? row.business_date))),
    [tab, kind, locationId, reason, filters],
  );

  /** A save or decision answered by the server updates its own row (ADR-0021 D-01.1) and the cards. */
  const applyRow = useCallback(
    (row: WastageRow, insert: boolean) => {
      patch(rows => {
        const at = rows.findIndex(entry => entry.source === 'ENTRY' && entry.id === row.id);
        if (at === -1) return insert && fits(row) ? [row, ...rows] : rows;
        if (!fits(row)) return rows.filter((_, index) => index !== at);
        const next = rows.slice();
        next[at] = row;
        return next;
      });
      setSummaryToken(value => value + 1);
    },
    [patch, fits],
  );
  const decide = useWastageDecision(row => applyRow(row, false));

  async function approveRow(row: WastageRow) {
    try {
      await decide(row, { decision: 'APPROVE' });
    } catch (error) {
      toast.error({ title: `Couldn't approve ${row.wastage_number ?? 'the entry'}`, detail: describeWastageError(error) });
    }
  }

  async function exportCsv() {
    setDownloading(true);
    try {
      saveDownload(await downloadWastageCsv(filters));
    } catch (error) {
      toast.error({ title: "Couldn't download the file", detail: describeWastageError(error) });
    } finally {
      setDownloading(false);
    }
  }

  function closeOpened() {
    setOpened(null);
    if (openId) {
      params.delete('open');
      setParams(params, { replace: true });
      setSeenOpen(null);
    }
  }

  const columns = COLUMN_SETS[`${showCost ? 1 : 0}${approver ? 1 : 0}`]!;
  const settings = useTableSettings(`stock-wastage-${showCost ? 'rs' : 'plain'}-${approver ? 'decide' : 'view'}`, columns);
  const today = karachiToday();

  function cell(row: WastageRow, id: string): ReactNode {
    const spare = row.source === 'SPARE';
    switch (id) {
      case 'time':
        return (
          <DataCell key={id} className="tabular-nums text-ink-secondary" title={formatDateTime(row.at)}>
            {row.business_date === today ? formatTime(row.at) : formatDate(row.at)}
          </DataCell>
        );
      case 'kind':
        return <DataCell key={id}>{spare ? 'Spare (cancel)' : row.kind ? KIND_SHORT[row.kind] : '—'}</DataCell>;
      case 'thing':
        return (
          <DataCell key={id} className="font-semibold" title={thingName(row)}>
            {spare ? (
              thingName(row)
            ) : (
              <button type="button" onClick={() => setOpened({ id: row.id, version: row.live_version })} className="max-w-full truncate text-left font-semibold text-ink underline-offset-2 hover:underline">
                {thingName(row)}
              </button>
            )}
          </DataCell>
        );
      case 'quantity':
        return (
          <DataCell key={id} numeric>
            {quantityText(row)}
          </DataCell>
        );
      case 'location':
        return <DataCell key={id}>{row.location?.name ?? row.department_name ?? '—'}</DataCell>;
      case 'reason':
        return (
          <DataCell key={id} title={row.note ?? undefined}>
            {spare ? (row.order_number !== null ? `Cancel #${row.order_number}` : (row.spare_reason ?? '—')) : row.reason ? REASON_SHORT[row.reason] : '—'}
          </DataCell>
        );
      case 'value':
        return (
          <DataCell key={id} numeric title={row.value_is_estimate ? "At today's rates (not stored until approved)" : undefined}>
            {spare || row.value === undefined || row.value === null ? '—' : `${row.value_is_estimate ? '≈ ' : ''}${formatRs(row.value)}`}
          </DataCell>
        );
      case 'status': {
        const chip = STATUS_CHIP[row.status];
        return (
          <DataCell key={id}>
            <Badge tone={chip.tone}>{chip.label}</Badge>
          </DataCell>
        );
      }
      case 'actions':
        return (
          <DataCell key={id} className="text-right" pin="right">
            {!spare && row.status === 'PENDING' && row.can_decide ? (
              <span className="inline-flex gap-1.5">
                <Button size="xs" onClick={() => void approveRow(row)} aria-label={`Approve ${row.wastage_number ?? thingName(row)}`}>
                  Manzoor
                </Button>
                <Button size="xs" variant="danger-text" onClick={() => setRejecting(row)} aria-label={`Reject ${row.wastage_number ?? thingName(row)}`}>
                  Rad
                </Button>
              </span>
            ) : null}
          </DataCell>
        );
      default:
        return null;
    }
  }

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Loading wastage…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load wastage" message={state.message} onRetry={retry} />;
  else if (state.rows.length === 0)
    body = (
      <EmptyState
        title={tab === 'PENDING' ? 'Nothing is waiting for approval' : 'No wastage in this range'}
        message={tab === 'PENDING' ? 'Entries written by the kitchen or store wait here until an Owner or Manager decides.' : 'Change the dates or filters, or write a new entry.'}
      />
    );
  else
    body = (
      <DataTable settings={settings} ariaLabel="Wastage" maxHeight="max(320px, calc(100dvh - 420px))">
        {state.rows.map(row => (
          <DataRow key={`${row.source}:${row.id}`} data-testid={`wastage-row-${row.id}`}>
            {settings.visibleColumns.map(column => cell(row, column.id))}
          </DataRow>
        ))}
      </DataTable>
    );

  const tiles: SummaryTile[] | null =
    summary.status === 'live'
      ? [
          {
            id: 'today',
            label: 'Aaj ki wastage',
            value: showCost && summary.value.value_today !== undefined ? formatRs(summary.value.value_today) : summary.value.entries_today,
            note: showCost && summary.value.value_today !== undefined ? `${summary.value.entries_today} entries` : 'entries today',
          },
          { id: 'pending', label: 'Manzoori baqi', value: summary.value.pending_count, note: 'stock abhi kam nahi hua' },
          { id: 'reason', label: 'Sab se zyada wajah', value: summary.value.top_reason_week ? REASON_SHORT[summary.value.top_reason_week] : '—', note: 'is hafte' },
        ]
      : null;

  const noKitchen = isKitchen && !user.kitchen_location;

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Wastage"
        description="Kacha maal, tayyar cheez ya bana khana jo zaya hua. Kitchen ya Store likhe; Manager ya Owner manzoor kare tab stock kam hota hai."
      />
      <div className={`grid items-start gap-4 ${mayRecord ? 'xl:grid-cols-[400px_minmax(0,1fr)]' : ''}`}>
        {mayRecord ? (
          noKitchen ? (
            <EmptyState title="No kitchen is set for your login" message="Ask the Owner to set your main kitchen on Users." />
          ) : locations === null ? (
            <LoadingState label="Loading locations…" rows={3} />
          ) : (
            <WastageForm
              locations={writable}
              defaultLocationId={kitchenId}
              selfApprove={approver}
              showCost={showCost}
              showStock={showStock}
              showPacks={can('pack_variant.view')}
              onSaved={saved => applyRow(saved, true)}
            />
          )
        ) : null}
        <div className="flex min-w-0 flex-col gap-3">
          {tiles ? <SummaryTiles tiles={tiles} columns={3} ariaLabel="Wastage summary" /> : null}
          {summary.status === 'error' ? (
            <p role="alert" className="text-[13px] text-danger-700">
              {summary.message}{' '}
              <button type="button" className="font-semibold underline" onClick={() => setSummaryToken(value => value + 1)}>
                Retry
              </button>
            </p>
          ) : null}
          <section aria-label="Wastage list" className="rounded-card border border-line bg-canvas shadow-card">
            <div className="flex flex-col gap-3 border-b border-line px-4 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <div role="tablist" aria-label="Status" className="flex flex-wrap gap-1.5">
                  {TABS.map(option => (
                    <button
                      key={option.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === option.id}
                      onClick={() => setTab(option.id)}
                      className={`min-h-8 rounded-full border px-3 text-[12.5px] font-bold ${
                        tab === option.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <Button variant="secondary" size="sm" className="ml-auto" onClick={() => void exportCsv()} loading={downloading} disabled={Boolean(rangeError)}>
                  <DownloadIcon className="h-4 w-4" />
                  Export Excel
                </Button>
              </div>
              {tab === 'PENDING' ? null : <RangePicker value={range} onChange={setRange} error={rangeError} />}
            </div>
            <DataTableToolbar
              start={
                <>
                  <ToolbarSelect
                    label="Location"
                    value={locationId}
                    options={[{ value: '', label: 'All locations' }, ...filterLocations.map(location => ({ value: location.id, label: location.name }))]}
                    onChange={setLocationId}
                    className="w-[180px]"
                  />
                  <ToolbarSelect label="Kind" value={kind} options={KIND_OPTIONS} onChange={setKind} className="w-[140px]" />
                  <ToolbarSelect label="Reason" value={reason} options={REASON_OPTIONS} onChange={setReason} className="w-[170px]" />
                </>
              }
            />
            {body}
            {state.status === 'live' && state.nextCursor ? (
              <div className="px-4 py-3">
                <LoadMore noun="entries" state={state.more} onLoadMore={loadMore} />
              </div>
            ) : null}
            <p className="border-t border-line px-4 py-3 text-[12px] leading-5 text-ink-muted">
              {showCost ? '* Rs = average rate (average na ho to default price), manzoori ke waqt ka. Purani entries aakhri khareed ke rate par hain. ' : ''}
              &quot;Spare (cancel)&quot; POS-5 ki purani entries hain, yahan sirf nazar aati hain. Din ki ginti ka farq alag rahega: wastage likhne se woh farq kam ho
              jayega, double nahi katega.
            </p>
          </section>
        </div>
      </div>
      {opened ? (
        <WastageDetailDialog
          id={opened.id}
          version={opened.version}
          showCost={showCost}
          onApprove={row => decide(row, { decision: 'APPROVE' })}
          onReject={row => {
            closeOpened();
            setRejecting(row);
          }}
          onClose={closeOpened}
        />
      ) : null}
      {rejecting ? (
        <RejectWastageDialog
          row={rejecting}
          onReject={async note => {
            await decide(rejecting, { decision: 'REJECT', note });
            setRejecting(null);
          }}
          onClose={() => setRejecting(null)}
        />
      ) : null}
    </div>
  );
}

function quantityText(row: WastageRow): string {
  if (row.source === 'SPARE' || row.kind === 'FOOD') {
    const plates = `${row.quantity}${row.kind === 'FOOD' ? ' plate' : ''}`;
    return row.kind === 'FOOD' && row.order_type ? `${plates} · ${ORDER_TYPE_LABELS[row.order_type]}` : plates;
  }
  return `${formatQuantity(row.quantity).text} ${row.pack_label ?? unitLabel(row.item?.base_uom ?? '')}`;
}
