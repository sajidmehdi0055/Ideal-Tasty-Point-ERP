import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Button, ErrorState, LoadingState, NoAccessState, Select, useToast } from '../../design-system/components';
import { CircleAlertIcon, InfoIcon, PlusIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatDate, formatQuantity, unitLabel } from '../../lib/format';
import { newIdempotencyKey } from '../stock/receiving/idempotency';
import { useNotifications } from '../notifications/NotificationsProvider';
import { getRecipe, getRecipeRates, listItemPacks, saveRecipe, setRecipeGroup, type RecipeMode } from './api';
import { BatchCostCard, BatchHeaderCard, BatchTag } from './BatchRecipeParts';
import { CopyFromDialog } from './CopyFromDialog';
import {
  batchFormOf,
  buildBody,
  copiedBatchForm,
  copiedLines,
  isBlank,
  lineErrors as liveLineErrors,
  linesFromVersion,
  newLine,
  packChangeOf,
  previewBase,
  scaleBatchForm,
  scaleLines,
  type BatchForm,
  type EditorLine,
  type FormErrors,
  type LineErrors,
  type PackOption,
  type Rate,
} from './editor-model';
import {
  checkExtraCost,
  checkLineQuantity,
  costText,
  lineCostPaisa,
  MAX_RECIPE_LINES,
  packLabelOf,
  quantityLabel,
  rateText,
  stockBaseOf,
  storedBase,
  totalCost,
  totalText,
  CHANGE_NOTE_MAX,
} from './lines';
import { ageText, describeRecipeError, roleLabel, sinceText, targetTitle } from './messages';
import { RecipeHistory } from './RecipeHistory';
import { RecipeItemPicker } from './RecipeItemPicker';
import { OrderTypeCell, ReadyPreview } from './OrderTypePicker';
import { RecipeReviewDialog } from './RecipeReview';
import { groupChoiceOptions, groupLabel, useRecipeGroups } from './RecipeGroups';
import { ScaleDialog } from './ScaleDialog';
import type { RecipeDetail, RecipeGroupRef, RecipeLine } from './types';

/**
 * Recipe editor `/stock/recipes/:targetId` (docs/engineering/rcp-1-prd-0-contract.md
 * 12.2, 5.1 – 5.5): the version in force, the waiting change (read-only while
 * it waits, 3.9), the lines (stock item, unit = base unit or an active pack,
 * quantity, base preview, cost with `purchase.view`), "Copy from…", "This
 * item uses no stock", the reason for a change, Save / Send for approval from
 * `save_mode`, and the version history. Re-reads when a `recipe.change_*`
 * notification arrives (10).
 *
 * Mahir 5.3 (mahir-5.3-batch-recipe-contract.md 4): `mode="BATCH"` is the
 * batch recipe of a WIP item `/stock/batch-recipes/:itemId` — a header card
 * (output per batch, extra cost, instructions), waste % and "Stock se kam
 * hoga" per line, the "Batch ki qeemat" card; no order types, "Ready par kya
 * kam hoga" or "uses no stock".
 *
 * Mahir 5.2 (mahir-5.2-recipe-tools-contract.md 4), both modes: "Recipe
 * group" select in the header (saved at once, no version, no approval),
 * "Scale %" and "Copy from…" any recipe while editable.
 */
export function RecipeEditorPage({ mode = 'MENU' }: { mode?: RecipeMode }) {
  const can = useCan();
  if (!can('recipe.view')) {
    return (
      <NoAccessState
        title={mode === 'BATCH' ? "You don't have access to Batch recipes" : "You don't have access to Recipes"}
        who="an Owner or Manager"
        message={NO_PERMISSION_MESSAGE}
      />
    );
  }
  return <RecipeEditorScreen mode={mode} />;
}

/** `/stock/batch-recipes/:itemId` (Mahir 5.3). */
export function BatchRecipeEditorPage() {
  return <RecipeEditorPage mode="BATCH" />;
}

type Loaded = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; detail: RecipeDetail };

