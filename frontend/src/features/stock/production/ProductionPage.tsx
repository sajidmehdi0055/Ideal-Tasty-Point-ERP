import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore, Modal, NoAccessState, useToast, type BadgeTone } from '../../../design-system/components';
import { CheckIcon, CircleAlertIcon } from '../../../design-system/icons';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatQuantity, formatTime, karachiToday, unitLabel } from '../../../lib/format';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { usePagedList } from '../../../lib/paging';
import { getItem } from '../../items/api';
import type { Item } from '../../items/types';
import { formatRs } from '../../pos/money';
import { cleanFreeText, freeTextError } from '../../recipes/text';
import { listLocations } from '../api';
import { NoRateNote, RateSourceNote } from '../components/RateNotes';
import { SendTransferDialog } from '../transfers/SendTransferDialog';
import type { StockLocation } from '../types';
import { getProduction, listProductions, reverseProduction } from './api';
import { describeProductionError, MODE_SHORT, PRODUCTION_TEXT } from './messages';
import { NOTE_MAX, qtyLabel } from './model';
import { LabelPrintDialog } from './LabelPrintDialog';
import { Bi, ProductionForm } from './ProductionForm';
import { useExpiryLabelEnabled } from './useInventorySettings';
import type { ProductionDetail, ProductionFilterStatus, ProductionRow } from './types';

export const PRODUCTION_PATH = '/stock/production';
const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CHANGED_TEXT = 'Someone changed this draft first. The current draft is shown — check it and save again.';

/**
 * Production `/stock/production` (+ `/:id`) — docs/engineering/mahir-5.4-production-contract.md 5;
 * design docs/design/mahir-5/Production.dc.html; owner PKQ-110, PKQ-112,
 * PKQ-121, PKQ-122. Replaces the PRD-0 batch entry (its old rows stay in the
 * list as "Batch (old)", readable and reversible). List on the left (tabs
 * Aaj / Draft / Finalized / Reversed / Cancelled), the form or the record on
 * the right. The ledger's link (`?kitchen=` or `?location=`, `&date=&batch=`)
 * opens that place and day with the batch marked. No full reloads (ADR-0021):
 * a save updates its own row.
 */
