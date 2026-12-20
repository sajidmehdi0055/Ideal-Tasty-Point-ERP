import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Badge, Button, ErrorState, LoadingState, NoAccessState, PageIntro, useToast } from '../../../design-system/components';
import { CircleAlertIcon, InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE, ROLE_LABELS } from '../../../lib/auth-types';
import { formatDate, formatQuantity, unitLabel } from '../../../lib/format';
import { packSizeLabel } from '../../purchasing/format';
import { usePackCatalog, useSuppliers } from '../../purchasing/lookups';
import { PurchaseOrderFormDialog, type PurchaseOrderDraft } from '../../purchasing/purchase-orders/PurchaseOrderFormDialog';
import { ReasonPrompt } from '../../purchasing/purchase-orders/ReasonDialog';
import type { Supplier } from '../../purchasing/types';
import { describeStockError } from '../format';
import { isPositiveQuantity, packsNeeded, parseQuantity, toDecimalString } from '../quantity';
import { formatPlainDate } from '../receiving/helpers';
import { cancelPurchaseDemand, getPurchaseDemand, rejectPurchaseDemandLine } from './api';
import { PurchaseDemandStatusBadge } from './PurchaseDemandsPage';
import type { PurchaseDemandLine, PurchaseDemandView } from './types';

type DemandState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; demand: PurchaseDemandView };
type LineStatus = 'Open' | 'Partly ordered' | 'Ordered' | 'Rejected' | 'Closed';

const LINE_TONES: Record<LineStatus, 'info' | 'warning' | 'success' | 'danger' | 'neutral'> = {
  Open: 'info',
  'Partly ordered': 'warning',
  Ordered: 'success',
  Rejected: 'danger',
  Closed: 'neutral',
};

/** A line's progress in words, from the server's base quantities (the D-7 wording at line level). */
export function lineStatus(line: Pick<PurchaseDemandLine, 'ordered_base' | 'rejected_base' | 'open_base'>): LineStatus {
  const ordered = isPositiveQuantity(line.ordered_base);
  const rejected = isPositiveQuantity(line.rejected_base);
  if (isPositiveQuantity(line.open_base)) return ordered || rejected ? 'Partly ordered' : 'Open';
  if (ordered && rejected) return 'Closed';
  return rejected ? 'Rejected' : 'Ordered';
}

const isOpenLine = (line: PurchaseDemandLine) => isPositiveQuantity(line.open_base);

interface PrefillPack {
  brandId: string;
  brandName: string;
  packId: string;
  packUomName: string;
  factor: string;
  /** The demand's own pack (its open_packs apply) rather than the item's last one. */
  own: boolean;
}

/**
 * D-4: the PO line starts with the demand line's brand / pack, else the item's
 * last one when still active (`last_pack`, po.view); null = chosen in the dialog.
 */
function prefillPack(line: PurchaseDemandLine): PrefillPack | null {
  if (line.pack) {
    return {
      brandId: line.brand?.id ?? '',
      brandName: line.brand?.name ?? '',
      packId: line.pack.id,
      packUomName: line.pack.pack_uom_name,
      factor: line.pack.conversion_factor,
      own: true,
    };
  }
  const last = line.last_pack;
  if (!last?.active) return null;
  return {
    brandId: last.brand_id,
    brandName: last.brand_name,
    packId: last.pack_variant_id,
    packUomName: last.pack_uom_name,
    factor: last.conversion_factor,
    own: false,
  };
}

/** The packs the PO line starts with: the open remainder in the chosen packs (D-4), whole packs. */
function openPacks(line: PurchaseDemandLine, pack: PrefillPack | null): string {
  if (!pack) return '';
  const packs = pack.own && line.open_packs ? parseQuantity(line.open_packs) : null;
  if (packs !== null && packs > 0n) return toDecimalString(packs);
  const whole = packsNeeded(line.open_base, pack.factor);
  return whole === null ? '' : toDecimalString(whole * 1_000_000n);
}

