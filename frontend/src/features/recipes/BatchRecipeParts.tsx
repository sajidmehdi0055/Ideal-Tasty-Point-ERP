import type { ReactNode } from 'react';
import { Input } from '../../design-system/components';
import { paisaOf } from '../pos/money';
import { formatQuantity, unitLabel } from '../../lib/format';
import type { BatchForm } from './editor-model';
import { NoRateNote } from '../stock/components/RateNotes';
import { costText, INSTRUCTIONS_MAX, quantityLabel, unitCostPaisa, type CostTotal } from './lines';

/**
 * Mahir 5.3 batch recipe parts of the recipe editor
 * (docs/engineering/mahir-5.3-batch-recipe-contract.md 4; design "5.3 Batch
 * recipe"): the header card, the "batch" tag of a nested WIP line and the
 * "Batch ki qeemat" side card. Recipe group (5.2) and shelf life (5.6) rows
 * are added by their slices.
 */

/** A WIP item on a batch line stands for its own (batch-made) stock ("Recipe ke andar recipe"). */
export function BatchTag() {
  return (
    <span className="ml-1.5 inline-flex items-center rounded-full bg-info-50 px-1.5 py-px align-middle text-[10.5px] font-bold text-info-700" data-testid="batch-tag">
      batch
    </span>
  );
}

export function BatchHeaderCard({
  itemName,
  unit,
  value,
  onChange,
  errors,
  editable,
  disabled,
}: {
  itemName: string;
  unit: string;
  value: BatchForm;
  onChange: (patch: Partial<BatchForm>) => void;
  errors: { output?: string | undefined; extraCost?: string | undefined; instructions?: string | undefined };
  editable: boolean;
  disabled: boolean;
}) {
  return (
    <section aria-label="Batch" className="grid gap-4 rounded-card border border-line bg-canvas p-4 md:grid-cols-3" data-testid="batch-header">
      <div className="flex flex-col gap-1.5">
        <span className="text-[12.5px] font-semibold text-ink">Tayyar cheez (WIP item)</span>
        <span className="flex h-10 items-center rounded-control border border-line bg-canvas-muted px-3 text-[13px] font-semibold text-ink" data-testid="batch-item">
          {itemName}
        </span>
      </div>
      {editable ? (
        <>
          <div className="flex items-end gap-2">
            <Input
              label="Ek batch mein kitna banta hai"
              inputMode="decimal"
              autoComplete="off"
              value={value.output}
              onChange={event => onChange({ output: event.target.value })}
              error={errors.output}
              disabled={disabled}
              className="w-full text-right tabular-nums"
            />
            <span className={`pb-2.5 text-[13px] font-semibold text-ink-secondary ${errors.output ? 'self-center' : ''}`}>{unitLabel(unit)}</span>
          </div>
          <Input
            label="Extra cost (gas, mazdoori)"
            hint="Rs per batch"
            inputMode="decimal"
            autoComplete="off"
            value={value.extraCost}
            onChange={event => onChange({ extraCost: event.target.value })}
            error={errors.extraCost}
            disabled={disabled}
            className="text-right tabular-nums"
          />
          <label className="flex flex-col gap-1.5 text-[12.5px] font-semibold text-ink md:col-span-3">
            Banane ka tareeqa (instructions)
            <textarea
              dir="auto"
              rows={3}
              value={value.instructions}
              maxLength={INSTRUCTIONS_MAX + 20}
              onChange={event => onChange({ instructions: event.target.value })}
              disabled={disabled}
              aria-invalid={errors.instructions ? true : undefined}
              className={`rounded-control border px-3 py-2 text-[13.5px] font-normal text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${errors.instructions ? 'border-danger-600' : 'border-line-strong'}`}
            />
            {errors.instructions ? <span role="alert" className="font-medium text-danger-600">{errors.instructions}</span> : null}
          </label>
        </>
      ) : (
        <>
          <ReadOnly label="Ek batch mein kitna banta hai" testId="batch-output">
            {value.output ? `${formatQuantity(value.output).text} ${unitLabel(unit)}` : '—'}
          </ReadOnly>
          <ReadOnly label="Extra cost (gas, mazdoori)" testId="batch-extra">
            {costText(paisaOf(value.extraCost || '0'))}
          </ReadOnly>
          <ReadOnly label="Banane ka tareeqa (instructions)" testId="batch-instructions" wide>
            {value.instructions ? <span className="whitespace-pre-wrap" dir="auto">{value.instructions}</span> : <span className="text-ink-muted">—</span>}
          </ReadOnly>
        </>
      )}
    </section>
  );
}

