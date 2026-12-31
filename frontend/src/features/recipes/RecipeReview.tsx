import { useEffect, useState } from 'react';
import { Badge, Button, Modal } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { formatDateTime, formatQuantity } from '../../lib/format';
import { NoRateNote } from '../stock/components/RateNotes';
import { parseQuantity } from '../stock/quantity';
import { decideRecipeChange, getRecipeReview, listItemPacks, withdrawRecipeChange, type NotificationLink } from './api';
import { costText, DECISION_NOTE_MAX, quantityLabel } from './lines';
import { alreadyDecidedText, describeRecipeError, roleLabel, STATUS_LABELS, STATUS_TONES, targetTitle } from './messages';
import { cleanFreeText, freeTextError } from './text';
import type { OrderType } from '../pos/order-types';
import { normaliseOrderTypes, orderTypesText, sameOrderTypes } from './line-order-types';
import { OrderTypeChip } from './OrderTypePicker';
import type { BatchHeader, RecipeLine, RecipeLineDiff, RecipeReview, RecipeVersion, RecipeVersionSummary } from './types';
import { unitLabel } from '../../lib/format';
import { paisaOf } from '../pos/money';

/**
 * The review of one recipe version (docs/engineering/rcp-1-prd-0-contract.md
 * 12.4, 5.3, 10): always read fresh (`GET /api/inventory/recipe-versions/:id`,
 * costs at today's rates); two columns "In force" / "Proposed", added (green),
 * removed (red, struck), changed (amber); every base quantity is the stored
 * `quantity_base` of the version's line in its stored base unit, never
 * recomputed from a pack's current factor (re-check N-4); the proposer's note
 * as a plain text node with `dir="auto"` (RP-16); Approve / Reject with the
 * P1a headers when it was opened from a notification; Withdraw for the
 * proposer. Used by Recipe approvals, the editor (waiting banner, history
 * compare) and the notification page.
 */

type DiffKind = 'added' | 'removed' | 'changed' | 'same';

export function diffKind(row: RecipeLineDiff, lines?: { before?: RecipeLine | undefined; after?: RecipeLine | undefined }): DiffKind {
  if (row.before_base === null) return 'added';
  if (row.after_base === null) return 'removed';
  if (row.before_base !== row.after_base || row.before_label !== row.after_label) return 'changed';
  if (orderTypesChange(row, lines)) return 'changed';
  if (wasteChange(row, lines)) return 'changed';
  return 'same';
}

/** "2" from "2.00"; null stays null. */
function wasteText(value: string | null | undefined): string {
  if (value === null || value === undefined) return '0';
  return formatQuantity(value).text;
}

/**
 * Mahir 5.3: the line's waste % before and after when they differ (from the
 * diff row's fields, else from the two versions' lines), or null.
 */
export function wasteChange(
  row: RecipeLineDiff,
  lines?: { before?: RecipeLine | undefined; after?: RecipeLine | undefined },
): { before: string; after: string } | null {
  if (row.before_base === null || row.after_base === null) return null;
  const before = row.before_waste_pct !== undefined ? row.before_waste_pct : lines?.before?.waste_pct;
  const after = row.after_waste_pct !== undefined ? row.after_waste_pct : lines?.after?.waste_pct;
  if ((before ?? null) === null && (after ?? null) === null) return null;
  const a = parseQuantity(before ?? '0') ?? 0n;
  const b = parseQuantity(after ?? '0') ?? 0n;
  return a === b ? null : { before: wasteText(before), after: wasteText(after) };
}

/**
 * Mahir 5.1: the line's order types before and after when they differ (from
 * the diff row's fields, else from the two versions' lines), or null.
 */
export function orderTypesChange(
  row: RecipeLineDiff,
  lines?: { before?: RecipeLine | undefined; after?: RecipeLine | undefined },
): { before: OrderType[] | null; after: OrderType[] | null } | null {
  if (row.before_base === null || row.after_base === null) return null;
  const before = row.before_order_types !== undefined ? row.before_order_types : lines?.before?.order_types;
  const after = row.after_order_types !== undefined ? row.after_order_types : lines?.after?.order_types;
  if (before === undefined && after === undefined) return null;
  if (sameOrderTypes(before, after)) return null;
  return { before: normaliseOrderTypes(before), after: normaliseOrderTypes(after) };
}