export function ProductionPage() {
  const can = useCan();
  if (!can('production.batch.view')) {
    return <NoAccessState title="You don't have access to Production" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ProductionScreen />;
}

type Tab = 'TODAY' | ProductionFilterStatus;
const TABS: { id: Tab; label: string }[] = [
  { id: 'TODAY', label: 'Aaj' },
  { id: 'DRAFT', label: 'Draft' },
  { id: 'FINALIZED', label: 'Finalized' },
  { id: 'REVERSED', label: 'Reversed' },
  { id: 'CANCELLED', label: 'Cancelled' },
];

export function statusChip(row: Pick<ProductionRow, 'kind' | 'status' | 'reversed_by'>): { label: string; tone: BadgeTone } {
  if (row.kind === 'REVERSAL') return { label: 'Reversal', tone: 'danger' };
  if (row.status === 'DRAFT') return { label: 'Draft', tone: 'warning' };
  if (row.status === 'CANCELLED') return { label: 'Cancelled', tone: 'neutral' };
  if (row.reversed_by) return { label: 'Reversed', tone: 'danger' };
  return { label: 'Finalized', tone: 'success' };
}

function toRow(detail: ProductionDetail): ProductionRow {
  return detail as unknown as ProductionRow;
}

type Opened = { id: string; value?: ProductionDetail; error?: string };

function ProductionScreen() {
  const user = useCurrentUser();
  const can = useCan();
  const navigate = useNavigate();
  const { id } = useParams();
  const isKitchen = user.role === 'KITCHEN';
  const mayRecord = can('production.batch.record');
  const mayFilter = user.role === 'OWNER' || user.role === 'MANAGER';
  const [params] = useSearchParams();
  const linkedDate = params.get('date');
  const linkedBatch = params.get('batch');
  const today = karachiToday();
  const start = mayFilter && linkedDate && PLAIN_DATE.test(linkedDate) && linkedDate <= today ? linkedDate : today;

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
  const places = useMemo(() => (locations ?? []).filter(entry => entry.active && (entry.location_type === 'STORE' || entry.location_type === 'KITCHEN')), [locations]);
  const kitchen = isKitchen ? (user.kitchen_location ?? null) : null;
  // Mahir 5.6: "Label print" only while the branch's setting is ON (PKQ-112, default OFF).
  const labelEnabled = useExpiryLabelEnabled();

  // --- list ---
  const [tab, setTab] = useState<Tab>('TODAY');
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(start);
  const [locationFilter, setLocationFilter] = useState(() => (isKitchen ? '' : (params.get('location') ?? params.get('kitchen') ?? '')));
  const query = useMemo(
    () => ({
      ...(tab === 'TODAY' ? {} : { status: tab }),
      ...(!isKitchen && locationFilter ? { location_id: locationFilter } : {}),
      ...(tab === 'DRAFT' ? {} : { date_from: mayFilter ? from : today, date_to: mayFilter ? to : today }),
    }),
    [tab, isKitchen, locationFilter, mayFilter, from, to, today],
  );
  const listKey = JSON.stringify(query);
  const load = useCallback((cursor: string | null) => listProductions({ ...query, limit: 50, cursor }), [query]);
  const { state, loadMore, retry, patch } = usePagedList<ProductionRow>(listKey, load, describeProductionError);
  const rows = state.status === 'live' ? state.rows : [];
  const isToday = from === today && to === today;
  const upsert = useCallback(
    (row: ProductionRow) => patch(current => (current.some(entry => entry.id === row.id) ? current.map(entry => (entry.id === row.id ? row : entry)) : [row, ...current])),
    [patch],
  );

  // --- the opened production ---
  const [opened, setOpened] = useState<Opened | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'success' | 'danger' } | null>(null);
  const [formToken, setFormToken] = useState(0);
  const [reversing, setReversing] = useState<ProductionRow | null>(null);
  const openedId = opened?.id;
  useEffect(() => {
    if (!id || openedId === id) return undefined;
    let ignore = false;
    getProduction(id).then(
      value => {
        if (!ignore) setOpened({ id, value });
      },
      (error: unknown) => {
        if (!ignore) setOpened({ id, error: describeProductionError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [id, openedId]);
  const current = id && opened?.id === id ? opened : null;

  function show(detail: ProductionDetail, message?: string, tone: 'success' | 'danger' = 'success') {
    setOpened({ id: detail.id, value: detail });
    upsert(toRow(detail));
    setNotice(message ? { text: message, tone } : null);
    if (detail.id !== id) navigate(`${PRODUCTION_PATH}/${detail.id}`);
  }

  function startNew() {
    setNotice(null);
    setFormToken(value => value + 1);
    navigate(PRODUCTION_PATH);
  }

  if (isKitchen && !kitchen) {
    return <EmptyState title="No kitchen is set for your login" message="Ask the Owner to set your main kitchen on Users." />;
  }

  return (
    <div className="flex w-full flex-col gap-4 lg:flex-row lg:items-start">
      <section aria-label="Production list" className="flex w-full min-w-0 flex-col gap-3 lg:w-[400px] lg:shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-[22px] font-extrabold text-ink">{PRODUCTION_TEXT.title[1]}</h1>
          {mayRecord ? <Button onClick={startNew}>{PRODUCTION_TEXT.newProduction[1]}</Button> : null}
        </div>
        <div role="tablist" aria-label="Status" className="flex flex-wrap gap-1.5">
          {TABS.map(entry => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              onClick={() => setTab(entry.id)}
              className={`rounded-full border px-3 py-1.5 text-[12px] font-bold ${tab === entry.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
            >
              {entry.id === 'TODAY' && !isToday ? 'Sab' : entry.label}
            </button>
          ))}
        </div>
        {mayFilter || !isKitchen ? (
          <div className="flex flex-wrap items-end gap-2 text-[12.5px]">
            {mayFilter && tab !== 'DRAFT' ? (
              <>
                <label className="flex flex-col gap-0.5 font-semibold text-ink">
                  From
                  <input type="date" value={from} max={to} onChange={event => setFrom(event.target.value || today)} className="h-9 rounded-control border border-line-strong px-2" />
                </label>
                <label className="flex flex-col gap-0.5 font-semibold text-ink">
                  To
                  <input type="date" value={to} min={from} onChange={event => setTo(event.target.value || today)} className="h-9 rounded-control border border-line-strong px-2" />
                </label>
              </>
            ) : null}
            {!isKitchen ? (
              <label className="flex flex-col gap-0.5 font-semibold text-ink">
                {PRODUCTION_TEXT.location[1]}
                <select aria-label="Location filter" value={locationFilter} onChange={event => setLocationFilter(event.target.value)} className="h-9 rounded-control border border-line-strong px-2">
                  <option value="">All</option>
                  {places.map(entry => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
        ) : null}
        {state.status === 'loading' ? <LoadingState label="Loading production…" rows={4} /> : null}
        {state.status === 'error' ? <ErrorState title="Couldn't load production" message={state.message} onRetry={retry} /> : null}
        {state.status === 'live' && rows.length === 0 ? (
          <p className="rounded-card border border-line bg-canvas px-4 py-6 text-center text-[13px] text-ink-muted">No production here yet.</p>
        ) : null}
        {rows.length > 0 ? (
          <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-card border border-line bg-canvas">
            {rows.map(row => (
              <ProductionListRow
                key={row.id}
                row={row}
                selected={row.id === id}
                marked={row.batch_number === linkedBatch}
                showDate={mayFilter && !isToday && tab !== 'DRAFT'}
                showCost={can('purchase.view')}
                onOpen={() => {
                  setNotice(null);
                  navigate(`${PRODUCTION_PATH}/${row.id}`);
                }}
                onReverse={() => setReversing(row)}
              />
            ))}
          </ul>
        ) : null}
        {state.status === 'live' && state.nextCursor ? <LoadMore noun="productions" state={state.more} onLoadMore={loadMore} /> : null}
        <p className="text-[12px] leading-5 text-ink-muted">Ghalat finalized production ka ulta (reversal) wajah ke saath: Kitchen usi din, baad mein Manager / Owner.</p>
      </section>

      <section aria-label="Production" className="flex min-w-0 flex-1 flex-col gap-3 rounded-card border border-line bg-canvas p-4 shadow-card">
        {notice ? (
          <p
            role={notice.tone === 'danger' ? 'alert' : 'status'}
            className={`flex items-start gap-2 rounded-control px-3 py-2 text-[13px] font-medium ${notice.tone === 'danger' ? 'bg-danger-50 text-danger-700' : 'bg-success-50 text-success-700'}`}
            data-testid="production-notice"
          >
            {notice.tone === 'danger' ? <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckIcon className="mt-0.5 h-4 w-4 shrink-0" />}
            <span className="min-w-0 [overflow-wrap:anywhere]">{notice.text}</span>
          </p>
        ) : null}
        {id ? (
          !current ? (
            <LoadingState label="Loading production…" rows={4} />
          ) : current.error ? (
            <ErrorState title="Couldn't load this production" message={current.error} onRetry={() => setOpened(null)} />
          ) : current.value ? (
            <>
              <Heading detail={current.value} />
              {current.value.status === 'DRAFT' && current.value.can_edit && mayRecord ? (
                locations === null && !kitchen ? (
                  <LoadingState label="Loading locations…" rows={2} />
                ) : (
                  <ProductionForm
                    key={`${current.value.id}:${current.value.revision}`}
                    draft={current.value}
                    locations={places}
                    kitchen={kitchen}
                    onSaved={show}
                    onConflict={latest => show(latest, CHANGED_TEXT, 'danger')}
                  />
                )
              ) : (
                <ProductionView detail={current.value} locations={locations ?? []} labelEnabled={labelEnabled} onReverse={() => setReversing(toRow(current.value!))} />
              )}
            </>
          ) : null
        ) : mayRecord ? (
          <>
            <h2 className="text-[18px] font-extrabold text-ink">{PRODUCTION_TEXT.newProduction[1].replace('+ ', '')}</h2>
            {locations === null && !kitchen ? (
              <LoadingState label="Loading locations…" rows={2} />
            ) : (
              <ProductionForm
                key={`new:${formToken}`}
                draft={null}
                locations={places}
                kitchen={kitchen}
                onSaved={show}
                onConflict={latest => show(latest, CHANGED_TEXT, 'danger')}
              />
            )}
          </>
        ) : (
          <p className="py-8 text-center text-[13px] text-ink-muted">Choose a production from the list to see it.</p>
        )}
      </section>

      {reversing ? (
        <ReverseProductionDialog
          production={reversing}
          onClose={() => setReversing(null)}
          onReversed={reversal => {
            const original = reversing;
            setReversing(null);
            const reversedBy = { id: reversal.id, batch_number: reversal.batch_number, at: reversal.created_at, by_name: reversal.recorded_by.name };
            patch(list => [toRow(reversal), ...list.map(row => (row.id === original.id ? { ...row, can_reverse: false, reversed_by: reversedBy } : row))]);
            if (opened?.value && opened.value.id === original.id) setOpened({ id: original.id, value: { ...opened.value, can_reverse: false, reversed_by: reversedBy } });
            setNotice({ text: `${original.batch_number} reversed by ${reversal.batch_number}.`, tone: 'success' });
          }}
        />
      ) : null}
    </div>
  );
}

function outputsText(row: Pick<ProductionRow, 'outputs' | 'item' | 'quantity' | 'pack_label'>): string {
  const first = row.outputs[0];
  const name = first?.item.name ?? row.item.name;
  const qty = first ? qtyLabel(first.quantity, first.pack_label, first.item.base_uom) : qtyLabel(row.quantity, row.pack_label, row.item.base_uom);
  const more = row.outputs.length > 1 ? ` + ${row.outputs.length - 1}` : '';
  return `${name} ${qty}${more}`;
}

function ProductionListRow({
  row,
  selected,
  marked,
  showDate,
  showCost,
  onOpen,
  onReverse,
}: {
  row: ProductionRow;
  selected: boolean;
  marked: boolean;
  showDate: boolean;
  showCost: boolean;
  onOpen: () => void;
  onReverse: () => void;
}) {
  const chip = statusChip(row);
  return (
    <li
      className={`flex items-start gap-2 px-3 py-2.5 ${selected || marked ? 'bg-primary-50' : ''}`}
      aria-current={marked ? 'true' : undefined}
      data-testid={`production-${row.batch_number}`}
    >
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left" aria-label={`Open ${row.batch_number}`}>
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="text-[13px] font-bold text-ink-secondary">{row.batch_number}</span>
          {row.reversal_of ? <span className="text-[12px] text-ink-muted">of {row.reversal_of.batch_number}</span> : null}
        </span>
        <span className={`text-[14px] font-bold text-ink ${row.reversed_by || row.status === 'CANCELLED' ? 'line-through' : ''}`}>
          {row.kind === 'REVERSAL' ? '−' : ''}
          {outputsText(row)}
        </span>
        <span className="text-[12px] text-ink-muted">
          {MODE_SHORT[row.mode ?? 'OLD']} · {row.location.name} · {formatTime(row.finalized_at ?? row.created_at)}
          {showDate ? ` · ${row.business_date}` : ''}
          {showCost && row.total_cost ? ` · ${formatRs(row.total_cost)}` : ''}
        </span>
      </button>
      <span className="flex flex-col items-end gap-1.5">
        <Badge tone={chip.tone}>{chip.label}</Badge>
        {row.can_reverse ? (
          <Button size="sm" variant="secondary" onClick={onReverse} aria-label={`Reverse ${row.batch_number}`}>
            {PRODUCTION_TEXT.reverse[1]}
          </Button>
        ) : null}
      </span>
    </li>
  );
}

function Heading({ detail }: { detail: ProductionDetail }) {
  const chip = statusChip(detail);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-[18px] font-extrabold text-ink">
        {detail.batch_number} <Badge tone={chip.tone}>{chip.label}</Badge>
      </h2>
      <span className="text-[12px] text-ink-muted">
        {MODE_SHORT[detail.mode ?? 'OLD']} · {detail.location.name} · {detail.recorded_by.name}
      </span>
    </div>
  );
}

/** A finalized, cancelled, reversal or old PRD-0 production (or a draft the caller may not edit): read-only. */
function ProductionView({
  detail,
  locations,
  labelEnabled,
  onReverse,
}: {
  detail: ProductionDetail;
  locations: StockLocation[];
  labelEnabled: boolean;
  onReverse: () => void;
}) {
  const can = useCan();
  const toast = useToast();
  const showCost = can('purchase.view');
  const several = detail.outputs.length > 1;
  const [sending, setSending] = useState<{ item: Item; quantity: string }[] | null>(null);
  const atKitchen = locations.find(entry => entry.id === detail.location.id)?.location_type === 'KITCHEN';
  const [labelling, setLabelling] = useState(false);
  const closeLabels = useCallback(() => setLabelling(false), []);
  // Mahir 5.6 (contract 1.3, D-5): a finalized, not reversed batch (incl. PRD-0 "Batch (old)"); never a reversal.
  const mayLabel = labelEnabled && detail.kind === 'BATCH' && detail.status === 'FINALIZED' && !detail.reversed_by;
  const maySend = detail.kind === 'BATCH' && detail.status === 'FINALIZED' && !detail.reversed_by && atKitchen && can('transfer.send');

  async function openSend() {
    try {
      const lines = await Promise.all(detail.outputs.map(async output => ({ item: await getItem(output.item.id), quantity: output.quantity_base ?? '' })));
      setSending(lines);
    } catch (error) {
      toast.error({ title: describeProductionError(error) });
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-card border border-line">
        <table className="w-full border-collapse text-[13px]" aria-label="Kya bana">
          <thead>
            <tr className="bg-canvas-muted text-left text-[12px] text-ink-muted">
              <th className="px-2 py-2 font-semibold">{PRODUCTION_TEXT.outputs[1]}</th>
              <th className="px-2 py-2 font-semibold">Miqdar</th>
              {several ? <th className="px-2 py-2 text-right font-semibold">{PRODUCTION_TEXT.share[1]}</th> : null}
              {showCost ? <th className="px-2 py-2 text-right font-semibold">Rs</th> : null}
              {showCost ? <th className="px-2 py-2 text-right font-semibold">Rs / unit</th> : null}
            </tr>
          </thead>
          <tbody>
            {detail.outputs.map(output => (
              <tr key={output.output_no} className="border-t border-line" data-testid={`view-output-${output.output_no}`}>
                <td className="px-2 py-1.5 font-semibold text-ink">{output.item.name}</td>
                <td className="px-2 py-1.5">
                  {qtyLabel(output.quantity, output.pack_label, output.item.base_uom)}
                  {output.pack_label && output.quantity_base ? <span className="text-ink-muted"> (= {formatQuantity(output.quantity_base).text} {unitLabel(output.item.base_uom)})</span> : null}
                </td>
                {several ? <td className="px-2 py-1.5 text-right">{output.share_pct ? `${output.share_pct}%` : '—'}</td> : null}
                {showCost ? <td className="px-2 py-1.5 text-right tabular-nums">{output.cost ? formatRs(output.cost) : '—'}</td> : null}
                {showCost ? (
                  <td className="px-2 py-1.5 text-right tabular-nums">{output.unit_cost ? `${formatRs(Number(output.unit_cost).toFixed(2))} / ${unitLabel(output.item.base_uom)}` : '—'}</td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {detail.mode === null ? (
        <p className="text-[13px] text-ink-muted">Batch (old): purani batch entry — kacha maal record nahi hua tha.</p>
      ) : detail.lines.length > 0 ? (
        <div className="overflow-x-auto rounded-card border border-line">
          <table className="w-full border-collapse text-[13px]" aria-label="Kacha maal">
            <thead>
              <tr className="bg-canvas-muted text-left text-[12px] text-ink-muted">
                <th className="px-2 py-2 font-semibold">{PRODUCTION_TEXT.inputs[1]}</th>
                {detail.mode === 'RECIPE' ? <th className="px-2 py-2 font-semibold">{PRODUCTION_TEXT.planned[1]}</th> : null}
                <th className="px-2 py-2 font-semibold">Asal laga</th>
                {showCost ? <th className="px-2 py-2 text-right font-semibold">Rs</th> : null}
              </tr>
            </thead>
            <tbody>
              {detail.lines.map(line => (
                <tr key={line.line_no} className="border-t border-line">
                  <td className="px-2 py-1.5 font-semibold text-ink">{line.item.name}</td>
                  {detail.mode === 'RECIPE' ? (
                    <td className="px-2 py-1.5 text-ink-secondary">{line.planned_quantity_base ? `${formatQuantity(line.planned_quantity_base).text} ${unitLabel(line.item.base_uom)}` : 'extra'}</td>
                  ) : null}
                  <td className="px-2 py-1.5">{qtyLabel(line.quantity, line.pack_label, line.item.base_uom)}</td>
                  {showCost ? (
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {line.cost ? formatRs(line.cost) : line.cost === null ? 'no rate' : '—'}
                      {detail.status === 'FINALIZED' ? <RateSourceNote source={line.rate_source} /> : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {showCost && detail.costs ? (
        <p className="text-[13px] text-ink" data-testid="production-costs">
          {detail.costs.total_cost !== null
            ? `Kul cost ${formatRs(detail.costs.total_cost)} (kacha maal ${formatRs(detail.costs.input_cost)} + extra ${formatRs(detail.costs.extra_cost)})`
            : `${detail.costs.unpriced_lines} ${detail.costs.unpriced_lines === 1 ? 'line' : 'lines'} without rate — no cost.`}
        </p>
      ) : null}
      {showCost && detail.lines.some(line => line.cost === null) ? <NoRateNote stored={detail.status === 'FINALIZED'} /> : null}
      {detail.note ? (
        <p dir="auto" className="text-[13px] text-ink-secondary">
          Note: {detail.note}
        </p>
      ) : null}
      {detail.reason ? (
        <p dir="auto" className="text-[13px] text-ink-secondary">
          {PRODUCTION_TEXT.reason[1]}: {detail.reason}
        </p>
      ) : null}
      {detail.reversed_by ? (
        <p className="text-[13px] text-danger-700">
          Reversed by {detail.reversed_by.batch_number} ({detail.reversed_by.by_name})
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {detail.can_reverse ? (
          <Button variant="secondary" onClick={onReverse} aria-label={`Reverse ${detail.batch_number}`}>
            {PRODUCTION_TEXT.reverse[1]}
          </Button>
        ) : null}
        {maySend ? (
          <Button onClick={() => void openSend()}>
            <Bi text={PRODUCTION_TEXT.send} />
          </Button>
        ) : null}
        {mayLabel ? (
          <Button variant="secondary" onClick={() => setLabelling(true)}>
            Label print
          </Button>
        ) : null}
      </div>
      {labelling ? <LabelPrintDialog production={detail} onClose={closeLabels} /> : null}
      {sending ? (
        <SendTransferDialog
          locations={locations}
          canViewStock={can('stock.view')}
          prefill={{ fromId: detail.location.id, lines: sending }}
          onClose={() => setSending(null)}
          onSent={sent => {
            setSending(null);
            toast.success({ title: `Sent to ${sent.toLabel}`, detail: `Transfer ${sent.transfer.transfer_number ?? ''}`.trim() });
          }}
        />
      ) : null}
    </div>
  );
}

/** PRD-0 7.3 / contract 1.6: a finalized production is taken back as a whole with a reason (3 … 200). */
export function ReverseProductionDialog({ production, onClose, onReversed }: { production: ProductionRow; onClose: () => void; onReversed: (reversal: ProductionDetail) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState<{ key: string; reason: string } | null>(null);
  const reasonError = freeTextError(reason, 'Reason', 3, NOTE_MAX, true);

  async function submit() {
    if (reasonError) {
      setError(reasonError);
      return;
    }
    const text = cleanFreeText(reason);
    const current = attempt && attempt.reason === text ? attempt : { key: newIdempotencyKey(), reason: text };
    setAttempt(current);
    setBusy(true);
    setError(undefined);
    try {
      onReversed(await reverseProduction(production.id, { reason: text }, current.key));
    } catch (failure) {
      setError(describeProductionError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Reverse ${production.batch_number}`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void submit()} loading={busy}>
            {PRODUCTION_TEXT.reverse[1]}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] text-ink">
          Takes back {outputsText(production)} at {production.location.name}
          {production.mode ? ' and returns the raw material used' : ''}. Then enter the correct production again.
        </p>
        <label className="flex flex-col gap-1 text-[13px] font-semibold text-ink">
          <Bi text={PRODUCTION_TEXT.reason} />
          <textarea
            data-autofocus
            dir="auto"
            rows={2}
            value={reason}
            maxLength={NOTE_MAX + 20}
            onChange={event => setReason(event.target.value)}
            className="rounded-control border border-line-strong px-3 py-2 text-[15px] font-normal"
          />
        </label>
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700 [overflow-wrap:anywhere]">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