function ReadOnly({ label, testId, wide = false, children }: { label: string; testId: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={`flex flex-col gap-1.5 ${wide ? 'md:col-span-3' : ''}`}>
      <span className="text-[12.5px] font-semibold text-ink">{label}</span>
      <span className="text-[13.5px] text-ink" data-testid={testId}>
        {children}
      </span>
    </div>
  );
}

/**
 * "Batch ki qeemat": ingredients (known), extra cost, total for the output
 * and unit cost. Ingredient, total and unit figures only with `purchase.view`
 * (RCP-1 5.5); the extra cost is recipe content. Total and unit cost only when
 * every line has a rate (contract 1.5).
 */
export function BatchCostCard({
  showCost,
  total,
  extraCost,
  output,
  unit,
}: {
  showCost: boolean;
  total: CostTotal;
  /** Paisa, null while the typed value is not an amount. */
  extraCost: bigint | null;
  /** Millionths, null while the typed value is not a quantity. */
  output: bigint | null;
  unit: string;
}) {
  const complete = total.withoutPrice === 0 && extraCost !== null;
  const sum = complete ? total.known + extraCost : null;
  const unitCost = sum !== null && output !== null ? unitCostPaisa(sum, output) : null;
  const outputText = output !== null ? quantityLabel(output, unit) : '—';
  return (
    <section aria-label="Batch ki qeemat" className="flex flex-col gap-2 rounded-card border border-line bg-canvas p-3 text-[13px]" data-testid="batch-cost">
      <h2 className="text-[14px] font-bold text-ink">Batch ki qeemat</h2>
      {showCost ? (
        <Row label="Ingredients" testId="batch-cost-ingredients">
          {costText(total.known)}
          {total.withoutPrice > 0 ? <span className="text-ink-muted"> known</span> : null}
        </Row>
      ) : null}
      <Row label="Extra cost" testId="batch-cost-extra">
        {extraCost !== null ? costText(extraCost) : '—'}
      </Row>
      {showCost ? (
        <>
          <Row label={`Kul (${outputText})`} testId="batch-cost-total" strong>
            {sum !== null ? costText(sum) : '—'}
          </Row>
          <Row label="Unit cost" testId="batch-cost-unit" strong>
            {unitCost !== null ? `${costText(unitCost)} / ${unitLabel(unit)}` : '—'}
          </Row>
          {total.withoutPrice > 0 ? (
            <p className="text-[12px] font-medium text-warning-700" data-testid="batch-cost-missing">
              {total.withoutPrice} {total.withoutPrice === 1 ? 'line' : 'lines'} without rate
            </p>
          ) : null}
          {total.withoutPrice > 0 ? <NoRateNote /> : null}
          <p className="text-[11.5px] text-ink-muted">
            Rate = aaj ka average rate (average na ho to default price). &quot;Stock se kam hoga&quot; = Qty + Waste %.
          </p>
        </>
      ) : (
        <p className="text-[12px] text-ink-muted">Ingredient rates and unit cost are shown to those who may see purchase prices.</p>
      )}
    </section>
  );
}

function Row({ label, testId, strong = false, children }: { label: string; testId: string; strong?: boolean; children: ReactNode }) {
  return (
    <p className={`flex justify-between gap-2 border-b border-line pb-1 ${strong ? 'font-semibold text-ink' : 'text-ink-secondary'}`}>
      <span>{label}</span>
      <span className="tabular-nums text-ink" data-testid={testId}>
        {children}
      </span>
    </p>
  );
}