const KIND_CLASS: Record<DiffKind, string> = {
  added: 'bg-success-50 text-success-700',
  removed: 'bg-danger-50 text-danger-700',
  changed: 'bg-warning-50 text-warning-700',
  same: '',
};
const KIND_LABEL: Record<DiffKind, string> = { added: 'Added', removed: 'Removed', changed: 'Changed', same: '' };

/**
 * The line's text from its stored figures: "0.18 kg", "1 BOX of 10 pcs (10 pcs)"
 * or, when the pack's factor changed since, "1 block (10 pcs when proposed;
 * the pack is now 12)" (re-check N-4).
 */
export function lineText(line: RecipeLine, currentFactor: string | undefined): string {
  const base = quantityLabel(line.quantity_base, line.base_uom);
  if (!line.pack_variant_id) return base;
  const packed = `${formatQuantity(line.quantity).text} ${line.pack_label ?? 'pack'}`;
  if (currentFactor !== undefined && parseQuantity(currentFactor) !== parseQuantity(line.conversion_factor)) {
    return `${packed} (${base} when proposed; the pack is now ${formatQuantity(currentFactor).text})`;
  }
  return `${packed} (${base})`;
}

function Side({ line, fallback, factors }: { line: RecipeLine | undefined; fallback: string | null; factors: Map<string, string> }) {
  if (line) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {lineText(line, line.pack_variant_id ? factors.get(line.pack_variant_id) : undefined)}
        {line.waste_pct !== null && line.waste_pct !== undefined ? (
          <span className="text-[12px] text-ink-secondary">
            + {wasteText(line.waste_pct)}% waste = {quantityLabel(line.quantity_stock_base, line.base_uom)}
          </span>
        ) : line.order_types !== undefined ? (
          <OrderTypeChip types={line.order_types} />
        ) : null}
      </span>
    );
  }
  return <span className="text-ink-muted">{fallback ?? '—'}</span>;
}

