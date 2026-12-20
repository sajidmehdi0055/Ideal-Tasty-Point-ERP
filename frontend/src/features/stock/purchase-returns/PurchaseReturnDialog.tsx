import { useEffect, useState } from 'react';
import { Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { packSizeLabel } from '../../purchasing/format';
import { codeSuffix, describeStockError } from '../format';
import { formatExactQuantity, parseQuantity } from '../quantity';
import { checkPositiveDecimal, formatGrNumber, formatPlainDate, formatRs, formatRsText, lineIndexFromMessage, multiplyQuantities, roundToPaisa } from '../receiving/helpers';
import { createPurchaseReturn, getPurchaseReturnDraft } from './api';
import {
  PURCHASE_RETURN_REASON_MAX,
  RETURN_REASON_CHIPS,
  type PurchaseReturnDraft,
  type PurchaseReturnDraftLine,
  type PurchaseReturnView,
} from './types';

/** "Rs 8,739.60", or "Supplier owes us Rs 1,200" below zero (D-12, O-13). */
export function balanceText(value: bigint): string {
  return value < 0n ? `Supplier owes us ${formatRs(-value)}` : formatRs(value);
}

export function balanceTextOf(text: string): string {
  const value = parseQuantity(text);
  return value === null ? text : balanceText(value);
}

type LoadState = { status: 'loading' } | { status: 'error'; message: string; noBill: boolean } | { status: 'live'; draft: PurchaseReturnDraft };
type Step = 'edit' | 'confirm' | { saved: PurchaseReturnView };

interface LineEntry {
  quantity: string;
  reason: string;
}
interface LineErrors {
  quantity?: string;
  reason?: string;
}

/** The typed quantity (millionths) when it is a usable number, else null. */
function typed(entry: LineEntry | undefined): bigint | null {
  if (!entry || !entry.quantity.trim()) return null;
  const result = checkPositiveDecimal(entry.quantity, '');
  return 'value' in result ? result.value : null;
}

/** Preview only: per-pack value (server) × typed packs, to the paisa. The saved return's figures replace it. */
function previewAmount(line: PurchaseReturnDraftLine, quantity: bigint): bigint {
  const perPack = parseQuantity(line.per_pack.return_value) ?? 0n;
  return roundToPaisa(multiplyQuantities(quantity, perPack));
}

function packLabel(line: PurchaseReturnDraftLine): string {
  return `${line.brand.name} · ${packSizeLabel(line.pack.pack_uom_name, line.pack.conversion_factor, line.item.base_uom)}`;
}

interface PurchaseReturnDialogProps {
  receiptId: string;
  onSaved: (saved: PurchaseReturnView) => void;
  onClose: () => void;
}

/**
 * Return goods to the supplier (Mahir 4.3 F-4, contract D-8..D-12; PKQ-141..145).
 * Against one saved receipt with a 4.2 bill; part of a line allowed, at most
 * received − already returned. Goods leave the receipt's location today. The
 * value per pack (rate − discount share + tax share; charges not refunded)
 * comes from the server; the amounts shown while typing are a preview and the
 * saved figures replace them. Owner / Manager only (`purchase.return`).
 */
export function PurchaseReturnDialog({ receiptId, onSaved, onClose }: PurchaseReturnDialogProps) {
  const can = useCan();
  const showCost = can('item.cost.view');
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [retry, setRetry] = useState(0);
  const [entries, setEntries] = useState<Record<string, LineEntry>>({});
  const [lineErrors, setLineErrors] = useState<Record<string, LineErrors>>({});
  const [formError, setFormError] = useState<string>();
  const [focus, setFocus] = useState<string>();
  const [step, setStep] = useState<Step>('edit');
  const [submitting, setSubmitting] = useState(false);
  const [idempotencyKey] = useState(newIdempotencyKey);

  useEffect(() => {
    let ignore = false;
    getPurchaseReturnDraft(receiptId)
      .then(draft => {
        if (!ignore) setLoad({ status: 'live', draft });
      })
      .catch((error: unknown) => {
        if (ignore) return;
        const noBill = error instanceof ApiError && error.code === 'RECEIPT_HAS_NO_BILL';
        setLoad({
          status: 'error',
          noBill,
          message: noBill
            ? 'This receipt was saved before purchase bills existed, so it has no bill figures and cannot be returned.'
            : error instanceof ApiError && error.status === 404
            ? 'This receipt no longer exists in your branch.'
            : describeStockError(error),
        });
      });
    return () => {
      ignore = true;
    };
  }, [receiptId, retry]);

  const draft = load.status === 'live' ? load.draft : null;
  const chosen = draft ? draft.lines.filter(line => typed(entries[line.goods_receipt_line_id]) !== null) : [];
  const total = draft ? chosen.reduce((sum, line) => sum + previewAmount(line, typed(entries[line.goods_receipt_line_id])!), 0n) : 0n;
  const dirty = Object.values(entries).some(entry => entry.quantity.trim() || entry.reason.trim());

  function update(lineId: string, patch: Partial<LineEntry>) {
    setEntries(current => ({ ...current, [lineId]: { quantity: '', reason: '', ...current[lineId], ...patch } }));
    setLineErrors(current => {
      const next = { ...current };
      delete next[lineId];
      return next;
    });
    setFocus(lineId);
    setFormError(undefined);
  }

  function validate(): boolean {
    if (!draft) return false;
    const errors: Record<string, LineErrors> = {};
    let any = false;
    for (const line of draft.lines) {
      const entry = entries[line.goods_receipt_line_id];
      if (!entry || (!entry.quantity.trim() && !entry.reason.trim())) continue;
      const errs: LineErrors = {};
      const quantity = checkPositiveDecimal(entry.quantity, 'Enter how much goes back, or clear the reason.');
      if ('error' in quantity) errs.quantity = quantity.error;
      else {
        any = true;
        const max = parseQuantity(line.returnable_pack_quantity) ?? 0n;
        if (quantity.value > max) errs.quantity = `At most ${formatExactQuantity(line.returnable_pack_quantity)} can go back.`;
      }
      const reason = entry.reason.trim();
      if (!reason) errs.reason = 'Enter a reason.';
      else if (reason.length > PURCHASE_RETURN_REASON_MAX) errs.reason = `Use at most ${PURCHASE_RETURN_REASON_MAX} characters.`;
      if (Object.keys(errs).length > 0) errors[line.goods_receipt_line_id] = errs;
    }
    setLineErrors(errors);
    if (!any && Object.keys(errors).length === 0) {
      setFormError('Enter a return quantity on at least one line.');
      return false;
    }
    return Object.keys(errors).length === 0;
  }

  function showServerError(error: unknown, sent: PurchaseReturnDraftLine[]) {
    setStep('edit');
    if (!(error instanceof ApiError)) {
      setFormError(describeStockError(error));
      return;
    }
    const suffix = codeSuffix(error);
    const details = error.details ?? {};
    const byLineId = typeof details.goods_receipt_line_id === 'string' ? details.goods_receipt_line_id : undefined;
    const index = lineIndexFromMessage(error.message);
    const line =
      (byLineId && sent.find(entry => entry.goods_receipt_line_id === byLineId)) ||
      (typeof details.item_id === 'string' && sent.find(entry => entry.item.id === details.item_id)) ||
      (index !== null ? sent[index] : undefined);
    const atLine = (field: keyof LineErrors, text: string) => {
      if (line) setLineErrors({ [line.goods_receipt_line_id]: { [field]: `${text} ${suffix}` } });
      else setFormError(`${text} ${suffix}`);
    };
    switch (error.code) {
      case 'INVALID_RETURN': {
        const reason = typeof details.reason === 'string' ? details.reason : '';
        if (reason === 'QUANTITY_OVER_RETURNABLE') {
          const returnable = typeof details.returnable === 'string' ? formatExactQuantity(details.returnable) : null;
          atLine('quantity', returnable ? `Only ${returnable} can go back now (another return was saved meanwhile).` : 'More than can still go back.');
        } else if (reason === 'QUANTITY_TOO_SMALL') atLine('quantity', 'Too small to return — it rounds to zero in the base unit.');
        else setFormError(`${error.message} ${suffix}`);
        return;
      }
      case 'PURCHASE_RETURN_STOCK_SHORT': {
        const balance = typeof details.balance === 'string' ? formatExactQuantity(details.balance) : null;
        const unit = line ? unitLabel(line.item.base_uom) : '';
        atLine(
          'quantity',
          `Not enough stock at ${draft?.receipt.location.name ?? 'the store'}${balance !== null ? ` — only ${balance} ${unit} there now` : ''}. A return cannot take the store below zero.`,
        );
        return;
      }
      case 'RECEIPT_HAS_NO_BILL':
        setFormError(`This receipt has no purchase bill, so it cannot be returned. ${suffix}`);
        return;
      case 'IDEMPOTENCY_KEY_REUSED':
        setFormError(`This form already saved a return with other details. Close it and check the returns list before saving again. ${suffix}`);
        return;
      case 'GOODS_RECEIPT_NOT_FOUND':
        setFormError(`This receipt no longer exists in your branch. ${suffix}`);
        return;
    }
    if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      const mapped: Record<string, LineErrors> = {};
      for (const issue of error.issues) {
        const [field, position, lineField] = issue.path;
        const target = field === 'lines' && typeof position === 'number' ? sent[position] : undefined;
        if (target) mapped[target.goods_receipt_line_id] = { ...mapped[target.goods_receipt_line_id], [lineField === 'reason' ? 'reason' : 'quantity']: issue.message };
        else setFormError(issue.message);
      }
      setLineErrors(mapped);
      return;
    }
    setFormError(describeStockError(error));
  }

  async function save() {
    if (!draft) return;
    const sent = chosen;
    setSubmitting(true);
    try {
      const saved = await createPurchaseReturn(
        {
          receipt_id: draft.receipt.id,
          lines: sent.map(line => ({
            goods_receipt_line_id: line.goods_receipt_line_id,
            pack_quantity: entries[line.goods_receipt_line_id]!.quantity.trim(),
            reason: entries[line.goods_receipt_line_id]!.reason.trim(),
          })),
        },
        idempotencyKey,
      );
      setSubmitting(false);
      setStep({ saved });
      onSaved(saved);
    } catch (error) {
      setSubmitting(false);
      showServerError(error, sent);
    }
  }

  const savedReturn = typeof step === 'object' ? step.saved : null;
  let body;
  if (load.status === 'loading') body = <LoadingState label="Loading the receipt…" rows={3} />;
  else if (load.status === 'error') {
    body = load.noBill ? (
      <p role="alert" className="flex items-start gap-2 rounded-control bg-warning-50 px-3 py-2 text-[13px] font-medium text-warning-700">
        <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
        {load.message}
      </p>
    ) : (
      <ErrorState title="Couldn't load the receipt" message={load.message} onRetry={() => { setLoad({ status: 'loading' }); setRetry(token => token + 1); }} />
    );
  } else if (savedReturn) body = <SavedReturn saved={savedReturn} />;
  else body = (
    <ReturnForm
      draft={load.draft}
      entries={entries}
      lineErrors={lineErrors}
      formError={formError}
      focus={focus}
      total={total}
      chosenCount={chosen.length}
      confirming={step === 'confirm'}
      showCost={showCost}
      disabled={submitting || step === 'confirm'}
      onUpdate={update}
      onFocus={setFocus}
    />
  );

  let footer;
  if (savedReturn || load.status !== 'live') {
    footer = (
      <Button variant="secondary" onClick={onClose}>
        Close
      </Button>
    );
  } else if (step === 'confirm') {
    footer = (
      <>
        <Button variant="secondary" onClick={() => setStep('edit')} disabled={submitting}>
          Back
        </Button>
        <Button variant="danger" onClick={() => void save()} loading={submitting} className="font-semibold">
          Confirm return
        </Button>
      </>
    );
  } else {
    footer = ({ requestClose }: { requestClose: () => void }) => (
      <>
        <Button variant="secondary" onClick={requestClose}>
          Cancel
        </Button>
        <Button onClick={() => validate() && setStep('confirm')} className="font-semibold">
          Save return
        </Button>
      </>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={savedReturn ? `Return ${savedReturn.return_number} saved` : 'Purchase return'}
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty && !savedReturn}
      footer={footer}
    >
      {body}
    </Modal>
  );
}

