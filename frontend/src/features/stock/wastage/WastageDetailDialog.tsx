import { useEffect, useState } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { formatDateTime, formatQuantity, unitLabel } from '../../../lib/format';
import { formatRs } from '../../pos/money';
import { ORDER_TYPE_LABELS } from '../../pos/order-types';
import { roleLabel } from '../../recipes/messages';
import { NoRateNote, RateSourceNote } from '../components/RateNotes';
import { getWastage } from './api';
import { describeWastageError, KIND_LABELS, REASON_LABELS, STATUS_CHIP, thingName } from './messages';
import type { WastageDetail } from './types';

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; detail: WastageDetail };

/**
 * One wastage entry (contract 4 `GET /api/inventory/wastage/:id`, 5): what
 * was written, the lines that leave (or left) stock — a line already counted
 * by a later stock count moved nothing (PKQ-21 / PKQ-23) — Rs only with
 * `purchase.view` (the server leaves the figures out otherwise), who decided.
 * Manzoor / Rad when the caller may decide a pending entry.
 */
export function WastageDetailDialog({
  id,
  version,
  showCost,
  onApprove,
  onReject,
  onClose,
}: {
  id: string;
  /** The list row's live_version: a newer one reads the entry again. */
  version?: string | undefined;
  showCost: boolean;
  onApprove: (row: WastageDetail) => Promise<void>;
  onReject: (row: WastageDetail) => void;
  onClose: () => void;
}) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let ignore = false;
    getWastage(id).then(
      detail => {
        if (!ignore) setLoad({ status: 'live', detail });
      },
      (failure: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeWastageError(failure) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [id, version, token]);

  const detail = load.status === 'live' ? load.detail : null;
  const pending = detail?.status === 'PENDING' && detail.can_decide;

  async function approve() {
    if (!detail) return;
    setBusy(true);
    setError(undefined);
    try {
      await onApprove(detail);
      setToken(value => value + 1);
    } catch (failure) {
      setError(describeWastageError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="medium"
      title={detail?.wastage_number ?? 'Wastage'}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Close
          </Button>
          {pending ? (
            <>
              <Button variant="danger-text" onClick={() => onReject(detail)} disabled={busy}>
                Rad
              </Button>
              <Button onClick={() => void approve()} loading={busy}>
                Manzoor
              </Button>
            </>
          ) : null}
        </>
      }
    >
      {load.status === 'loading' ? <LoadingState label="Loading the entry…" rows={3} /> : null}
      {load.status === 'error' ? <ErrorState title="Couldn't load this entry" message={load.message} onRetry={() => setToken(value => value + 1)} /> : null}
      {detail ? <DetailBody detail={detail} showCost={showCost} /> : null}
      {error ? (
        <p role="alert" className="mt-3 rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}

function DetailBody({ detail, showCost }: { detail: WastageDetail; showCost: boolean }) {
  const chip = STATUS_CHIP[detail.status];
  const quantity =
    detail.kind === 'FOOD'
      ? `${detail.quantity} plate${detail.order_type ? ` · ${ORDER_TYPE_LABELS[detail.order_type]}` : ''}`
      : `${formatQuantity(detail.quantity).text} ${detail.pack_label ?? unitLabel(detail.item?.base_uom ?? '')}`;
  const costShown = showCost && detail.lines.some(line => line.cost !== undefined);
  return (
    <div className="flex flex-col gap-3 text-[13px]" data-testid="wastage-detail">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        <dt className="text-ink-muted">Status</dt>
        <dd>
          <Badge tone={chip.tone}>{chip.label}</Badge>
        </dd>
        <dt className="text-ink-muted">Qism</dt>
        <dd>{detail.kind ? KIND_LABELS[detail.kind] : '—'}</dd>
        <dt className="text-ink-muted">Cheez</dt>
        <dd className="font-semibold">{thingName(detail)}</dd>
        <dt className="text-ink-muted">Miqdar</dt>
        <dd>{quantity}</dd>
        <dt className="text-ink-muted">Jagah</dt>
        <dd>{detail.location?.name ?? detail.department_name ?? '—'}</dd>
        <dt className="text-ink-muted">Wajah</dt>
        <dd>{detail.reason ? REASON_LABELS[detail.reason] : '—'}</dd>
        {detail.note ? (
          <>
            <dt className="text-ink-muted">Note</dt>
            <dd dir="auto" className="whitespace-pre-wrap break-words">{detail.note}</dd>
          </>
        ) : null}
        <dt className="text-ink-muted">Likha</dt>
        <dd>
          {detail.recorded_by ? `${detail.recorded_by.name} (${roleLabel(detail.recorded_by.role)})` : '—'} · {formatDateTime(detail.at)}
        </dd>
        {detail.decided_by ? (
          <>
            <dt className="text-ink-muted">{detail.status === 'REJECTED' ? 'Rad kiya' : 'Manzoor kiya'}</dt>
            <dd>
              {detail.decided_by.name} ({roleLabel(detail.decided_by.role)}){detail.decided_at ? ` · ${formatDateTime(detail.decided_at)}` : ''}
            </dd>
          </>
        ) : null}
        {detail.decision_note ? (
          <>
            <dt className="text-ink-muted">Decision note</dt>
            <dd dir="auto" className="whitespace-pre-wrap break-words">{detail.decision_note}</dd>
          </>
        ) : null}
        {detail.recipe ? (
          <>
            <dt className="text-ink-muted">Recipe</dt>
            <dd>v{detail.recipe.version_no}</dd>
          </>
        ) : null}
      </dl>
      {detail.lines.length > 0 ? (
        <table className="w-full border-collapse" aria-label="Stock lines">
          <thead>
            <tr className="text-left text-[12px] text-ink-muted">
              <th className="border-b border-line py-1.5 pr-2 font-semibold">Item</th>
              <th className="border-b border-line py-1.5 pr-2 text-right font-semibold">Miqdar</th>
              {detail.lines.some(line => line.stock_now !== undefined) ? <th className="border-b border-line py-1.5 pr-2 text-right font-semibold">Stock abhi</th> : null}
              {costShown ? <th className="border-b border-line py-1.5 text-right font-semibold">Rs</th> : null}
            </tr>
          </thead>
          <tbody>
            {detail.lines.map(line => (
              <tr key={line.line_no} data-testid={`wastage-line-${line.line_no}`}>
                <td className="border-b border-line py-1.5 pr-2">
                  {line.item.name}
                  {line.covered_by_count ? (
                    <span className="block text-[12px] text-ink-muted">
                      Already in stock count {line.covered_by_count.count_number} — stock was not reduced again.
                    </span>
                  ) : null}
                </td>
                <td className="border-b border-line py-1.5 pr-2 text-right tabular-nums">
                  {formatQuantity(line.quantity_base).text} {unitLabel(line.item.base_uom)}
                </td>
                {detail.lines.some(entry => entry.stock_now !== undefined) ? (
                  <td className="border-b border-line py-1.5 pr-2 text-right tabular-nums">
                    {line.stock_now !== undefined ? `${formatQuantity(line.stock_now).text} ${unitLabel(line.item.base_uom)}` : '—'}
                  </td>
                ) : null}
                {costShown ? (
                  <td className="border-b border-line py-1.5 text-right tabular-nums">
                    {line.cost ? `${detail.value_is_estimate ? '≈ ' : ''}${formatRs(line.cost)}` : 'no rate'}
                    {detail.value_is_estimate ? null : <RateSourceNote source={line.rate_source} />}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {showCost && detail.value !== undefined ? (
        <p className="flex justify-between font-semibold" data-testid="wastage-detail-total">
          <span>Rs{detail.value_is_estimate ? ' (aaj ke rate)' : ''}</span>
          <span>
            {detail.value === null
              ? `${detail.unpriced_lines ?? 0} ${(detail.unpriced_lines ?? 0) === 1 ? 'line' : 'lines'} without rate`
              : `${detail.value_is_estimate ? '≈ ' : ''}${formatRs(detail.value)}`}
          </span>
        </p>
      ) : null}
      {costShown && detail.lines.some(line => line.cost === null) ? <NoRateNote stored={!detail.value_is_estimate} /> : null}
    </div>
  );
}