function RecipeEditorScreen({ mode }: { mode: RecipeMode }) {
  const params = useParams();
  const targetId = (mode === 'BATCH' ? params.itemId : params.targetId) ?? '';
  const batch = mode === 'BATCH';
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [tab, setTab] = useState<'recipe' | 'history'>('recipe');
  const [reviewing, setReviewing] = useState<string | null>(null);
  /** RECIPE_CHANGED: the user's lines (and, 5.3, batch header) kept aside to re-apply after the reload (12.2). */
  const [aside, setAside] = useState<KeptAside | null>(null);
  const [applyAside, setApplyAside] = useState<KeptAside | null>(null);

  useEffect(() => {
    let ignore = false;
    getRecipe(targetId, mode).then(
      detail => {
        if (!ignore) setLoaded({ status: 'live', detail });
      },
      (error: unknown) => {
        if (!ignore) setLoaded({ status: 'error', message: describeRecipeError(error, batch) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [targetId, token, mode, batch]);

  // 10: an open editor re-reads when a recipe.change_* notification arrives (decided, withdrawn, new waiting change).
  const live = useNotifications();
  const signal = useMemo(
    () => (live?.items ?? []).filter(item => item.event_type.startsWith('recipe.change_')).map(item => `${item.id}:${item.seq}`).join(','),
    [live?.items],
  );
  const [seen, setSeen] = useState(signal);
  if (seen !== signal) {
    setSeen(signal);
    setToken(value => value + 1);
  }

  if (loaded.status === 'loading') return <LoadingState label={batch ? 'Loading batch recipe…' : 'Loading recipe…'} rows={4} />;
  if (loaded.status === 'error')
    return <ErrorState title={batch ? "Couldn't load the batch recipe" : "Couldn't load the recipe"} message={loaded.message} onRetry={() => setToken(value => value + 1)} />;
  const { detail } = loaded;
  const { target, active, waiting } = detail;
  const reload = () => setToken(value => value + 1);

  return (
    <div className="flex max-w-[1240px] flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Link to={batch ? '/stock/batch-recipes' : '/stock/recipes'} className="text-[12.5px] font-semibold text-primary-700 hover:underline">
          {batch ? '← Batch recipes' : '← Recipes'}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-[20px] font-extrabold text-ink">{batch ? `${target.item_name} (batch)` : `${target.item_name} · ${target.name}`}</h1>
          {target.item_name_ur || (!batch && target.name_ur) ? (
            <span dir="rtl" lang="ur" className="text-[14px] text-ink-secondary">
              {(batch ? [target.item_name_ur] : [target.item_name_ur, target.name_ur]).filter(Boolean).join(' · ')}
            </span>
          ) : null}
          {active ? (
            <Badge tone="success" dot>
              {sinceText(active.version_no, active.effective_from, active.proposed_by.role)}
            </Badge>
          ) : (
            <Badge tone="danger" dot>
              No recipe yet
            </Badge>
          )}
          {!target.active ? <Badge tone="neutral">Switched off</Badge> : null}
        </div>
        <GroupSelect
          detail={detail}
          mode={mode}
          onSaved={group => setLoaded({ status: 'live', detail: { ...detail, group } })}
        />
        <p className="text-[13px] text-ink-secondary">
          {target.kind === 'SIZE'
            ? `Category: ${target.category_name ?? '—'} · Department: ${target.department_name ?? '—'}`
            : target.kind === 'BATCH'
              ? 'Batch recipe of a WIP item — what one batch uses from stock'
              : 'Add-on'}
        </p>
      </div>

      {waiting ? (
        <div role="status" data-testid="waiting-banner" className="flex flex-wrap items-center gap-3 rounded-control border-2 border-warning-600 bg-warning-50 px-3 py-2 text-[13.5px] text-warning-700">
          <span className="font-semibold">
            Change v{waiting.version_no} by {waiting.proposed_by.name} ({roleLabel(waiting.proposed_by.role)}), {ageText(waiting.proposed_at)} — waiting for the
            Owner.
          </span>
          {detail.can_decide ? (
            <Button size="sm" onClick={() => setReviewing(waiting.id)}>
              Review
            </Button>
          ) : detail.can_withdraw ? (
            <Button size="sm" variant="secondary" onClick={() => setReviewing(waiting.id)}>
              Withdraw
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => setReviewing(waiting.id)}>
              View
            </Button>
          )}
        </div>
      ) : null}

      {aside && !applyAside ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-control border border-line bg-canvas-muted px-3 py-2 text-[13px] text-ink">
          Your lines are kept aside. The recipe below is the current one.
          <Button size="sm" variant="secondary" onClick={() => setApplyAside(aside)} disabled={!detail.save_mode || waiting !== null}>
            Re-apply my lines
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAside(null)}>
            Discard them
          </Button>
        </div>
      ) : null}

      <div role="tablist" aria-label="Recipe" className="flex gap-1.5 border-b border-line">
        {(['recipe', 'history'] as const).map(id => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-3 py-2 text-[13.5px] font-semibold ${tab === id ? 'border-action text-ink' : 'border-transparent text-ink-secondary hover:text-ink'}`}
          >
            {id === 'recipe' ? 'Recipe' : 'History'}
          </button>
        ))}
      </div>

      {tab === 'recipe' ? (
        <RecipeForm
          key={`${active?.id ?? 'none'}:${waiting?.id ?? 'none'}:${applyAside ? 'aside' : ''}`}
          detail={detail}
          mode={mode}
          initial={applyAside}
          onSaved={next => {
            setAside(null);
            setApplyAside(null);
            setLoaded({ status: 'live', detail: next });
          }}
          onStale={kept => {
            setAside(kept);
            setApplyAside(null);
            reload();
          }}
          onPending={reload}
        />
      ) : (
        <RecipeHistory targetId={target.id} mode={mode} onOpen={setReviewing} />
      )}

      {reviewing ? (
        <RecipeReviewDialog
          versionId={reviewing}
          onClose={() => setReviewing(null)}
          onChanged={() => reload()}
          title={detail.can_decide ? 'Review the change' : 'Recipe version'}
        />
      ) : null}
    </div>
  );
}

interface RecipeFormProps {
  detail: RecipeDetail;
  mode: RecipeMode;
  initial: KeptAside | null;
  onSaved: (detail: RecipeDetail) => void;
  onStale: (kept: KeptAside) => void;
  onPending: () => void;
}

/** What a stale save keeps aside: the typed lines and, on a batch recipe, the typed header (output, extra cost, instructions). */
interface KeptAside {
  lines: EditorLine[];
  batch: BatchForm | null;
}

function RecipeForm({ detail, mode, initial, onSaved, onStale, onPending }: RecipeFormProps) {
  const isBatch = mode === 'BATCH';
  const can = useCan();
  const toast = useToast();
  const showCost = can('purchase.view');
  const { active, waiting } = detail;
  const editable = detail.save_mode !== null && waiting === null;
  const [lines, setLines] = useState<EditorLine[]>(() => {
    if (initial) return initial.lines;
    const saved = linesFromVersion(active?.lines ?? [], null, true);
    return editable && saved.length === 0 ? [newLine()] : saved;
  });
  const [usesNoStock, setUsesNoStock] = useState(false);
  /** Mahir 5.3: the batch header (output, extra cost, instructions); unused on menu recipes. */
  const [batchForm, setBatchForm] = useState<BatchForm>(() => initial?.batch ?? batchFormOf(active?.batch));
  const batchUnit = active?.batch?.output_uom ?? detail.target.name;
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<FormErrors>({});
  const [formError, setFormError] = useState<{ text: string; stale?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);
  const [scaling, setScaling] = useState(false);
  /** QA M3: the line whose item picker takes the focus (a row added with Enter). */
  const [focusKey, setFocusKey] = useState<string | null>(null);
  /** One Idempotency-Key per form; kept until success or until the body changes (8.1). */
  const attempt = useRef<{ key: string; body: string } | null>(null);

  // Packs of saved or copied lines (their stored factor and label) and the rates of saved lines.
  const [knownPacks, setKnownPacks] = useState<Map<string, { factor: string; label: string }>>(() => packsOfLines(active?.lines ?? []));
  const savedFactors = useMemo(() => new Map([...knownPacks].map(([id, pack]) => [id, pack.factor])), [knownPacks]);
  const [packs, setPacks] = useState<Map<string, PackOption[]>>(new Map());
  const [rates, setRates] = useState<Map<string, Rate>>(
    () =>
      new Map(
        (active?.lines ?? [])
          .filter(line => line.cost)
          .map(line => [line.item_id, { rate_per_base: line.cost?.rate_per_base ?? null, rate_date: line.cost?.rate_date ?? null, source: line.cost?.rate_source ?? null }]),
      ),
  );
  const requested = useRef<{ packs: Set<string>; rates: Set<string> }>({ packs: new Set(), rates: new Set() });

  // The units of each item on a line (active packs) and, with purchase.view, a rate for each item added in the editor.
  const itemIds = [...new Set(lines.map(line => line.item?.id).filter((value): value is string => Boolean(value)))].join(',');
  useEffect(() => {
    if (!editable && !showCost) return;
    const ids = itemIds ? itemIds.split(',') : [];
    for (const itemId of ids) {
      const line = lines.find(entry => entry.item?.id === itemId);
      if (editable && can('pack_variant.view') && !requested.current.packs.has(itemId)) {
        requested.current.packs.add(itemId);
        listItemPacks(itemId, true).then(
          list => setPacks(current => new Map(current).set(itemId, list.map(pack => ({ id: pack.id, label: packLabelOf(pack, line?.item?.base_uom ?? pack.base_uom), factor: pack.conversion_factor })))),
          () => requested.current.packs.delete(itemId),
        );
      }
    }
    if (showCost) {
      const missing = ids.filter(itemId => !rates.has(itemId) && !requested.current.rates.has(itemId));
      if (missing.length > 0) {
        missing.forEach(itemId => requested.current.rates.add(itemId));
        getRecipeRates(missing).then(
          list => setRates(current => {
            const next = new Map(current);
            for (const rate of list) next.set(rate.item_id, { rate_per_base: rate.rate_per_base, rate_date: rate.rate_date });
            return next;
          }),
          () => missing.forEach(itemId => requested.current.rates.delete(itemId)),
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemIds, editable, showCost]);

  const outputItemId = isBatch ? detail.target.id : undefined;
  const shownErrors: Record<string, LineErrors> = { ...liveLineErrors(lines, { includeEmpty: false, batch: isBatch, outputItemId }), ...(errors.lines ?? {}) };
  const filled = lines.filter(line => !isBlank(line));
  const baseVersionId = active?.id ?? null;

  function update(key: string, patch: Partial<EditorLine>) {
    // An edited line is the user's own: it no longer keeps its stored base quantity (QA M1).
    setLines(current => current.map(line => (line.key === key ? { ...line, ...patch, stored: undefined } : line)));
    setErrors(current => {
      if (!current.lines?.[key]) return current;
      const next = { ...current.lines };
      delete next[key];
      return { ...current, lines: next };
    });
    setFormError(null);
  }

  /** Mahir 5.1: the line's order types; the quantity stays as it was (an untouched pack line keeps its stored base, QA M1). */
  function setOrderTypes(key: string, orderTypes: EditorLine['orderTypes']) {
    setLines(current => current.map(line => (line.key === key ? { ...line, orderTypes } : line)));
    setErrors(current => {
      const lineErrs = current.lines?.[key];
      if (!lineErrs?.orderTypes) return current;
      const rest = { ...lineErrs };
      delete rest.orderTypes;
      return { ...current, lines: { ...current.lines, [key]: rest } };
    });
    setFormError(null);
  }

  /** Mahir 5.3: the line's waste %; the quantity stays as it was (an untouched pack line keeps its stored base, QA M1). */
  function updateWaste(key: string, waste: string) {
    setLines(current => current.map(line => (line.key === key ? { ...line, waste } : line)));
    setErrors(current => {
      const lineErrs = current.lines?.[key];
      if (!lineErrs?.waste) return current;
      const rest = { ...lineErrs };
      delete rest.waste;
      return { ...current, lines: { ...current.lines, [key]: rest } };
    });
    setFormError(null);
  }

  function addLine(focus = false) {
    if (lines.length >= MAX_RECIPE_LINES) return;
    const line = newLine();
    setLines(current => (current.length >= MAX_RECIPE_LINES ? current : [...current, line]));
    if (focus) setFocusKey(line.key);
  }

  function applyServerError(error: unknown) {
    const sentLines = filled;
    if (!(error instanceof ApiError)) {
      setFormError({ text: describeRecipeError(error) });
      return;
    }
    const lineIndex = typeof error.details?.line === 'number' ? error.details.line : null;
    switch (error.code) {
      case 'RECIPE_CHANGED':
        setFormError({ text: 'Someone changed this recipe meanwhile.', stale: true });
        return;
      case 'RECIPE_CHANGE_PENDING':
        toast.error({ title: 'A change of this recipe is already waiting for the Owner' });
        onPending();
        return;
      case 'RECIPE_UNCHANGED':
        setFormError({
          text: isBatch ? 'Nothing changed — the lines and the batch details are the same as the recipe in force.' : 'Nothing changed — the lines are the same as the recipe in force.',
        });
        return;
      case 'RECIPE_CYCLE': {
        const line = lineIndex === null ? undefined : sentLines[lineIndex];
        const text = `${line?.item?.name ?? 'This item'} uses ${detail.target.item_name} itself (directly or through its own batch recipe) — a recipe cannot contain itself.`;
        if (line) setErrors({ lines: { [line.key]: { item: text } } });
        else setFormError({ text: describeRecipeError(error, true) });
        return;
      }
      case 'CHANGE_NOTE_REQUIRED':
        setErrors({ note: 'Write the reason for the change (3 to 300 characters).' });
        return;
      case 'DUPLICATE_RECIPE_ITEM': {
        const indexes = Array.isArray(error.details?.lines) ? (error.details.lines as number[]) : [];
        const map: Record<string, LineErrors> = {};
        for (const index of indexes.slice(1)) {
          const line = sentLines[index];
          if (line) map[line.key] = { item: 'The same stock item is on another line — one line per item.' };
        }
        setErrors({ lines: map });
        return;
      }
      case 'ITEM_NOT_FOUND':
      case 'RECIPE_ITEM_INACTIVE':
      case 'RECIPE_PACK_INVALID': {
        const line = lineIndex === null ? undefined : sentLines[lineIndex];
        const text = describeRecipeError(error);
        if (line) setErrors({ lines: { [line.key]: error.code === 'RECIPE_PACK_INVALID' ? { unit: text } : { item: text } } });
        else setFormError({ text });
        return;
      }
    }
    if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      const map: Record<string, LineErrors> = {};
      const next: FormErrors = {};
      for (const issue of error.issues) {
        const [field, position, lineField] = issue.path;
        if (field === 'change_note') next.note = issue.message;
        else if (field === 'output_quantity') next.output = issue.message;
        else if (field === 'extra_cost') next.extraCost = issue.message;
        else if (field === 'instructions') next.instructions = issue.message;
        else if (field === 'lines' && typeof position === 'number' && sentLines[position]) {
          const key = sentLines[position].key;
          map[key] = {
            ...map[key],
            [lineField === 'item_id'
              ? 'item'
              : lineField === 'pack_variant_id'
                ? 'unit'
                : lineField === 'order_types'
                  ? 'orderTypes'
                  : lineField === 'waste_pct'
                    ? 'waste'
                    : 'quantity']: issue.message,
          };
        }
      }
      if (Object.keys(map).length > 0) next.lines = map;
      if (Object.keys(next).length > 0) {
        setErrors(next);
        return;
      }
    }
    setFormError({ text: describeRecipeError(error, isBatch) });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!editable || saving) return;
    const kept = new Map<string, string>();
    for (const line of lines) {
      const change = line.item ? packChangeOf(line, packs.get(line.item.id)) : null;
      if (change) kept.set(line.key, change.quantityBase);
    }
    const built = buildBody({ lines, usesNoStock, note, batch: isBatch ? batchForm : undefined, outputItemId }, baseVersionId, kept);
    if ('errors' in built) {
      setErrors(built.errors);
      setFormError(built.errors.form ? { text: built.errors.form } : null);
      return;
    }
    const text = JSON.stringify(built.body);
    if (!attempt.current || attempt.current.body !== text) attempt.current = { key: newIdempotencyKey(), body: text };
    setSaving(true);
    setErrors({});
    setFormError(null);
    try {
      const result = await saveRecipe(detail.target.id, built.body, attempt.current.key, mode);
      attempt.current = null;
      toast.success({
        title: result.outcome === 'ACTIVE' ? `v${result.version.version_no} is in force` : `v${result.version.version_no} sent for approval`,
        ...(result.outcome === 'PENDING' ? { detail: 'The Owner will approve it; the current recipe stays in use until then.' } : {}),
      });
      onSaved(result.recipe);
    } catch (error) {
      // A network error keeps the key: the same Save again is a retry.
      applyServerError(error);
    } finally {
      setSaving(false);
    }
  }

  const costRows = lines.map(line => {
    const packChange = line.item ? packChangeOf(line, packs.get(line.item.id)) : null;
    const base = !line.item ? null : packChange ? storedBase({ quantity_base: packChange.quantityBase }) : previewBase(line, packs.get(line.item.id), savedFactors);
    const rate = line.item ? rates.get(line.item.id) : undefined;
    // Mahir 5.3: what leaves stock (with waste); menu lines: = the base quantity.
    const stock = base === null ? null : isBatch ? stockBaseOf(base, line.waste) : base;
    return { line, base, stock, rate, packChange };
  });
  const total = totalCost(costRows.filter(row => row.line.item).map(row => ({ base: row.stock, rate: row.rate?.rate_per_base })));
  const headerErrors = { output: errors.output, extraCost: errors.extraCost, instructions: errors.instructions };
  const outputValue = checkLineQuantity(batchForm.output);
  const extraValue = checkExtraCost(batchForm.extraCost);
  const columns = 5 + (isBatch ? 2 : 1) + (showCost ? 1 : 0) + (editable ? 1 : 0);

  return (
    <form noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-4" aria-label="Recipe lines">
      {formError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
          <CircleAlertIcon className="h-4 w-4 shrink-0" />
          {formError.text}
          {formError.stale ? (
            <Button size="sm" variant="secondary" onClick={() => onStale({ lines, batch: isBatch ? batchForm : null })}>
              Reload
            </Button>
          ) : null}
        </div>
      ) : null}
      {!editable && detail.save_mode === null && !waiting ? (
        <p className="text-[13px] text-ink-secondary">You can see this recipe; an Owner or Manager changes it.</p>
      ) : null}

      {isBatch ? (
        <BatchHeaderCard
          itemName={detail.target.item_name}
          unit={batchUnit}
          value={batchForm}
          onChange={patch => {
            setBatchForm(current => ({ ...current, ...patch }));
            setErrors(current => {
              const next = { ...current };
              for (const field of Object.keys(patch) as (keyof BatchForm)[]) delete next[field];
              return next;
            });
            setFormError(null);
          }}
          errors={headerErrors}
          editable={editable}
          disabled={saving}
        />
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
      <div className="overflow-x-auto rounded-card border border-line bg-canvas">
        {isBatch ? <h2 className="border-b border-line px-3 py-2 text-[13.5px] font-bold text-ink">Ingredients (ek batch ke liye)</h2> : null}
        <table className="w-full min-w-[860px] border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-line bg-canvas-sunken text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">
              <th className="w-8 px-3 py-2">#</th>
              <th className="min-w-60 px-2 py-2">Stock item</th>
              <th className="w-56 px-2 py-2">Unit</th>
              <th className="w-28 px-2 py-2">Quantity</th>
              <th className="w-32 px-2 py-2">= Base</th>
              {isBatch ? (
                <>
                  <th className="w-24 px-2 py-2">Waste %</th>
                  <th className="w-36 px-2 py-2">Stock se kam hoga</th>
                </>
              ) : (
                <th className="w-52 px-2 py-2">Kis order type par kam ho</th>
              )}
              {showCost ? <th className="w-56 px-2 py-2">{isBatch ? 'Rate* → Cost' : 'Cost'}</th> : null}
              {editable ? <th className="w-20 px-2 py-2" /> : null}
            </tr>
          </thead>
          <tbody>
            {costRows.map(({ line, base, stock, rate, packChange }, index) => {
              const errs = shownErrors[line.key];
              const options = line.item ? packs.get(line.item.id) : undefined;
              const savedPack = line.packId ? knownPacks.get(line.packId) : undefined;
              return (
                <tr key={line.key} className="border-b border-line align-top" data-testid={`line-${index}`}>
                  <td className="px-3 py-2 text-ink-muted">{index + 1}</td>
                  <td className="px-2 py-2">
                    {editable ? (
                      <RecipeItemPicker
                        label={`Stock item, line ${index + 1}`}
                        value={line.item}
                        onChange={item => update(line.key, { item, packId: null })}
                        error={errs?.item}
                        disabled={saving}
                        autoFocus={line.key === focusKey}
                        excludeId={isBatch ? detail.target.id : undefined}
                      />
                    ) : (
                      <span className="font-medium text-ink">
                        {line.item?.name} <span className="text-ink-muted">{line.item?.code}</span>
                      </span>
                    )}
                    {isBatch && line.item?.type === 'WIP_SEMI_FINISHED' ? <BatchTag /> : null}
                  </td>
                  <td className="px-2 py-2">
                    {editable && line.item ? (
                      <>
                        <select
                          aria-label={`Unit, line ${index + 1}`}
                          value={line.packId ?? ''}
                          onChange={event => update(line.key, { packId: event.target.value || null })}
                          disabled={saving}
                          className="h-9 w-full rounded-control border border-line-strong bg-canvas px-2 text-[13px] text-ink"
                        >
                          <option value="">{unitLabel(line.item.base_uom)} (base unit)</option>
                          {line.packId && !options?.some(option => option.id === line.packId) ? (
                            <option value={line.packId}>{savedPack?.label ?? 'Saved pack'}</option>
                          ) : null}
                          {(options ?? []).map(option => (
                            <option key={option.id} value={option.id}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                        {errs?.unit ? <p role="alert" className="mt-1 text-xs font-medium text-danger-600">{errs.unit}</p> : null}
                        {packChange ? (
                          <p className="mt-1 text-xs font-medium text-warning-700" data-testid={`pack-changed-${index}`}>
                            Pack changed since this version (was {formatQuantity(packChange.was).text}, now {formatQuantity(packChange.now).text}) — quantity kept as{' '}
                            {quantityLabel(storedBase({ quantity_base: packChange.quantityBase }), line.item.base_uom)} base
                          </p>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-ink-secondary">{line.item ? (line.packId ? savedPack?.label ?? 'pack' : unitLabel(line.item.base_uom)) : '—'}</span>
                    )}
                  </td>
                  <td className="px-2 py-2">
                    {editable ? (
                      <>
                        <input
                          aria-label={`Quantity, line ${index + 1}`}
                          inputMode="decimal"
                          autoComplete="off"
                          value={line.quantity}
                          onChange={event => update(line.key, { quantity: event.target.value })}
                          onKeyDown={event => {
                            // 12.2: Enter adds a row.
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              // QA M3: and the new row's item picker takes the focus.
                              if (index === lines.length - 1) addLine(true);
                            }
                          }}
                          disabled={saving}
                          className={`h-9 w-full rounded-control border bg-canvas px-2 text-right text-[13px] tabular-nums text-ink ${errs?.quantity ? 'border-danger-600' : 'border-line-strong'}`}
                        />
                        {errs?.quantity ? <p role="alert" className="mt-1 text-xs font-medium text-danger-600">{errs.quantity}</p> : null}
                      </>
                    ) : (
                      <span className="tabular-nums">{line.quantity}</span>
                    )}
                  </td>
                  <td className="px-2 py-2 tabular-nums text-ink-secondary" data-testid={`base-${index}`}>
                    {line.item && base !== null ? `= ${quantityLabel(base, line.item.base_uom)}` : ''}
                  </td>
                  {isBatch ? (
                    <>
                      <td className="px-2 py-2">
                        {editable ? (
                          <>
                            <input
                              aria-label={`Waste %, line ${index + 1}`}
                              inputMode="decimal"
                              autoComplete="off"
                              value={line.waste}
                              onChange={event => updateWaste(line.key, event.target.value)}
                              disabled={saving}
                              className={`h-9 w-full rounded-control border bg-canvas px-2 text-right text-[13px] tabular-nums text-ink ${errs?.waste ? 'border-danger-600' : 'border-line-strong'}`}
                            />
                            {errs?.waste ? <p role="alert" className="mt-1 text-xs font-medium text-danger-600">{errs.waste}</p> : null}
                          </>
                        ) : (
                          <span className="tabular-nums">{line.waste}%</span>
                        )}
                      </td>
                      <td className="px-2 py-2 tabular-nums font-semibold text-ink" data-testid={`stock-${index}`}>
                        {line.item && stock !== null ? quantityLabel(stock, line.item.base_uom) : ''}
                      </td>
                    </>
                  ) : (
                    <td className="px-2 py-2" data-testid={`order-types-${index}`}>
                      <OrderTypeCell
                        lineNo={index + 1}
                        value={line.orderTypes}
                        onChange={value => setOrderTypes(line.key, value)}
                        editable={editable}
                        disabled={saving}
                        error={errs?.orderTypes}
                      />
                    </td>
                  )}
                  {showCost ? (
                    <td className="px-2 py-2 text-[12.5px]" data-testid={`cost-${index}`}>
                      {line.item ? (
                        rate?.rate_per_base ? (
                          <span>
                            {rateText(rate.rate_per_base, line.item.base_uom)}
                            {rate.rate_date ? <span className="text-ink-muted"> ({formatDate(rate.rate_date).slice(0, 6)})</span> : null}
                            {rate.source === 'BATCH_RECIPE' ? <span className="text-ink-muted"> (batch)</span> : null}
                            {stock !== null ? <strong> → {costText(lineCostPaisa(stock, rate.rate_per_base))}</strong> : null}
                          </span>
                        ) : rate ? (
                          <span className="text-ink-muted">{isBatch ? 'no rate' : 'no price'}</span>
                        ) : (
                          <span className="text-ink-muted">…</span>
                        )
                      ) : null}
                    </td>
                  ) : null}
                  {editable ? (
                    <td className="px-2 py-2 text-right">
                      <Button size="xs" variant="danger-text" onClick={() => setLines(current => current.filter(entry => entry.key !== line.key))} disabled={saving} aria-label={`Remove line ${index + 1}`}>
                        Remove
                      </Button>
                    </td>
                  ) : null}
                </tr>
              );
            })}
            {lines.length === 0 ? (
              <tr>
                <td colSpan={columns} className="px-3 py-4 text-center text-[13px] text-ink-muted">
                  {active?.uses_no_stock ? 'This item uses no stock.' : 'No lines.'}
                </td>
              </tr>
            ) : null}
          </tbody>
          {showCost && filled.length > 0 && !isBatch ? (
            <tfoot>
              <tr>
                <td colSpan={columns} className="px-3 py-2 text-right text-[13px] font-semibold text-ink" data-testid="cost-total">
                  Total {totalText(total)}
                </td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {isBatch ? (
        <BatchCostCard
          showCost={showCost}
          total={total}
          extraCost={'value' in extraValue ? extraValue.value : null}
          output={'value' in outputValue ? outputValue.value : null}
          unit={batchUnit}
        />
      ) : filled.length > 0 ? (
        <ReadyPreview
          showCost={showCost}
          rows={costRows
            .filter(row => row.line.item)
            .map(row => ({
              key: row.line.key,
              name: row.line.item?.name ?? '',
              baseUom: row.line.item?.base_uom ?? '',
              base: row.base,
              orderTypes: row.line.orderTypes,
              rate: row.rate?.rate_per_base,
            }))}
        />
      ) : null}
      </div>

      {editable ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => addLine()} disabled={saving || lines.length >= MAX_RECIPE_LINES}>
              <PlusIcon className="h-3.5 w-3.5" />
              Add line
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setCopying(true)} disabled={saving}>
              Copy from…
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setScaling(true)} disabled={saving || filled.length === 0}>
              Scale %
            </Button>
            {filled.length === 0 && !isBatch ? (
              <label className="ml-2 flex items-center gap-2 text-[13px] font-semibold text-ink">
                <input type="checkbox" checked={usesNoStock} onChange={event => setUsesNoStock(event.target.checked)} className="h-4 w-4 accent-action" />
                This item uses no stock
              </label>
            ) : null}
          </div>
          <p className="flex gap-2 text-[12.5px] text-ink-secondary">
            <InfoIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {isBatch
              ? 'Recipe ke andar recipe: a WIP item on a line (tag "batch") has its own batch recipe — production reduces that prepared item\'s stock, not its raw materials.'
              : 'For dough, gravy, marinated chicken choose the prepared item (WIP) — the Upper Kitchen records those batches.'}
          </p>
          <label className="flex max-w-2xl flex-col gap-1 text-xs font-semibold text-ink">
            {baseVersionId ? 'Reason for the change (required)' : 'Note (optional)'}
            <textarea
              dir="auto"
              rows={2}
              value={note}
              maxLength={CHANGE_NOTE_MAX + 20}
              onChange={event => {
                setNote(event.target.value);
                setErrors(current => {
                  const next = { ...current };
                  delete next.note;
                  return next;
                });
              }}
              disabled={saving}
              className={`rounded-control border px-3 py-2 text-[13.5px] font-normal text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${errors.note ? 'border-danger-600' : 'border-line-strong'}`}
            />
            {errors.note ? <span role="alert" className="font-medium text-danger-600">{errors.note}</span> : null}
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={saving}>
              {detail.save_mode === 'DIRECT' ? 'Save' : 'Send for approval'}
            </Button>
            <span className="text-[12.5px] text-ink-secondary">
              {detail.save_mode === 'DIRECT' ? 'Takes effect at once.' : 'The Owner will approve it; the current recipe stays in use until then.'}
            </span>
          </div>
        </>
      ) : null}

      {copying ? (
        <CopyFromDialog
          currentTargetId={detail.target.id}
          onClose={() => setCopying(false)}
          onApply={(source, multiplier) => {
            const sourceBatch = source.target.kind === 'BATCH';
            const copied = copiedLines(source.active?.lines ?? [], sourceBatch, isBatch, multiplier);
            setLines(copied.length > 0 ? copied : [newLine()]);
            setUsesNoStock(!isBatch && copied.length === 0 && Boolean(source.active?.uses_no_stock));
            if (isBatch && sourceBatch && source.active?.batch) setBatchForm(copiedBatchForm(source.active.batch, multiplier));
            setKnownPacks(current => new Map([...current, ...packsOfLines(source.active?.lines ?? [])]));
            setRates(current => {
              const next = new Map(current);
              for (const line of source.active?.lines ?? []) if (line.cost) next.set(line.item_id, { rate_per_base: line.cost.rate_per_base, rate_date: line.cost.rate_date });
              return next;
            });
            setErrors({});
            setFormError(null);
            setCopying(false);
            toast.success({ title: `Lines copied from ${targetTitle(source.target)}`, detail: 'Check them, then save.' });
          }}
        />
      ) : null}
      {scaling ? (
        <ScaleDialog
          batch={isBatch}
          onClose={() => setScaling(false)}
          onApply={multiplier => {
            setLines(current => scaleLines(current, multiplier));
            if (isBatch) setBatchForm(current => scaleBatchForm(current, multiplier));
            setErrors({});
            setFormError(null);
            setScaling(false);
            toast.success({ title: 'Quantities scaled', detail: 'Check them, then save.' });
          }}
        />
      ) : null}
    </form>
  );
}

function packsOfLines(lines: RecipeLine[]): Map<string, { factor: string; label: string }> {
  return new Map(lines.filter(line => line.pack_variant_id).map(line => [line.pack_variant_id ?? '', { factor: line.conversion_factor, label: line.pack_label ?? 'pack' }]));
}

/**
 * Mahir 5.2 "Recipe group" (mahir-5.2-recipe-tools-contract.md 1.2, 4): the
 * recipe head's group, saved at once with `PUT …/group` — no version, no
 * approval, also while a change waits. Active groups, the current one when
 * switched off, and "No group"; read-only without `recipe.manage`.
 */
function GroupSelect({ detail, mode, onSaved }: { detail: RecipeDetail; mode: RecipeMode; onSaved: (group: RecipeGroupRef | null) => void }) {
  const can = useCan();
  const toast = useToast();
  const [token, setToken] = useState(0);
  const mayManage = can('recipe.manage');
  const groups = useRecipeGroups(token, mayManage);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const current = detail.group ?? null;

  if (!mayManage) {
    return (
      <p className="text-[13px] text-ink-secondary" data-testid="recipe-group">
        Recipe group: <span className="font-semibold text-ink">{current ? groupLabel(current) : 'No group'}</span>
      </p>
    );
  }

  async function choose(value: string) {
    const next = value === '' ? null : value;
    if (next === (current?.id ?? null)) return;
    setSaving(true);
    setError(undefined);
    try {
      const result = await setRecipeGroup(detail.target.id, next, mode);
      onSaved(result.group);
      toast.success({ title: 'Group saved — no approval needed', detail: result.group ? groupLabel(result.group) : 'No group' });
    } catch (reason) {
      setError(describeRecipeError(reason, mode === 'BATCH'));
      if (reason instanceof ApiError && (reason.code === 'RECIPE_GROUP_INACTIVE' || reason.code === 'RECIPE_GROUP_NOT_FOUND')) setToken(value => value + 1);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-1 w-[240px]">
      <Select
        label="Recipe group"
        options={groupChoiceOptions(groups.status === 'live' ? groups.groups : [], current)}
        value={current?.id ?? ''}
        onChange={event => void choose(event.target.value)}
        disabled={saving || groups.status !== 'live'}
        hint={groups.status === 'error' ? `Couldn't load the groups: ${groups.message}` : undefined}
        error={error}
      />
    </div>
  );
}