/** One prefilled PO per supplier (D-4), lines in demand order; each carries its demand line id. */
export function draftsFor(demand: PurchaseDemandView, picked: string[], supplierOf: Record<string, string>, suppliers: Supplier[]): PurchaseOrderDraft[] {
  const groups = new Map<string, PurchaseDemandLine[]>();
  for (const line of demand.lines) {
    const supplierId = supplierOf[line.id];
    if (!picked.includes(line.id) || !supplierId) continue;
    groups.set(supplierId, [...(groups.get(supplierId) ?? []), line]);
  }
  const total = groups.size;
  return [...groups.entries()].map(([supplierId, lines], index) => ({
    supplier_id: supplierId,
    source_label: `From demand ${demand.demand_number} · ${suppliers.find(entry => entry.id === supplierId)?.name ?? 'supplier'} · ${index + 1} of ${total}`,
    lines: lines.map(line => {
      const pack = prefillPack(line);
      // last_rate is per pack of the item's last pack: an estimate only when that same pack is ordered.
      const rate = line.last_rate && line.last_pack && pack?.packId === line.last_pack.pack_variant_id ? line.last_rate : null;
      return {
        item_id: line.item.id,
        item_name: line.item.item_name,
        item_code: line.item.item_code,
        brand_id: pack?.brandId ?? '',
        pack_variant_id: pack?.packId ?? null,
        pack_label: pack ? `${pack.brandName} · ${packSizeLabel(pack.packUomName, pack.factor, line.item.base_uom)}` : '',
        pack_uom_name: pack?.packUomName,
        ordered_quantity: openPacks(line, pack),
        ...(rate ? { rate: toDecimalString(parseQuantity(rate) ?? 0n) } : {}),
        demand_line_ids: [line.id],
        demand_label: `${demand.demand_number} · ${line.line_no}`,
        choose_pack: !pack,
        base_uom: line.item.base_uom,
        needed_base: line.open_base,
      };
    }),
  }));
}

/**
 * Purchase demand (`/stock/purchase-demands/:id`, Mahir 4.3 F-3, board
 * "Demand to PO"). Everyone with purchase.demand.view reads it; an Owner /
 * Manager (po.manage, PKQ-140) ticks open lines, picks a supplier per line
 * (prefilled with the item's last one) and opens the one PO dialog per
 * supplier in turn, or rejects lines with a reason. Making the PO is the
 * approval; a remainder stays open.
 */
