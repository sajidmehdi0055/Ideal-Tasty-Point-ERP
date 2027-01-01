import { useEffect, useMemo, useState } from 'react';
import { Button, Input, Modal, Select } from '../../../design-system/components';
import { CircleAlertIcon, TriangleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { useDebouncedValue } from '../../../lib/paging';
import { safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';
import { formatRs } from '../../pos/money';
import { RecipeItemPicker, type PickedItem } from '../../recipes/RecipeItemPicker';
import { cleanFreeText, freeTextError } from '../../recipes/text';
import { NoRateNote } from '../components/RateNotes';
import { parseQuantity, toDecimalString } from '../quantity';
import { usePackLookup } from '../receiving/pack-lookup';
import type { StockLocation } from '../types';
import { cancelProduction, createProduction, editProduction, finalizeProduction, getProductionPlan, listProductionItems } from './api';
import { currentOfConflict, describeProductionError, MODE_TEXT, PRODUCTION_TEXT } from './messages';
import {
  baseQuantity,
  checkQuantity,
  checkShare,
  goesBelowZero,
  MAX_LINES,
  MAX_OUTPUTS,
  NOTE_MAX,
  packFromSaved,
  quickSizes,
  scalePercent,
  shareSummary,
  shareText,
} from './model';
import type { CreateBody, EditBody, LineInput, OutputInput, PackOption, PlanLine, ProductionDetail, ProductionItem, ProductionMode, ProductionPlan, Qty } from './types';

export function Bi({ text, className = '' }: { text: readonly [string, string]; className?: string }) {
  return (
    <span className={className}>
      {text[1]} <span className="text-[0.85em] font-normal opacity-70">· {text[0]}</span>
    </span>
  );
}

const LOCATION_KEY = 'itp-production-location';
const PLAN_DELAY_MS = 300;
/** Finalize keys per draft revision, so a Retry after a remount sends the same key (contract 4: route `FINALIZE:<id>`). */
const finalizeKeys = new Map<string, string>();

interface OutputItem { id: string; code: string; name: string; base_uom: string }
interface OutputDraft { key: string; item: OutputItem | null; savedPack: PackOption | null; packId: string | null; quantity: string; share: string }
interface LineDraft {
  key: string;
  item: OutputItem | null;
  recipeLineNo: number | null;
  plannedBase: Qty | null;
  planPacks: PackOption[];
  savedPack: PackOption | null;
  packId: string | null;
  quantity: string;
  /** The person changed the actual: a new plan keeps it. */
  edited: boolean;
  stockNow?: Qty | undefined;
  lineCost?: string | null | undefined;
}

function errorOf(checked: { value: bigint } | { error: string }): string | null {
  return 'error' in checked ? checked.error : null;
}

function shareBody(text: string): { share_pct?: string } {
  const checked = checkShare(text);
  return 'value' in checked ? { share_pct: shareText(checked.value) } : {};
}

let counter = 0;
const nextKey = () => `k${(counter += 1)}`;

function emptyOutput(): OutputDraft {
  return { key: nextKey(), item: null, savedPack: null, packId: null, quantity: '', share: '' };
}

function plain(text: Qty): string {
  const value = parseQuantity(text);
  return value === null ? text : toDecimalString(value);
}

function initialOutputs(draft: ProductionDetail | null): OutputDraft[] {
  if (!draft) return [emptyOutput()];
  return draft.outputs.map(output => ({
    key: nextKey(),
    item: { id: output.item.id, code: output.item.code, name: output.item.name, base_uom: output.item.base_uom },
    savedPack:
      output.pack_variant_id && output.pack_label && output.quantity && output.quantity_base
        ? packFromSaved(output.pack_variant_id, output.pack_label, output.quantity, output.quantity_base)
        : null,
    packId: output.pack_variant_id,
    quantity: output.quantity ? plain(output.quantity) : '',
    share: draft.outputs.length > 1 && output.share_pct ? output.share_pct : '',
  }));
}

function initialLines(draft: ProductionDetail | null): LineDraft[] {
  if (!draft) return [];
  return draft.lines.map(line => ({
    key: nextKey(),
    item: { id: line.item.id, code: line.item.code, name: line.item.name, base_uom: line.item.base_uom },
    recipeLineNo: line.recipe_line_no,
    plannedBase: line.planned_quantity_base,
    planPacks: [],
    savedPack: line.pack_variant_id && line.pack_label ? packFromSaved(line.pack_variant_id, line.pack_label, line.quantity, line.quantity_base) : null,
    packId: line.pack_variant_id,
    quantity: plain(line.quantity),
    edited: line.planned_quantity_base === null || parseQuantity(line.quantity_base) !== parseQuantity(line.planned_quantity_base),
    stockNow: line.stock_now,
  }));
}

function lineFromPlan(planLine: PlanLine, old: LineDraft | undefined): LineDraft {
  const keep = old && old.edited && old.item?.id === planLine.item.id;
  return {
    key: old?.key ?? nextKey(),
    item: { id: planLine.item.id, code: planLine.item.code, name: planLine.item.name, base_uom: planLine.item.base_uom },
    recipeLineNo: planLine.recipe_line_no,
    plannedBase: planLine.planned_quantity_base,
    planPacks: planLine.packs,
    savedPack: keep ? old.savedPack : null,
    packId: keep ? old.packId : null,
    quantity: keep ? old.quantity : plain(planLine.planned_quantity_base),
    edited: Boolean(keep),
    stockNow: planLine.stock_now,
    lineCost: planLine.line_cost,
  };
}

export interface ProductionFormProps {
  /** null = a new production. */
  draft: ProductionDetail | null;
  /** Owner / Manager / Store Keeper: the active stores and kitchens. */
  locations: StockLocation[];
  /** A Kitchen login: its main kitchen (fixed; `location_id` is left out). */
  kitchen: { id: string; name: string } | null;
  onSaved: (detail: ProductionDetail, message?: string, tone?: 'success' | 'danger') => void;
  onConflict: (current: ProductionDetail) => void;
}

/**
 * The Production form (docs/engineering/mahir-5.4-production-contract.md 5; design
 * Production.dc.html): Jagah, mode Recipe se / Manual, "Kya bana" (RECIPE one
 * row; MANUAL 1 … 10 rows with "Kharcha %", total exactly 100, PKQ-121), the
 * kacha maal table (planned vs actual, "Stock abhi" red below zero for
 * `stock.view`, PKQ-122 — Finalize still allowed), Save draft / Finalize /
 * Cancel draft. The server plans, scales and costs; this form only previews.
 */
export function ProductionForm({ draft, locations, kitchen, onSaved, onConflict }: ProductionFormProps) {
  const can = useCan();
  const showStock = can('stock.view');
  const showCost = can('purchase.view');
  const packLookup = usePackLookup(can('pack_variant.view'));
  const fixed = draft !== null;
  const [locationId, setLocationId] = useState(() => {
    if (draft) return draft.location.id;
    if (kitchen) return kitchen.id;
    const stored = safeStorageGet(localStorage, LOCATION_KEY);
    return locations.find(entry => entry.id === stored)?.id ?? locations[0]?.id ?? '';
  });
  const [mode, setMode] = useState<ProductionMode>(draft?.mode ?? 'RECIPE');
  const [outputs, setOutputs] = useState<OutputDraft[]>(() => initialOutputs(draft));
  const [make, setMake] = useState(() => (draft?.make_quantity_base ? plain(draft.make_quantity_base) : ''));
  const [recipe, setRecipe] = useState<{ versionId: string; output: Qty } | null>(() =>
    draft?.recipe ? { versionId: draft.recipe.version_id, output: draft.recipe.output_quantity } : null,
  );
  const [lines, setLines] = useState<LineDraft[]>(() => initialLines(draft));
  const [note, setNote] = useState(draft?.note ?? '');
  const [items, setItems] = useState<{ key: string; list?: ProductionItem[]; error?: string } | null>(null);
  const [itemsToken, setItemsToken] = useState(0);
  const [plan, setPlan] = useState<{ key: string; error?: string } | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<{ text: string; retry: boolean }>();
  const [confirming, setConfirming] = useState<'finalize' | 'cancel' | null>(null);
  const [sent, setSent] = useState<{ key: string; body: string } | null>(null);

  const itemsKey = `${kitchen ? '' : locationId}:${mode}:${itemsToken}`;

  useEffect(() => {
    if (!kitchen && !locationId) return undefined;
    let ignore = false;
    listProductionItems(kitchen ? undefined : locationId, mode).then(
      list => {
        if (!ignore) setItems({ key: itemsKey, list });
      },
      (error: unknown) => {
        if (!ignore) setItems({ key: itemsKey, error: describeProductionError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [itemsKey, kitchen, locationId, mode]);
  const itemList = useMemo(() => (items?.key === itemsKey ? (items.list ?? []) : []), [items, itemsKey]);
  const itemsById = useMemo(() => new Map(itemList.map(entry => [entry.item_id, entry])), [itemList]);
  const chosen = outputs[0]?.item ? itemsById.get(outputs[0].item.id) : undefined;

  // RECIPE: the server's plan for "Kitna banana hai" (debounced). A draft keeps its recipe version (contract 8.6).
  const makeChecked = checkQuantity(make);
  const draftPlanKey = draft?.mode === 'RECIPE' && draft.make_quantity_base ? plain(draft.make_quantity_base) : null;
  const planKey =
    mode === 'RECIPE' && outputs[0]?.item && 'value' in makeChecked && make.trim() !== draftPlanKey
      ? JSON.stringify({ item_id: outputs[0].item.id, make_quantity: make.trim(), ...(kitchen ? {} : { location_id: locationId }) })
      : '';
  const settledPlanKey = useDebouncedValue(planKey, PLAN_DELAY_MS);
  useEffect(() => {
    if (!settledPlanKey) return undefined;
    let ignore = false;
    getProductionPlan(JSON.parse(settledPlanKey) as Parameters<typeof getProductionPlan>[0]).then(
      (answer: ProductionPlan) => {
        if (ignore) return;
        setPlan({ key: settledPlanKey });
        if (draft?.recipe && answer.version_id !== draft.recipe.version_id) return; // the draft's version stays; the server re-plans on save
        setRecipe({ versionId: answer.version_id, output: answer.output_quantity });
        setLines(current => {
          const byNo = new Map(current.filter(line => line.recipeLineNo !== null).map(line => [line.recipeLineNo, line]));
          return [...answer.lines.map(planLine => lineFromPlan(planLine, byNo.get(planLine.recipe_line_no))), ...current.filter(line => line.recipeLineNo === null)];
        });
      },
      (error: unknown) => {
        if (!ignore) setPlan({ key: settledPlanKey, error: describeProductionError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [settledPlanKey, draft]);
  const planLoading = planKey !== '' && plan?.key !== planKey;
  const planError = planKey !== '' && plan?.key === planKey ? plan.error : undefined;

  function changed() {
    setFormError(undefined);
  }

  function packsOfOutput(output: OutputDraft): PackOption[] {
    const listed = output.item ? (itemsById.get(output.item.id)?.packs ?? []) : [];
    return output.savedPack && !listed.some(pack => pack.id === output.savedPack!.id) ? [...listed, output.savedPack] : listed;
  }
  function packsOfLine(line: LineDraft): PackOption[] {
    let listed = line.planPacks;
    if (listed.length === 0 && line.item) {
      const unit = unitLabel(line.item.base_uom);
      listed = packLookup.activePacksFor({ id: line.item.id, active: true }).map(pack => ({ id: pack.id, label: packLookup.packLabel(pack.id, unit), conversion_factor: pack.conversion_factor }));
    }
    return line.savedPack && !listed.some(pack => pack.id === line.savedPack!.id) ? [...listed, line.savedPack] : listed;
  }

  // --- validation ---
  const outputIds = outputs.map(output => output.item?.id).filter((id): id is string => Boolean(id));
  const lineIds = lines.map(line => line.item?.id).filter((id): id is string => Boolean(id));
  const several = mode === 'MANUAL' && outputs.length > 1;
  const shares = shareSummary(outputs.map(output => output.share));
  const outputErrors = outputs.map((output, index) => ({
    item: output.item ? null : index === 0 && mode === 'RECIPE' ? 'Choose the prepared item.' : 'Choose the item.',
    quantity: output.quantity.trim() === '' ? null : errorOf(checkQuantity(output.quantity)),
    share: several && output.share.trim() !== '' ? errorOf(checkShare(output.share)) : null,
  }));
  const lineErrors = lines.map(line => {
    const checked = checkQuantity(line.quantity, { zero: true });
    return { item: line.item ? null : 'Choose the item.', quantity: 'error' in checked ? checked.error : null };
  });
  const noteError = freeTextError(note, 'Note', 1, NOTE_MAX);
  const sharesTypedWrong = several && shares.complete && !shares.ok;
  const draftErrors = [
    !kitchen && !locationId ? 'Choose the location (Jagah).' : null,
    mode === 'RECIPE' && 'error' in makeChecked ? `Kitna banana hai: ${makeChecked.error}` : null,
    mode === 'RECIPE' && !recipe ? 'Wait for the recipe plan.' : null,
    lines.length === 0 ? 'Add at least one input (kacha maal).' : null,
    lines.length > MAX_LINES ? `At most ${MAX_LINES} inputs.` : null,
    sharesTypedWrong ? 'Kul 100% hona zaroori.' : null,
    noteError,
    ...outputErrors.flatMap(entry => [entry.item, entry.quantity, entry.share]),
    ...lineErrors.flatMap(entry => [entry.item, entry.quantity]),
  ].filter((entry): entry is string => Boolean(entry));
  const usedLines = lines.filter(line => {
    const base = baseQuantity(line.quantity, null);
    return base !== null && base > 0n;
  });
  const finalizeReady =
    draftErrors.length === 0 &&
    outputs.every(output => output.quantity.trim() !== '') &&
    (!several || shares.ok) &&
    usedLines.length > 0;

  function outputsBody(): OutputInput[] {
    return outputs.map(output => ({
      item_id: output.item!.id,
      ...(output.packId ? { pack_variant_id: output.packId } : {}),
      quantity: output.quantity.trim() || null,
      ...(several && output.share.trim() ? shareBody(output.share) : {}),
    }));
  }
  function linesBody(): LineInput[] {
    return lines.map(line => ({
      item_id: line.item!.id,
      ...(line.packId ? { pack_variant_id: line.packId } : {}),
      quantity: plain(line.quantity.trim()),
      ...(line.recipeLineNo !== null ? { recipe_line_no: line.recipeLineNo } : {}),
    }));
  }
  function createBody(finalize: boolean): CreateBody {
    const text = cleanFreeText(note);
    return {
      ...(kitchen ? {} : { location_id: locationId }),
      mode,
      ...(mode === 'RECIPE' ? { recipe_version_id: recipe!.versionId, make_quantity: make.trim() } : {}),
      outputs: outputsBody(),
      ...(text ? { note: text } : {}),
      lines: linesBody(),
      ...(finalize ? { finalize: true } : {}),
    };
  }
  function editBody(revision: number): EditBody {
    const text = cleanFreeText(note);
    return { revision, ...(mode === 'RECIPE' ? { make_quantity: make.trim() } : {}), outputs: outputsBody(), note: text || null, lines: linesBody() };
  }
  const [savedEdit] = useState(() => (draft ? JSON.stringify(editBody(draft.revision)) : ''));
  const dirty = draft ? draftErrors.length > 0 || JSON.stringify(editBody(draft.revision)) !== savedEdit : true;

  function fail(error: unknown) {
    const current = currentOfConflict(error);
    if (current) {
      onConflict(current);
      return;
    }
    if (error instanceof ApiError && error.code === 'IDEMPOTENCY_CONFLICT') setSent(null);
    setFormError({ text: describeProductionError(error), retry: error instanceof ApiError && error.code === 'NETWORK_ERROR' });
  }

  async function saveDraft() {
    if (draftErrors.length > 0) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    setFormError(undefined);
    try {
      if (draft) {
        onSaved(dirty ? await editProduction(draft.id, editBody(draft.revision)) : draft, 'Draft saved.');
      } else {
        const body = createBody(false);
        const text = JSON.stringify(body);
        const key = sent && sent.body === text ? sent.key : newIdempotencyKey();
        setSent({ key, body: text });
        onSaved(await createProduction(body, key), 'Draft saved.');
      }
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  async function finalize() {
    setConfirming(null);
    if (!finalizeReady) return;
    setBusy(true);
    setFormError(undefined);
    let saved: ProductionDetail | null = null;
    try {
      if (draft) {
        const current = dirty ? await editProduction(draft.id, editBody(draft.revision)) : draft;
        if (current !== draft) saved = current;
        const slot = `${current.id}:${current.revision}`;
        const key = finalizeKeys.get(slot) ?? newIdempotencyKey();
        finalizeKeys.set(slot, key);
        onSaved(await finalizeProduction(current.id, current.revision, key), 'Production finalized.');
      } else {
        const body = createBody(true);
        const text = JSON.stringify(body);
        const key = sent && sent.body === text ? sent.key : newIdempotencyKey();
        setSent({ key, body: text });
        onSaved(await createProduction(body, key), 'Production finalized.');
      }
    } catch (error) {
      // The edit was saved but Finalize was refused: show the saved draft with the reason.
      if (saved && !currentOfConflict(error)) onSaved(saved, `Draft saved, but not finalized: ${describeProductionError(error)}`, 'danger');
      else fail(error);
    } finally {
      setBusy(false);
    }
  }

  async function cancelDraft() {
    setConfirming(null);
    if (!draft) return;
    setBusy(true);
    try {
      onSaved(await cancelProduction(draft.id, draft.revision), 'Draft cancelled.');
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  function chooseMode(next: ProductionMode) {
    if (fixed || next === mode) return;
    setMode(next);
    setOutputs([emptyOutput()]);
    setLines([]);
    setRecipe(null);
    setMake('');
    changed();
  }

  function setOutput(index: number, patch: Partial<OutputDraft>) {
    setOutputs(current => current.map((output, at) => (at === index ? { ...output, ...patch } : output)));
    changed();
  }

  function chooseOutputItem(index: number, itemId: string) {
    const entry = itemsById.get(itemId);
    const item = entry ? { id: entry.item_id, code: entry.code, name: entry.name, base_uom: entry.base_uom } : null;
    setOutput(index, { item, packId: null, savedPack: null });
    if (mode === 'RECIPE') {
      setLines(current => current.filter(line => line.recipeLineNo === null));
      setRecipe(entry?.recipe ? { versionId: entry.recipe.version_id, output: entry.recipe.output_quantity } : null);
    }
  }

  function setLine(key: string, patch: Partial<LineDraft>) {
    setLines(current => current.map(line => (line.key === key ? { ...line, ...patch } : line)));
    changed();
  }

  const err = (text: string | null | undefined) => (showErrors && text ? text : undefined);
  const short = showStock ? lines.filter(line => goesBelowZero(line.stockNow, baseQuantity(line.quantity, packsOfLine(line).find(pack => pack.id === line.packId) ?? null))) : [];
  const recipeOutput = recipe?.output ?? chosen?.recipe?.output_quantity ?? null;
  const sizes = mode === 'RECIPE' && recipeOutput ? quickSizes(recipeOutput, chosen?.recent_make ?? []) : [];
  const percent = recipeOutput && 'value' in makeChecked ? scalePercent(make.trim(), recipeOutput) : null;
  const firstItem = outputs[0]?.item ?? null;
  const placeName = draft?.location.name ?? kitchen?.name ?? locations.find(entry => entry.id === locationId)?.name ?? '';

  return (
    <section aria-label={draft ? `Production ${draft.batch_number}` : 'Nayi production'} className="flex min-w-0 flex-col gap-3.5">
      <div role="radiogroup" aria-label="Tareeqa" className="flex flex-wrap gap-1.5">
        {(['RECIPE', 'MANUAL'] as const).map(option => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={mode === option}
            onClick={() => chooseMode(option)}
            disabled={busy || (fixed && mode !== option)}
            className={`min-h-10 rounded-control border px-3.5 text-[13px] font-bold disabled:opacity-60 ${
              mode === option ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink-secondary hover:bg-canvas-hover'
            }`}
          >
            {MODE_TEXT[option].label}
          </button>
        ))}
      </div>
      <p className="rounded-control bg-canvas-muted px-3 py-2 text-[13px] text-ink-secondary">{MODE_TEXT[mode].help}</p>

      {/* Place · item · how much · output with its unit. "Kitna banana hai" holds only a number, so it gives its room to the output and its unit. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,1.3fr)]">
        {kitchen || fixed ? (
          <div className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-ink">{PRODUCTION_TEXT.location[1]} ({PRODUCTION_TEXT.location[0]})</span>
            <span className="flex h-10 items-center rounded-control border border-line bg-canvas-muted px-3 text-[13px] font-semibold text-ink" data-testid="location-fixed">
              {placeName}
            </span>
          </div>
        ) : (
          <Select
            label={`${PRODUCTION_TEXT.location[1]} (${PRODUCTION_TEXT.location[0]})`}
            value={locationId}
            placeholder={locations.length === 0 ? 'No store or kitchen you can use' : 'Choose…'}
            options={locations.map(entry => ({ value: entry.id, label: entry.name }))}
            onChange={event => {
              setLocationId(event.target.value);
              safeStorageSet(localStorage, LOCATION_KEY, event.target.value);
              changed();
            }}
            disabled={busy}
            error={err(!locationId ? 'Choose the location.' : null)}
          />
        )}
        {mode === 'RECIPE' ? (
          <>
            <ItemSelect
              label={PRODUCTION_TEXT.output[1]}
              value={outputs[0]!}
              list={itemList}
              exclude={lineIds}
              onChange={id => chooseOutputItem(0, id)}
              disabled={busy || fixed}
              error={err(outputErrors[0]?.item)}
            />
            <div className="flex flex-col gap-1">
              <Input
                label={PRODUCTION_TEXT.make[1]}
                inputMode="decimal"
                value={make}
                onChange={event => {
                  setMake(event.target.value);
                  changed();
                }}
                disabled={busy || !firstItem}
                error={err('error' in makeChecked ? makeChecked.error : null)}
                hint={firstItem ? unitLabel(firstItem.base_uom) : undefined}
              />
              {sizes.length > 0 || percent ? (
                <span className="flex flex-wrap items-center gap-1" data-testid="quick-sizes">
                  {sizes.map(size => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => {
                        setMake(size);
                        changed();
                      }}
                      disabled={busy}
                      className="rounded-full border border-line-strong px-2 py-0.5 text-[11.5px] font-semibold text-ink hover:bg-canvas-hover"
                    >
                      {formatQuantity(size).text} {unitLabel(firstItem?.base_uom ?? '')}
                    </button>
                  ))}
                  {percent && recipeOutput ? (
                    <span className="text-[11.5px] font-semibold text-action" data-testid="scale-text">
                      = recipe ({formatQuantity(recipeOutput).text} {unitLabel(firstItem?.base_uom ?? '')}) × {percent}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>
            <OutputQuantity
              label={PRODUCTION_TEXT.actualOutput[1]}
              output={outputs[0]!}
              packs={packsOfOutput(outputs[0]!)}
              onChange={patch => setOutput(0, patch)}
              disabled={busy || !firstItem}
              error={err(outputErrors[0]?.quantity)}
            />
          </>
        ) : null}
      </div>
      {items?.key === itemsKey && items.error ? (
        <p role="alert" className="text-[13px] text-danger-700">
          {items.error}{' '}
          <button type="button" className="font-semibold underline" onClick={() => setItemsToken(value => value + 1)}>
            Retry
          </button>
        </p>
      ) : null}
      {items?.key === itemsKey && items.list && items.list.length === 0 ? (
        <p className="text-[13px] text-ink-muted">{mode === 'RECIPE' ? 'No prepared (WIP) item has a batch recipe in force yet.' : 'No active raw or prepared item.'}</p>
      ) : null}

      {mode === 'MANUAL' ? (
        <fieldset className="flex flex-col gap-2 rounded-card border border-line p-3">
          <legend className="px-1 text-[14px] font-bold text-ink">
            <Bi text={PRODUCTION_TEXT.outputs} />
          </legend>
          {outputs.map((output, index) => (
            <div key={output.key} className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)_auto]" data-testid={`output-row-${index + 1}`}>
              <ItemSelect
                label={`${PRODUCTION_TEXT.outputs[1]} ${index + 1}`}
                value={output}
                list={itemList}
                exclude={[...outputIds.filter(id => id !== output.item?.id), ...lineIds]}
                onChange={id => chooseOutputItem(index, id)}
                disabled={busy || (fixed && index === 0)}
                error={err(outputErrors[index]?.item)}
              />
              <OutputQuantity
                label={`Miqdar ${index + 1}`}
                output={output}
                packs={packsOfOutput(output)}
                onChange={patch => setOutput(index, patch)}
                disabled={busy || !output.item}
                error={err(outputErrors[index]?.quantity)}
              />
              {several ? (
                <Input
                  label={`${PRODUCTION_TEXT.share[1]} ${index + 1}`}
                  inputMode="decimal"
                  value={output.share}
                  onChange={event => setOutput(index, { share: event.target.value })}
                  disabled={busy}
                  error={outputErrors[index]?.share ?? undefined}
                />
              ) : (
                <span />
              )}
              {index > 0 || (!fixed && outputs.length > 1) ? (
                <Button
                  size="sm"
                  variant="secondary"
                  className="mt-5"
                  aria-label={`Remove output ${index + 1}`}
                  onClick={() => {
                    setOutputs(current => current.filter((_, at) => at !== index));
                    changed();
                  }}
                  disabled={busy}
                >
                  ×
                </Button>
              ) : (
                <span />
              )}
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {outputs.length < MAX_OUTPUTS ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setOutputs(current => [...current, emptyOutput()]);
                  changed();
                }}
                disabled={busy}
              >
                {PRODUCTION_TEXT.addOutput[1]}
              </Button>
            ) : (
              <span />
            )}
            {several ? (
              <p role="status" className={`text-[13px] font-semibold ${shares.ok ? 'text-success-700' : 'text-danger-700'}`} data-testid="share-total">
                Kul: {shares.text}
                {shares.ok ? '' : ' · kul 100% hona zaroori'}
              </p>
            ) : null}
          </div>
        </fieldset>
      ) : null}

      <div className="flex flex-col gap-2">
        <h3 className="text-[14px] font-bold text-ink">
          <Bi text={PRODUCTION_TEXT.inputs} />
        </h3>
        {planLoading ? <p className="text-[13px] text-ink-muted">Loading the recipe plan…</p> : null}
        {planError ? (
          <p role="alert" className="text-[13px] text-danger-700">
            {planError}
          </p>
        ) : null}
        <div className="overflow-x-auto rounded-card border border-line">
          <table className="w-full min-w-[640px] border-collapse text-[13px]" aria-label="Kacha maal">
            <thead>
              <tr className="bg-canvas-muted text-left text-[12px] text-ink-muted">
                <th className="px-2 py-2 font-semibold">{PRODUCTION_TEXT.inputs[1]}</th>
                {mode === 'RECIPE' ? <th className="px-2 py-2 font-semibold">{PRODUCTION_TEXT.planned[1]}</th> : null}
                <th className="px-2 py-2 font-semibold">{PRODUCTION_TEXT.actual[1]}</th>
                {showStock ? <th className="px-2 py-2 font-semibold">{PRODUCTION_TEXT.stockNow[1]}</th> : null}
                {showCost && mode === 'RECIPE' ? <th className="px-2 py-2 text-right font-semibold">Rs (recipe)</th> : null}
                <th className="w-10 px-2 py-2" aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {lines.map((line, index) => {
                const packs = packsOfLine(line);
                const isShort = short.includes(line);
                return (
                  <tr key={line.key} className="border-t border-line align-top" data-testid={`line-${index + 1}`}>
                    <td className="px-2 py-1.5 font-semibold text-ink">
                      {line.recipeLineNo !== null && line.item ? (
                        line.item.name
                      ) : (
                        <RecipeItemPicker
                          label={`Kacha maal ${index + 1}`}
                          value={line.item ? { ...line.item, type: 'RAW_MATERIAL' } : null}
                          onChange={(next: PickedItem | null) => setLine(line.key, { item: next ? { id: next.id, code: next.code, name: next.name, base_uom: next.base_uom } : null, packId: null, savedPack: null, stockNow: undefined })}
                          excludeIds={[...outputIds, ...lineIds.filter(id => id !== line.item?.id)]}
                          disabled={busy}
                          error={err(lineErrors[index]?.item)}
                        />
                      )}
                    </td>
                    {mode === 'RECIPE' ? (
                      <td className="px-2 py-1.5 text-ink-secondary">{line.plannedBase && line.item ? `${formatQuantity(line.plannedBase).text} ${unitLabel(line.item.base_uom)}` : '—'}</td>
                    ) : null}
                    <td className="px-2 py-1.5">
                      <span className="flex gap-1">
                        <input
                          aria-label={`Asal laga ${line.item?.name ?? index + 1}`}
                          inputMode="decimal"
                          value={line.quantity}
                          onChange={event => setLine(line.key, { quantity: event.target.value, edited: true })}
                          disabled={busy}
                          aria-invalid={lineErrors[index]?.quantity ? true : undefined}
                          className={`h-8 w-24 rounded-control border px-2 text-[13px] ${lineErrors[index]?.quantity ? 'border-danger-600' : 'border-line-strong'}`}
                        />
                        <select
                          aria-label={`Unit ${line.item?.name ?? index + 1}`}
                          value={line.packId ?? ''}
                          onChange={event => setLine(line.key, { packId: event.target.value || null, edited: true })}
                          disabled={busy || !line.item}
                          className="h-8 max-w-40 rounded-control border border-line-strong bg-canvas px-1 text-[12.5px]"
                        >
                          <option value="">{line.item ? unitLabel(line.item.base_uom) : 'Unit'}</option>
                          {packs.map(pack => (
                            <option key={pack.id} value={pack.id}>
                              {pack.label}
                            </option>
                          ))}
                        </select>
                      </span>
                      {err(lineErrors[index]?.quantity) ? <span className="text-[12px] text-danger-700">{lineErrors[index]?.quantity}</span> : null}
                    </td>
                    {showStock ? (
                      <td className={`px-2 py-1.5 ${isShort ? 'font-semibold text-danger-700' : 'text-ink-secondary'}`} data-testid={`stock-now-${index + 1}`}>
                        {line.stockNow !== undefined && line.item ? `${formatQuantity(line.stockNow).text} ${unitLabel(line.item.base_uom)}` : '—'}
                        {isShort ? <span className="block text-[11.5px]">stock minus mein jayega</span> : null}
                      </td>
                    ) : null}
                    {showCost && mode === 'RECIPE' ? (
                      <td className="px-2 py-1.5 text-right tabular-nums text-ink-secondary">{line.lineCost === undefined ? '' : line.lineCost === null ? 'no rate' : formatRs(line.lineCost)}</td>
                    ) : null}
                    <td className="px-2 py-1.5">
                      {line.recipeLineNo === null ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={`Remove input ${index + 1}`}
                          onClick={() => {
                            setLines(current => current.filter(entry => entry.key !== line.key));
                            changed();
                          }}
                          disabled={busy}
                        >
                          ×
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
              {lines.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-2 py-4 text-center text-ink-muted">
                    {mode === 'RECIPE' ? 'Choose the prepared item and how much to make; the recipe fills this list.' : 'Add what was used with “+ cheez”.'}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {lines.length < MAX_LINES ? (
          <div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setLines(current => [...current, { key: nextKey(), item: null, recipeLineNo: null, plannedBase: null, planPacks: [], savedPack: null, packId: null, quantity: '', edited: true }]);
                changed();
              }}
              disabled={busy}
            >
              {PRODUCTION_TEXT.addInput[1]}
            </Button>
          </div>
        ) : null}
      </div>

      {showCost && mode === 'RECIPE' && lines.some(line => line.lineCost === null) ? <NoRateNote /> : null}

      <Input label={`${PRODUCTION_TEXT.note[1]}`} value={note} maxLength={NOTE_MAX + 20} dir="auto" onChange={event => { setNote(event.target.value); changed(); }} disabled={busy} error={noteError ?? undefined} />

      {short.length > 0 ? (
        <p role="status" className="flex items-start gap-1.5 rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700" data-testid="below-zero-warning">
          <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {short.length === 1 ? '1 cheez' : `${short.length} cheezon`} ka stock minus mein jayega. Finalize phir bhi ho sakta hai; raat ki ginti (stock count) isay theek karegi.
        </p>
      ) : null}

      {showErrors && draftErrors.length > 0 ? (
        <p role="alert" className="text-[13px] font-medium text-danger-700">
          {draftErrors[0]}
        </p>
      ) : null}
      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
          <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{formError.text}</span>
        </p>
      ) : null}

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <p className="text-[13px] leading-6 text-ink-secondary" data-testid="finalize-summary">
          <b className="text-ink">Finalize</b> par:{' '}
          {outputs
            .filter(output => output.item && output.quantity.trim())
            .map(output => {
              const pack = packsOfOutput(output).find(entry => entry.id === output.packId);
              return `${output.item!.name} +${formatQuantity(output.quantity.trim()).text} ${pack?.label ?? unitLabel(output.item!.base_uom)}`;
            })
            .join(', ') || '—'}
          ; upar wala kacha maal {placeName || 'is jagah'} se kam.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => void saveDraft()} loading={busy && confirming === null} disabled={busy}>
            {formError?.retry ? PRODUCTION_TEXT.retry[1] : PRODUCTION_TEXT.saveDraft[1]}
          </Button>
          <Button onClick={() => setConfirming('finalize')} disabled={busy || !finalizeReady}>
            {PRODUCTION_TEXT.finalize[1]}
          </Button>
          {draft ? (
            <Button variant="danger" onClick={() => setConfirming('cancel')} disabled={busy}>
              {PRODUCTION_TEXT.cancelDraft[1]}
            </Button>
          ) : null}
        </div>
      </div>

      {confirming ? (
        <Modal
          open
          size="small"
          title={confirming === 'finalize' ? 'Finalize production?' : 'Cancel this draft?'}
          onClose={() => setConfirming(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirming(null)}>
                Back
              </Button>
              {confirming === 'finalize' ? (
                <Button onClick={() => void finalize()}>{PRODUCTION_TEXT.finalize[1]}</Button>
              ) : (
                <Button variant="danger" onClick={() => void cancelDraft()}>
                  {PRODUCTION_TEXT.cancelDraft[1]}
                </Button>
              )}
            </>
          }
        >
          <p className="text-[13.5px] text-ink">
            {confirming === 'finalize'
              ? `Stock badal jayega: bani hui cheezen ${placeName} mein barhengi, istemal hua kacha maal wahan se kam hoga. Baad mein sirf reversal (wajah ke saath) se wapas hoga.`
              : 'Draft khatam ho jayega (record rahega, stock nahi badlega).'}
          </p>
        </Modal>
      ) : null}
    </section>
  );
}

function ItemSelect({
  label,
  value,
  list,
  exclude,
  onChange,
  disabled,
  error,
}: {
  label: string;
  value: OutputDraft;
  list: ProductionItem[];
  exclude: string[];
  onChange: (itemId: string) => void;
  disabled: boolean;
  error: string | undefined;
}) {
  const options = list.filter(entry => entry.item_id === value.item?.id || !exclude.includes(entry.item_id)).map(entry => ({ value: entry.item_id, label: `${entry.name} · ${entry.code}` }));
  if (value.item && !options.some(option => option.value === value.item!.id)) options.unshift({ value: value.item.id, label: `${value.item.name} · ${value.item.code}` });
  return <Select label={label} value={value.item?.id ?? ''} placeholder="Choose…" options={options} onChange={event => onChange(event.target.value)} disabled={disabled} error={error} />;
}

function OutputQuantity({
  label,
  output,
  packs,
  onChange,
  disabled,
  error,
}: {
  label: string;
  output: OutputDraft;
  packs: PackOption[];
  onChange: (patch: Partial<OutputDraft>) => void;
  disabled: boolean;
  error: string | undefined;
}) {
  const unit = output.item ? unitLabel(output.item.base_uom) : 'Unit';
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1.5">
      <Input label={label} inputMode="decimal" value={output.quantity} onChange={event => onChange({ quantity: event.target.value })} disabled={disabled} error={error} className="w-full" />
      <Select
        label={`${label} unit`}
        value={output.packId ?? ''}
        options={[{ value: '', label: unit }, ...packs.map(pack => ({ value: pack.id, label: pack.label }))]}
        onChange={event => onChange({ packId: event.target.value || null })}
        disabled={disabled}
        // Never squeezed by the quantity beside it: room for "kg", "LITER", "PCS" and the label on one line.
        className="min-w-28"
      />
    </div>
  );
}