interface ReturnFormProps {
  draft: PurchaseReturnDraft;
  entries: Record<string, LineEntry>;
  lineErrors: Record<string, LineErrors>;
  formError: string | undefined;
  focus: string | undefined;
  total: bigint;
  chosenCount: number;
  confirming: boolean;
  showCost: boolean;
  disabled: boolean;
  onUpdate: (lineId: string, patch: Partial<LineEntry>) => void;
  onFocus: (lineId: string) => void;
}

function ReturnForm({ draft, entries, lineErrors, formError, focus, total, chosenCount, confirming, showCost, disabled, onUpdate, onFocus }: ReturnFormProps) {
  const { receipt } = draft;
  const breakdown = draft.lines.find(line => line.goods_receipt_line_id === focus) ?? draft.lines[0];
  const balanceBefore = parseQuantity(receipt.net_balance) ?? 0n;
  const info = (label: string, value: string) => (
    <>
      <dt className="text-ink-muted">{label}</dt>
      <dd className="text-[13px] font-medium text-ink">{value}</dd>
    </>
  );
  return (
    <div className="flex flex-col gap-4">
      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
          <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {formError}
        </p>
      ) : null}
      <dl className="grid grid-cols-[150px_1fr] gap-x-2 gap-y-1.5 rounded-control bg-canvas-sunken px-3.5 py-3 text-xs leading-[normal]">
        {info(
          'Receipt / bill',
          `${formatGrNumber(receipt.gr_number)} · ${formatPlainDate(receipt.receipt_date)}${receipt.supplier_bill_no ? ` · bill ${receipt.supplier_bill_no}` : ''} · ${formatRsText(receipt.bill_total)}`,
        )}
        {info('Supplier', receipt.supplier.name)}
        {info('Goods leave from', receipt.location.name)}
        {info('Return date', 'Today')}
      </dl>

      <div className="overflow-x-auto rounded-control border border-line">
        <table className="w-full min-w-[600px] text-left text-xs">
          <caption className="sr-only">Lines that can go back</caption>
          <thead className="bg-canvas-sunken text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
            <tr>
              <th scope="col" className="px-3 py-2">Item · pack</th>
              <th scope="col" className="px-2 py-2 text-right">Received</th>
              <th scope="col" className="px-2 py-2 text-right">Returned before</th>
              <th scope="col" className="px-2 py-2 text-right">Return qty</th>
              <th scope="col" className="px-2 py-2 text-right">Value / pack</th>
              <th scope="col" className="px-2 py-2 text-right">Amount (preview)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {draft.lines.map(line => {
              const id = line.goods_receipt_line_id;
              const entry = entries[id];
              const errors = lineErrors[id];
              const quantity = typed(entry);
              const returnable = parseQuantity(line.returnable_pack_quantity) ?? 0n;
              const none = returnable <= 0n;
              const factor = parseQuantity(line.pack.conversion_factor) ?? 0n;
              const stockAfter = quantity === null ? null : (parseQuantity(line.location_balance_base) ?? 0n) - multiplyQuantities(quantity, factor);
              const base = unitLabel(line.item.base_uom);
              return (
                <tr key={id} className="align-top" onFocus={() => onFocus(id)}>
                  <td className="max-w-0 px-3 py-2">
                    <span className="block truncate text-[13px] font-semibold text-ink">{line.item.item_name}</span>
                    <span className="block truncate text-ink-muted">{packLabel(line)}</span>
                    {!none ? (
                      <div className="mt-1.5 flex flex-col gap-1">
                        <input
                          aria-label={`Reason for ${line.item.item_name}`}
                          placeholder="Reason (required)"
                          value={entry?.reason ?? ''}
                          maxLength={PURCHASE_RETURN_REASON_MAX}
                          disabled={disabled}
                          aria-invalid={errors?.reason ? true : undefined}
                          onChange={event => onUpdate(id, { reason: event.target.value })}
                          className={`h-8 w-full rounded-control border bg-canvas px-2 text-[12.5px] text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                            errors?.reason ? 'border-danger-600' : 'border-line-strong'
                          }`}
                        />
                        <div className="flex flex-wrap gap-1" role="group" aria-label={`Quick reasons for ${line.item.item_name}`}>
                          {RETURN_REASON_CHIPS.map(chip => (
                            <button
                              key={chip}
                              type="button"
                              disabled={disabled}
                              onClick={() => onUpdate(id, { reason: chip })}
                              className="rounded-full border border-line px-2 py-0.5 text-[11px] font-medium text-ink-secondary hover:bg-canvas-hover disabled:opacity-50"
                            >
                              {chip}
                            </button>
                          ))}
                        </div>
                        {errors?.reason ? (
                          <span role="alert" className="text-[11px] font-medium text-danger-600">
                            {errors.reason}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-ink">
                    {formatQuantity(line.pack_quantity).text} {line.pack.pack_uom_name}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-ink-secondary">{formatQuantity(line.returned_pack_quantity).text}</td>
                  <td className="w-[120px] px-2 py-2">
                    {none ? (
                      <span className="block text-right text-ink-muted">All returned</span>
                    ) : (
                      <>
                        <input
                          aria-label={`Return quantity of ${line.item.item_name} (${line.pack.pack_uom_name})`}
                          inputMode="decimal"
                          autoComplete="off"
                          value={entry?.quantity ?? ''}
                          disabled={disabled}
                          aria-invalid={errors?.quantity ? true : undefined}
                          onChange={event => onUpdate(id, { quantity: event.target.value })}
                          className={`h-8 w-full rounded-control border bg-canvas px-2 text-right text-[13px] tabular-nums text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                            errors?.quantity ? 'border-danger-600' : 'border-line-strong'
                          }`}
                        />
                        <span className="mt-0.5 block text-right text-[11px] text-ink-muted">at most {formatExactQuantity(line.returnable_pack_quantity)}</span>
                        {errors?.quantity ? (
                          <span role="alert" className="mt-0.5 block text-[11px] font-medium text-danger-600">
                            {errors.quantity}
                          </span>
                        ) : stockAfter !== null && stockAfter < 0n ? (
                          <span role="alert" className="mt-0.5 block text-[11px] font-medium text-warning-700">
                            Only {formatExactQuantity(line.location_balance_base)} {base} at {receipt.location.name} — the store cannot go below zero.
                          </span>
                        ) : null}
                      </>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-ink">{formatRsText(line.per_pack.return_value)}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums font-semibold text-ink">
                    {quantity === null ? '—' : formatRs(previewAmount(line, quantity))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-right text-[13px] text-ink-secondary">
        Return value (preview): <span className="text-[15px] font-extrabold tabular-nums text-ink">{formatRs(total)}</span>
      </p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {breakdown ? (
          <section aria-label="How the value is made" className="rounded-control border border-line px-3.5 py-3 text-xs">
            <h3 className="mb-1.5 font-semibold text-ink">
              Value of 1 {breakdown.pack.pack_uom_name} · {breakdown.item.item_name}
            </h3>
            <dl className="flex flex-col gap-1">
              <Row label="Supplier rate" value={formatRsText(breakdown.per_pack.rate)} />
              <Row label="− Bill discount share" value={`− ${formatRsText(breakdown.per_pack.discount)}`} />
              <Row label="+ Tax share" value={`+ ${formatRsText(breakdown.per_pack.tax)}`} />
              <Row label={`Charges share (${formatRsText(breakdown.per_pack.charges_not_refunded)}): not refunded`} value="Rs 0" muted />
              <div className="border-t border-line pt-1">
                <Row label="Return value" value={formatRsText(breakdown.per_pack.return_value)} strong />
              </div>
            </dl>
            {showCost && breakdown.landed_unit_cost ? (
              <p className="mt-1.5 text-[11px] text-ink-muted">
                Goods leave stock at the cost they came in at: {formatRsText(breakdown.landed_unit_cost)} / {unitLabel(breakdown.item.base_uom)}.
              </p>
            ) : null}
          </section>
        ) : null}
        <section aria-label="Supplier balance" className="rounded-control border border-line px-3.5 py-3 text-xs">
          <h3 className="mb-1.5 font-semibold text-ink">Supplier balance on this bill</h3>
          <dl className="flex flex-col gap-1">
            <Row label="Bill total" value={formatRsText(receipt.bill_total)} />
            <Row label="Paid" value={formatRsText(receipt.amount_paid)} />
            <Row label="Balance now" value={balanceTextOf(receipt.net_balance)} />
            <Row label="− This return (preview)" value={`− ${formatRs(total)}`} />
            <div className="border-t border-line pt-1">
              <Row label="Balance after" value={balanceText(balanceBefore - total)} strong />
            </div>
          </dl>
          <p className="mt-1.5 text-[11px] text-ink-muted">Cash the supplier hands back is recorded later as Cash in, not here.</p>
        </section>
      </div>

      {confirming ? (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-warning-50 px-3 py-2 text-[13px] font-medium text-warning-700">
          <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          Return {chosenCount} {chosenCount === 1 ? 'line' : 'lines'} worth about {formatRs(total)} to {receipt.supplier.name}? The goods leave{' '}
          {receipt.location.name} now. A saved return cannot be edited or deleted.
        </p>
      ) : (
        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          The value is read from the saved bill line, not worked out again. Amounts here are a preview; the saved return shows the final figures.
        </p>
      )}
    </div>
  );
}

function Row({ label, value, strong = false, muted = false }: { label: string; value: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={muted ? 'text-ink-muted' : 'text-ink-secondary'}>{label}</dt>
      <dd className={`tabular-nums ${strong ? 'text-[13.5px] font-extrabold text-ink' : muted ? 'text-ink-muted' : 'font-medium text-ink'}`}>{value}</dd>
    </div>
  );
}

/** The saved return's own figures (they replace the preview). */
function SavedReturn({ saved }: { saved: PurchaseReturnView }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-ink-secondary">
        {saved.supplier.name} · {formatGrNumber(saved.receipt.gr_number)} · {formatPlainDate(saved.return_date)} · goods left {saved.location.name}
      </p>
      <div className="overflow-x-auto rounded-control border border-line">
        <table className="w-full text-left text-xs">
          <caption className="sr-only">Returned lines</caption>
          <thead className="bg-canvas-sunken text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
            <tr>
              <th scope="col" className="px-3 py-2">Item</th>
              <th scope="col" className="px-2 py-2 text-right">Qty</th>
              <th scope="col" className="px-2 py-2 text-right">Value</th>
              <th scope="col" className="px-3 py-2">Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {saved.lines.map(line => (
              <tr key={line.goods_receipt_line_id}>
                <td className="px-3 py-2 font-semibold text-ink">{line.item.item_name}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                  {formatQuantity(line.pack_quantity).text} {line.pack?.pack_uom_name ?? ''}
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{formatRsText(line.return_value)}</td>
                <td className="px-3 py-2 text-ink-secondary">{line.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="flex flex-col gap-1 rounded-control bg-canvas-sunken px-3.5 py-3 text-xs">
        <Row label="Goods" value={formatRsText(saved.goods_amount)} />
        <Row label="− Discount" value={`− ${formatRsText(saved.discount_amount)}`} />
        <Row label="+ Tax" value={`+ ${formatRsText(saved.tax_amount)}`} />
        <Row label="Return value" value={formatRsText(saved.return_value)} strong />
        <Row label="Bill balance after" value={balanceTextOf(saved.bill_net_balance_after)} strong />
      </dl>
    </div>
  );
}