export function PurchaseDemandDetailPage() {
  const can = useCan();
  const { id = '' } = useParams<{ id: string }>();
  if (!can('purchase.demand.view')) {
    return <NoAccessState title="You don't have access to Purchase demands" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PurchaseDemandDetail key={id} id={id} />;
}

function PurchaseDemandDetail({ id }: { id: string }) {
  const can = useCan();
  const user = useCurrentUser();
  const toast = useToast();
  const location = useLocation();
  const canManage = can('po.manage');
  const [state, setState] = useState<DemandState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const [supplierOf, setSupplierOf] = useState<Record<string, string>>({});
  const [pickError, setPickError] = useState<string>();
  const [queue, setQueue] = useState<PurchaseOrderDraft[]>([]);
  const [issued, setIssued] = useState<string[]>([]);
  const [dialog, setDialog] = useState<'reject' | 'cancel' | null>(null);
  const suppliers = useSuppliers(canManage);
  const catalog = usePackCatalog(canManage && can('pack_variant.view') && queue.length > 0);
  const createdToast = useRef(false);

  useEffect(() => {
    const created = (location.state as { created?: string } | null)?.created;
    if (created && !createdToast.current) {
      createdToast.current = true;
      toast.success({ title: `Demand ${created} saved`, detail: 'An Owner or Manager turns it into purchase orders.' });
    }
  }, [location.state, toast]);

  useEffect(() => {
    let ignore = false;
    getPurchaseDemand(id)
      .then(demand => {
        if (!ignore) setState({ status: 'live', demand });
      })
      .catch((error: unknown) => {
        if (ignore) return;
        const notFound = error instanceof ApiError && error.status === 404;
        setState({ status: 'error', message: notFound ? 'This demand does not exist in your branch.' : describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [id, reloadToken]);

  const activeSuppliers = suppliers.state.status === 'live' ? suppliers.state.data.filter(entry => entry.active) : [];
  const demand = state.status === 'live' ? state.demand : null;

  /** A saved PO, rejection or cancel: the demand is read again in place (its progress is derived by the server). */
  function show(next: PurchaseDemandView) {
    setState({ status: 'live', demand: next });
    setPicked(current => current.filter(lineId => next.lines.some(line => line.id === lineId && isOpenLine(line))));
  }
  async function refresh() {
    try {
      show(await getPurchaseDemand(id));
    } catch (error) {
      toast.error({ title: 'Could not refresh the demand', detail: describeStockError(error) });
    }
  }

  if (state.status === 'loading') return <LoadingState label="Loading demand…" />;
  if (state.status === 'error' || !demand) {
    return <ErrorState message={state.status === 'error' ? state.message : ''} onRetry={() => setReloadToken(token => token + 1)} />;
  }

  const supplierFor = (line: PurchaseDemandLine): string => {
    if (line.id in supplierOf) return supplierOf[line.id] ?? '';
    const last = line.last_supplier?.id;
    return last && activeSuppliers.some(entry => entry.id === last) ? last : '';
  };
  const cancelled = demand.status === 'CANCELLED';
  const openLines = demand.lines.filter(isOpenLine);
  const canPick = canManage && !cancelled && openLines.length > 0;
  const pickedLines = demand.lines.filter(line => picked.includes(line.id));
  const supplierCount = new Set(pickedLines.map(supplierFor).filter(Boolean)).size;
  const showLevels = demand.lines.some(line => line.levels);
  const nothingDone = demand.lines.every(line => !isPositiveQuantity(line.ordered_base) && !isPositiveQuantity(line.rejected_base));
  const canCancel =
    !cancelled && nothingDone && (canManage || (can('purchase.demand.create') && demand.created_by !== undefined && demand.created_by === user.id));

  function toggle(lineId: string, on: boolean) {
    setPickError(undefined);
    setPicked(current => (on ? [...current, lineId] : current.filter(entry => entry !== lineId)));
  }

  function makePos() {
    if (!demand) return;
    const missing = pickedLines.filter(line => !supplierFor(line));
    if (missing.length > 0) {
      setPickError(`Choose a supplier for ${missing.map(line => line.item.item_name).join(', ')}.`);
      return;
    }
    const chosen = Object.fromEntries(pickedLines.map(line => [line.id, supplierFor(line)]));
    setIssued([]);
    setQueue(draftsFor(demand, picked, chosen, activeSuppliers));
  }

  function finishQueue(numbers: string[]) {
    setQueue([]);
    if (numbers.length > 0) {
      toast.success({
        title: numbers.length === 1 ? 'Purchase order issued' : `${numbers.length} purchase orders issued`,
        detail: `${numbers.join(', ')} — from ${demand?.demand_number ?? 'the demand'}.`,
      });
      setPicked([]);
    }
  }

  async function rejectPicked(reason: string) {
    if (!demand) return;
    let latest: PurchaseDemandView | null = null;
    try {
      for (const line of pickedLines) latest = await rejectPurchaseDemandLine(demand.id, line.id, reason);
    } finally {
      // Lines already rejected stay rejected (final): the screen shows them even when a later one failed.
      if (latest) show(latest);
    }
    setDialog(null);
    toast.success({ title: pickedLines.length === 1 ? 'Line rejected' : `${pickedLines.length} lines rejected`, detail: reason });
    setPicked([]);
  }

  const subtitle = [
    formatDate(demand.created_at),
    demand.location.name,
    `${demand.created_by_name}${demand.created_role ? ` (${ROLE_LABELS[demand.created_role] ?? demand.created_role})` : ''}`,
    `${demand.lines.length} ${demand.lines.length === 1 ? 'line' : 'lines'}`,
    demand.needed_by ? `needed by ${formatPlainDate(demand.needed_by)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const current = queue[0];
  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title={`Demand ${demand.demand_number}`}
        description={subtitle}
        actions={
          <>
            <Link
              to="/stock/purchase-demands"
              className="rounded-control px-2 py-1.5 text-[13px] font-semibold text-action hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
            >
              Back to demands
            </Link>
            {canCancel ? (
              <Button variant="secondary" onClick={() => setDialog('cancel')}>
                Cancel demand
              </Button>
            ) : null}
            {canPick ? (
              <>
                <Button variant="secondary" onClick={() => setDialog('reject')} disabled={pickedLines.length === 0}>
                  Reject lines
                </Button>
                <Button onClick={makePos} disabled={pickedLines.length === 0} className="font-semibold">
                  Make POs
                  {pickedLines.length > 0
                    ? ` (${pickedLines.length} ${pickedLines.length === 1 ? 'line' : 'lines'}, ${supplierCount} ${supplierCount === 1 ? 'supplier' : 'suppliers'})`
                    : ''}
                </Button>
              </>
            ) : null}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <PurchaseDemandStatusBadge status={demand.status} />
        {demand.note ? <span className="text-[13px] text-ink-secondary">Note: {demand.note}</span> : null}
      </div>
      {cancelled && demand.cancel ? (
        <p role="note" className="rounded-control bg-canvas-sunken px-3 py-2 text-[13px] text-ink-secondary">
          Cancelled{demand.cancel.by_name ? ` by ${demand.cancel.by_name}` : ''}: “{demand.cancel.reason}”
        </p>
      ) : null}
      {pickError ? (
        <p role="alert" className="flex items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
          <CircleAlertIcon className="h-4 w-4 shrink-0" />
          {pickError}
        </p>
      ) : null}

      <section aria-label="Demand lines" className="overflow-hidden rounded-card border border-line bg-canvas shadow-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-left text-[13px]">
            <caption className="sr-only">Lines of {demand.demand_number}</caption>
            <thead className="bg-canvas-sunken text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
              <tr>
                {canPick ? (
                  <th scope="col" className="w-9 px-3 py-2">
                    <span className="sr-only">Pick</span>
                  </th>
                ) : null}
                <th scope="col" className="px-3 py-2">Item</th>
                <th scope="col" className="px-3 py-2">Brand / pack</th>
                <th scope="col" className="px-3 py-2 text-right">Demand qty</th>
                {showLevels ? <th scope="col" className="px-3 py-2 text-right">Stock abhi</th> : null}
                <th scope="col" className="px-3 py-2 text-right">In PO</th>
                <th scope="col" className="px-3 py-2 text-right">Still open</th>
                {canPick ? <th scope="col" className="px-3 py-2">Supplier</th> : null}
                <th scope="col" className="px-3 py-2">Line status</th>
                <th scope="col" className="px-3 py-2">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {demand.lines.map(line => {
                const base = unitLabel(line.item.base_uom);
                const open = isOpenLine(line);
                const status = lineStatus(line);
                const isPicked = picked.includes(line.id);
                return (
                  <tr key={line.id} className="align-top">
                    {canPick ? (
                      <td className="px-3 py-2.5">
                        {open ? (
                          <input
                            type="checkbox"
                            aria-label={`Pick ${line.item.item_name}`}
                            checked={isPicked}
                            onChange={event => toggle(line.id, event.target.checked)}
                            className="h-4 w-4 cursor-pointer rounded accent-action"
                          />
                        ) : null}
                      </td>
                    ) : null}
                    <td className="px-3 py-2.5">
                      <span className="block font-semibold text-ink">{line.item.item_name}</span>
                      <span className="block text-xs text-ink-muted">{line.item.item_code}</span>
                    </td>
                    <td className="px-3 py-2.5 text-ink-secondary">
                      {line.pack ? `${line.brand?.name ?? ''} · ${packSizeLabel(line.pack.pack_uom_name, line.pack.conversion_factor, line.item.base_uom)}` : '— (any)'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums font-semibold">
                      {formatQuantity(line.quantity).text} <span className="font-normal text-ink-muted">{line.unit_label}</span>
                    </td>
                    {showLevels ? (
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink-secondary">
                        {line.levels ? `${formatQuantity(line.levels.store_stock).text} ${base}` : '—'}
                      </td>
                    ) : null}
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink-secondary">
                      {isPositiveQuantity(line.ordered_base) ? `${formatQuantity(line.ordered_base).text} ${base}` : '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                      {open ? `${formatQuantity(line.open_base).text} ${base}` : '—'}
                    </td>
                    {canPick ? (
                      <td className="px-3 py-2">
                        {open ? (
                          <select
                            aria-label={`Supplier for ${line.item.item_name}`}
                            value={supplierFor(line)}
                            onChange={event => {
                              setPickError(undefined);
                              setSupplierOf(currentMap => ({ ...currentMap, [line.id]: event.target.value }));
                            }}
                            className="h-8 w-full min-w-[150px] rounded-control border border-line-strong bg-canvas px-2 text-[13px] text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
                          >
                            <option value="">{suppliers.state.status === 'loading' ? 'Loading…' : '— choose —'}</option>
                            {activeSuppliers.map(entry => (
                              <option key={entry.id} value={entry.id}>
                                {entry.name}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </td>
                    ) : null}
                    <td className="px-3 py-2.5">
                      <Badge tone={LINE_TONES[status]}>{status}</Badge>
                      {line.links.length > 0 ? (
                        <span className="mt-1 block text-xs text-ink-secondary">
                          {line.links.map(link => (
                            <Link key={link.po_id} to={`/purchase-orders/${link.po_id}`} className="mr-1.5 font-medium text-action hover:underline">
                              {link.po_number}
                              {link.po_status === 'CANCELLED' ? ' (cancelled)' : ''}
                            </Link>
                          ))}
                        </span>
                      ) : null}
                      {line.rejections.map(rejection => (
                        <span key={`${rejection.at}-${rejection.by_name}`} className="mt-1 block max-w-[260px] text-xs text-ink-muted" title={rejection.reason}>
                          Rejected “{rejection.reason}”{rejection.by_name ? ` · ${rejection.by_name}` : ''}
                        </span>
                      ))}
                    </td>
                    <td className="max-w-[220px] px-3 py-2.5 text-ink-secondary">
                      {line.note ?? (canPick && open && !isPicked ? <span className="text-xs text-ink-muted">Not picked: stays open</span> : '—')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="flex gap-1.5 border-t border-line px-4 py-3 text-xs text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            {canPick
              ? 'The supplier is prefilled with the item’s last supplier and can be changed; inactive suppliers are not offered. Picked lines become one purchase order per supplier; you check and issue each. A lower quantity leaves the rest of the line open.'
              : 'A saved demand is not edited. An Owner or Manager turns open lines into purchase orders or rejects them with a reason.'}
          </span>
        </p>
      </section>

      {current ? (
        <PurchaseOrderFormDialog
          key={current.source_label}
          draft={current}
          suppliers={suppliers.state}
          onRetrySuppliers={suppliers.retry}
          catalog={catalog.state}
          onRetryCatalog={catalog.retry}
          onSaved={order => {
            const done = [...issued, order.po_number];
            setIssued(done);
            void refresh();
            if (queue.length > 1) setQueue(queue.slice(1));
            else finishQueue(done);
          }}
          onClose={() => finishQueue(issued)}
        />
      ) : null}
      {dialog === 'reject' ? (
        <ReasonPrompt
          title={pickedLines.length === 1 ? `Reject ${pickedLines[0]?.item.item_name ?? 'line'}?` : `Reject ${pickedLines.length} lines?`}
          explain={
            <div className="flex flex-col gap-1.5">
              <p>The whole open remainder of each line is closed. A rejection is final.</p>
              <ul className="list-disc pl-5 text-ink">
                {pickedLines.map(line => (
                  <li key={line.id}>
                    {line.item.item_name} · {formatQuantity(line.open_base).text} {unitLabel(line.item.base_uom)}
                  </li>
                ))}
              </ul>
            </div>
          }
          keepLabel="Keep lines"
          confirmLabel="Reject"
          hint="Required. The writer of the demand sees it."
          conflictCodes={['DEMAND_LINE_NOT_OPEN', 'DEMAND_CANCELLED']}
          conflictAdvice="Close this dialog; the demand shows its latest state."
          onSubmit={rejectPicked}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'cancel' ? (
        <ReasonPrompt
          title={`Cancel ${demand.demand_number}?`}
          explain="Only a demand with nothing ordered or rejected can be cancelled. A cancelled demand is final."
          keepLabel="Keep demand"
          confirmLabel="Cancel demand"
          hint="Required. Saved with the demand’s history."
          conflictCodes={['DEMAND_NOT_CANCELLABLE']}
          conflictAdvice="Close this dialog; the demand shows its latest state."
          onSubmit={async reason => {
            await cancelPurchaseDemand(demand.id, reason);
            setDialog(null);
            toast.success({ title: `${demand.demand_number} cancelled`, detail: reason });
            await refresh();
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