export function RecipeDiffTable({ review, factors = new Map() }: { review: Pick<RecipeReview, 'diff' | 'version' | 'base'>; factors?: Map<string, string> }) {
  const { version, base, diff } = review;
  const after = new Map(version.lines.map(line => [line.item_id, line]));
  const before = new Map((base?.lines ?? []).map(line => [line.item_id, line]));
  if (diff.length === 0) {
    return <p className="text-[13px] text-ink-secondary">{version.uses_no_stock ? 'This version uses no stock.' : 'No lines.'}</p>;
  }
  return (
    <table className="w-full border-collapse text-[13px]" data-testid="recipe-diff">
      <thead>
        <tr className="border-b border-line text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">
          <th className="py-1.5 pr-3">Item</th>
          <th className="py-1.5 pr-3">{base ? `In force (v${base.version_no})` : 'In force'}</th>
          <th className="py-1.5 pr-3">Proposed (v{version.version_no})</th>
          <th className="py-1.5" />
        </tr>
      </thead>
      <tbody>
        {diff.map(row => {
          const sides = { before: before.get(row.item_id), after: after.get(row.item_id) };
          const kind = diffKind(row, sides);
          const typesChange = orderTypesChange(row, sides);
          const waste = wasteChange(row, sides);
          const quantityChanged = row.before_base !== row.after_base;
          return (
            <tr key={row.item_id} className={`border-b border-line ${KIND_CLASS[kind]}`} data-testid={`diff-${row.item_id}`} data-kind={kind}>
              <td className={`py-1.5 pr-3 font-semibold ${kind === 'removed' ? 'line-through' : ''}`}>{row.item_name}</td>
              <td className={`py-1.5 pr-3 tabular-nums ${kind === 'removed' ? 'line-through' : ''}`}>
                <Side line={before.get(row.item_id)} fallback={row.before_label} factors={factors} />
              </td>
              <td className="py-1.5 pr-3 tabular-nums">
                <Side line={after.get(row.item_id)} fallback={row.after_label} factors={factors} />
              </td>
              <td className="py-1.5 text-[12px] font-semibold">
                {kind === 'changed' && row.before_base && row.after_base && (quantityChanged || (!typesChange && !waste))
                  ? `${quantityLabel(row.before_base, row.base_uom).split(' ')[0]} → ${quantityLabel(row.after_base, row.base_uom)}`
                  : kind === 'changed' && (typesChange || waste)
                    ? null
                    : KIND_LABEL[kind]}
                {typesChange ? (
                  <span className="block" data-testid={`diff-order-types-${row.item_id}`}>
                    Order types: {orderTypesText(typesChange.before)} → {orderTypesText(typesChange.after)}
                  </span>
                ) : null}
                {waste ? (
                  <span className="block" data-testid={`diff-waste-${row.item_id}`}>
                    Waste: {waste.before}% → {waste.after}%
                  </span>
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** "Rs 300 → Rs 343.50 (+Rs 43.50 each)" at today's rates (only with purchase.view: `cost_total` present). */
export function CostCompare({ before, after }: { before: RecipeVersion | null; after: RecipeVersion }) {
  if (!after.cost_total) return null;
  const now = paisaOf(after.cost_total.known);
  const then = before?.cost_total ? paisaOf(before.cost_total.known) : null;
  const delta = then === null ? null : now - then;
  const missing = after.cost_total.lines_without_price;
  return (
    <>
      <p className="text-[13px] text-ink" data-testid="cost-compare">
        Cost at today&apos;s prices: {then !== null ? `${costText(then)} → ` : ''}
        <strong>{costText(now)}</strong>
        {delta !== null && delta !== 0n ? ` (${delta > 0n ? '+' : '−'}${costText(delta > 0n ? delta : -delta)} each)` : ''}
        {missing > 0 ? ` · ${missing} ${missing === 1 ? 'line' : 'lines'} without price` : ''}
      </p>
      {missing > 0 ? <NoRateNote /> : null}
    </>
  );
}

/**
 * Mahir 5.3: the batch header of a version against the version it was based
 * on — output per batch, extra cost, instructions (changed rows amber).
 */
export function BatchHeaderCompare({ before, after }: { before: BatchHeader | null; after: BatchHeader }) {
  const output = (header: BatchHeader) => `${formatQuantity(header.output_quantity).text} ${unitLabel(header.output_uom)}`;
  const rows: { label: string; key: string; then: string | null; now: string }[] = [
    { label: 'Ek batch mein kitna banta hai', key: 'output', then: before ? output(before) : null, now: output(after) },
    { label: 'Extra cost (gas, mazdoori)', key: 'extra', then: before ? costText(paisaOf(before.extra_cost)) : null, now: costText(paisaOf(after.extra_cost)) },
    { label: 'Banane ka tareeqa', key: 'instructions', then: before ? before.instructions ?? '—' : null, now: after.instructions ?? '—' },
  ];
  return (
    <table className="w-full border-collapse text-[13px]" data-testid="batch-header-diff">
      <thead>
        <tr className="border-b border-line text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">
          <th className="py-1.5 pr-3">Batch</th>
          <th className="py-1.5 pr-3">In force</th>
          <th className="py-1.5 pr-3">Proposed</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => {
          const changed = row.then !== null && row.then !== row.now;
          return (
            <tr key={row.key} className={`border-b border-line align-top ${changed ? KIND_CLASS.changed : ''}`} data-testid={`batch-diff-${row.key}`} data-kind={changed ? 'changed' : 'same'}>
              <td className="py-1.5 pr-3 font-semibold">{row.label}</td>
              <td dir="auto" className="whitespace-pre-wrap py-1.5 pr-3">{row.then ?? '—'}</td>
              <td dir="auto" className="whitespace-pre-wrap py-1.5 pr-3">{row.now}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Mahir 5.3: "Unit cost at today's rates: Rs 85 / kg" (purchase.view only: `batch_cost` present). */
function BatchUnitCost({ version }: { version: RecipeVersion }) {
  if (!version.batch || !version.batch_cost) return null;
  const { total, unit_cost: unitCost } = version.batch_cost;
  return (
    <p className="text-[13px] text-ink" data-testid="batch-unit-cost">
      Batch at today&apos;s rates: {total !== null ? <strong>{costText(paisaOf(total))}</strong> : '—'}
      {unitCost !== null ? ` · unit cost ${costText(paisaOf(unitCost))} / ${unitLabel(version.batch.output_uom)}` : ' · unit cost not known (a line has no rate)'}
    </p>
  );
}

/** Current factors of the packs on the review's lines (best effort; needs pack_variant.view). */
function usePackFactors(review: RecipeReview | null): Map<string, string> {
  const can = useCan();
  const allowed = can('pack_variant.view');
  const [factors, setFactors] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!allowed || !review) return undefined;
    const items = [...new Set([...review.version.lines, ...(review.base?.lines ?? [])].filter(line => line.pack_variant_id).map(line => line.item_id))];
    if (items.length === 0) return undefined;
    let ignore = false;
    Promise.all(items.map(item => listItemPacks(item, false)))
      .then(lists => {
        if (!ignore) setFactors(new Map(lists.flat().map(pack => [pack.id, pack.conversion_factor])));
      })
      .catch(() => {
        // Only a note; the stored figures are shown either way.
      });
    return () => {
      ignore = true;
    };
  }, [allowed, review]);
  return factors;
}

type Outcome = { tone: 'success' | 'neutral' | 'danger'; text: string };

/**
 * The review read fresh, with its buttons. `notification` (opened from a
 * notification) adds the P1a headers to the decision.
 */
export function RecipeReviewPanel({
  versionId,
  notification,
  onChanged,
  intro,
}: {
  versionId: string;
  notification?: NotificationLink | undefined;
  onChanged?: ((review: RecipeReview) => void) | undefined;
  intro?: string | undefined;
}) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; review: RecipeReview }>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  useEffect(() => {
    let ignore = false;
    getRecipeReview(versionId).then(
      review => {
        if (!ignore) setState({ status: 'live', review });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeRecipeError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [versionId, token]);

  const review = state.status === 'live' ? state.review : null;
  const factors = usePackFactors(review);
  if (state.status === 'loading') return <p className="py-3 text-[13px] text-ink-muted">Reading the change…</p>;
  if (state.status === 'error')
    return (
      <div role="alert" className="flex items-center gap-3 py-3 text-[13px] text-danger-700">
        {state.message}
        <Button size="xs" variant="secondary" onClick={() => setToken(value => value + 1)}>
          Retry
        </Button>
      </div>
    );
  const { version, base, in_force: inForce, target } = state.review;
  const pending = version.status === 'PENDING';
  const noteError = freeTextError(note, 'Note', 1, DECISION_NOTE_MAX);

  async function act(run: () => Promise<RecipeReview>, success: string) {
    setBusy(true);
    try {
      const next = await run();
      setState({ status: 'live', review: next });
      setOutcome({ tone: 'success', text: success });
      setRejecting(false);
      onChanged?.(next);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ALREADY_DECIDED') {
        setOutcome({ tone: 'neutral', text: alreadyDecidedText(error.details?.version as RecipeVersionSummary | undefined) });
        setToken(value => value + 1);
      } else if (error instanceof ApiError && error.code === 'RECIPE_CHANGED') {
        setOutcome({ tone: 'danger', text: 'The recipe changed after this was proposed, so it can no longer be approved. Reject it, or ask for a new change.' });
      } else {
        setOutcome({ tone: 'danger', text: describeRecipeError(error) });
      }
    } finally {
      setBusy(false);
    }
  }

  const decide = (decision: 'APPROVE' | 'REJECT') => {
    const text = cleanFreeText(note);
    void act(
      () => decideRecipeChange(version.id, { decision, ...(decision === 'REJECT' && text ? { note: text } : {}) }, notification),
      decision === 'APPROVE' ? `Approved — v${version.version_no} is now in force` : 'Rejected — the recipe in force stays as it is',
    );
  };

  return (
    <div className="flex flex-col gap-3" data-testid="recipe-review">
      {intro && pending ? (
        <p role="note" className="rounded-control bg-canvas-muted px-3 py-2 text-[13px] text-ink-secondary">
          {intro}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[15px] font-bold text-ink">{targetTitle(target)}</span>
        {target.department_name ? <span className="text-[13px] text-ink-secondary">{target.department_name}</span> : null}
        <Badge tone={STATUS_TONES[version.status]} dot>
          v{version.version_no} · {STATUS_LABELS[version.status]}
        </Badge>
      </div>
      <p className="text-[13px] text-ink-secondary">
        v{version.version_no}
        {version.base_version_no ? ` ← v${version.base_version_no}` : ' (first recipe)'} · proposed by {version.proposed_by.name} ({roleLabel(version.proposed_by.role)}) ·{' '}
        {formatDateTime(version.proposed_at)}
        {version.decided_by && version.decided_at
          ? ` · ${version.status === 'WITHDRAWN' ? 'withdrawn' : version.status === 'REJECTED' ? 'rejected' : 'approved'} by ${version.decided_by.name} · ${formatDateTime(version.decided_at)}`
          : ''}
      </p>
      {version.change_note ? (
        <div className="rounded-control border border-line bg-canvas-muted px-3 py-2">
          <p className="text-[11.5px] font-semibold text-ink-muted">Reason for the change</p>
          {/* RP-16: the proposer's note is a plain text node, never HTML or Markdown. */}
          <p dir="auto" className="whitespace-pre-wrap text-[13.5px] text-ink" data-testid="change-note">
            {version.change_note}
          </p>
        </div>
      ) : null}
      {version.decision_note ? (
        <p dir="auto" className="text-[13px] text-ink-secondary" data-testid="decision-note">
          Decision note: {version.decision_note}
        </p>
      ) : null}
      {pending && inForce && base && inForce.id !== base.id ? (
        <p role="alert" className="rounded-control bg-warning-50 px-3 py-2 text-[13px] text-warning-700">
          The recipe in force is now v{inForce.version_no}, not v{base.version_no} this change was based on.
        </p>
      ) : null}
      {version.batch ? <BatchHeaderCompare before={base?.batch ?? null} after={version.batch} /> : null}
      <RecipeDiffTable review={state.review} factors={factors} />
      <CostCompare before={base} after={version} />
      <BatchUnitCost version={version} />
      {outcome ? (
        <p
          role="status"
          data-testid="review-outcome"
          className={`text-[13.5px] font-semibold ${outcome.tone === 'success' ? 'text-success-700' : outcome.tone === 'danger' ? 'text-danger-700' : 'text-ink-secondary'}`}
        >
          {outcome.text}
        </p>
      ) : null}
      {pending && state.review.can_decide ? (
        rejecting ? (
          <div className="flex flex-col gap-2 rounded-control border border-line p-3">
            <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
              Note (optional)
              <textarea
                data-autofocus
                dir="auto"
                rows={2}
                value={note}
                maxLength={DECISION_NOTE_MAX + 20}
                onChange={event => setNote(event.target.value)}
                className="rounded-control border border-line-strong px-3 py-2 text-[13.5px] font-normal text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
              />
            </label>
            {noteError ? <p className="text-[12.5px] font-medium text-danger-700">{noteError}</p> : null}
            <div className="flex gap-2">
              <Button variant="danger" onClick={() => decide('REJECT')} loading={busy} disabled={busy || noteError !== null}>
                Reject
              </Button>
              <Button variant="secondary" onClick={() => setRejecting(false)} disabled={busy}>
                Back
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => decide('APPROVE')} loading={busy} disabled={busy}>
              Approve
            </Button>
            <Button variant="secondary" onClick={() => setRejecting(true)} disabled={busy}>
              Reject
            </Button>
          </div>
        )
      ) : null}
      {pending && state.review.can_withdraw ? (
        <div>
          <Button variant="secondary" onClick={() => void act(() => withdrawRecipeChange(version.id), 'Withdrawn — the recipe in force stays as it is')} loading={busy} disabled={busy}>
            Withdraw my change
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function RecipeReviewDialog({
  versionId,
  notification,
  onClose,
  onChanged,
  title = 'Recipe change',
  intro,
}: {
  versionId: string;
  notification?: NotificationLink | undefined;
  onClose: () => void;
  onChanged?: ((review: RecipeReview) => void) | undefined;
  title?: string;
  intro?: string | undefined;
}) {
  return (
    <Modal open size="medium" title={title} onClose={onClose}>
      <RecipeReviewPanel versionId={versionId} notification={notification} onChanged={onChanged} intro={intro} />
    </Modal>
  );
}
