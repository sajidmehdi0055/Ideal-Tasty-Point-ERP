import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Button, ErrorState, LoadingState, NoAccessState, useToast } from '../../design-system/components';
import { CircleAlertIcon, InfoIcon, PlusIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatDate, formatQuantity, unitLabel } from '../../lib/format';
import { newIdempotencyKey } from '../stock/receiving/idempotency';
import { useNotifications } from '../notifications/NotificationsProvider';
import { getRecipe, getRecipeRates, listItemPacks, saveRecipe } from './api';
import { CopyFromDialog } from './CopyFromDialog';
import {
  buildBody,
  isBlank,
  lineErrors as liveLineErrors,
  linesFromVersion,
  newLine,
  packChangeOf,
  previewBase,
  type EditorLine,
  type FormErrors,
  type LineErrors,
  type PackOption,
  type Rate,
} from './editor-model';
import { costText, lineCostPaisa, MAX_RECIPE_LINES, packLabelOf, quantityLabel, rateText, storedBase, totalCost, totalText, CHANGE_NOTE_MAX } from './lines';
import { ageText, describeRecipeError, roleLabel, sinceText, targetTitle } from './messages';
import { RecipeHistory } from './RecipeHistory';
import { RecipeItemPicker } from './RecipeItemPicker';
import { OrderTypeCell, ReadyPreview } from './OrderTypePicker';
import { RecipeReviewDialog } from './RecipeReview';
import type { RecipeDetail, RecipeLine } from './types';

/**
 * Recipe editor `/stock/recipes/:targetId` (docs/engineering/rcp-1-prd-0-contract.md
 * 12.2, 5.1 – 5.5): the version in force, the waiting change (read-only while
 * it waits, 3.9), the lines (stock item, unit = base unit or an active pack,
 * quantity, base preview, cost with `purchase.view`), "Copy from…", "This
 * item uses no stock", the reason for a change, Save / Send for approval from
 * `save_mode`, and the version history. Re-reads when a `recipe.change_*`
 * notification arrives (10).
 */
export function RecipeEditorPage() {
  const can = useCan();
  if (!can('recipe.view')) {
    return <NoAccessState title="You don't have access to Recipes" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <RecipeEditorScreen />;
}

type Loaded = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; detail: RecipeDetail };

function RecipeEditorScreen() {
  const { targetId = '' } = useParams();
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [tab, setTab] = useState<'recipe' | 'history'>('recipe');
  const [reviewing, setReviewing] = useState<string | null>(null);
  /** RECIPE_CHANGED: the user's lines kept aside to re-apply after the reload (12.2). */
  const [aside, setAside] = useState<EditorLine[] | null>(null);
  const [applyAside, setApplyAside] = useState<EditorLine[] | null>(null);

  useEffect(() => {
    let ignore = false;
    getRecipe(targetId).then(
      detail => {
        if (!ignore) setLoaded({ status: 'live', detail });
      },
      (error: unknown) => {
        if (!ignore) setLoaded({ status: 'error', message: describeRecipeError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [targetId, token]);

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

  if (loaded.status === 'loading') return <LoadingState label="Loading recipe…" rows={4} />;
  if (loaded.status === 'error') return <ErrorState title="Couldn't load the recipe" message={loaded.message} onRetry={() => setToken(value => value + 1)} />;
  const { detail } = loaded;
  const { target, active, waiting } = detail;
  const reload = () => setToken(value => value + 1);

  return (
    <div className="flex max-w-[1240px] flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Link to="/stock/recipes" className="text-[12.5px] font-semibold text-primary-700 hover:underline">
          ← Recipes
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-[20px] font-extrabold text-ink">
            {target.item_name} · {target.name}
          </h1>
          {target.item_name_ur || target.name_ur ? (
            <span dir="rtl" lang="ur" className="text-[14px] text-ink-secondary">
              {[target.item_name_ur, target.name_ur].filter(Boolean).join(' · ')}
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
        <p className="text-[13px] text-ink-secondary">
          {target.kind === 'SIZE' ? `Category: ${target.category_name ?? '—'} · Department: ${target.department_name ?? '—'}` : 'Add-on'}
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
          initialLines={applyAside}
          onSaved={next => {
            setAside(null);
            setApplyAside(null);
            setLoaded({ status: 'live', detail: next });
          }}
          onStale={lines => {
            setAside(lines);
            setApplyAside(null);
            reload();
          }}
          onPending={reload}
        />
      ) : (
        <RecipeHistory targetId={target.id} onOpen={setReviewing} />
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
  initialLines: EditorLine[] | null;
  onSaved: (detail: RecipeDetail) => void;
  onStale: (lines: EditorLine[]) => void;
  onPending: () => void;
}

function RecipeForm({ detail, initialLines, onSaved, onStale, onPending }: RecipeFormProps) {
  const can = useCan();
  const toast = useToast();
  const showCost = can('purchase.view');
  const { active, waiting } = detail;
  const editable = detail.save_mode !== null && waiting === null;
  const [lines, setLines] = useState<EditorLine[]>(() => {
    if (initialLines) return initialLines;
    const saved = linesFromVersion(active?.lines ?? [], null, true);
    return editable && saved.length === 0 ? [newLine()] : saved;
  });
  const [usesNoStock, setUsesNoStock] = useState(false);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<FormErrors>({});
  const [formError, setFormError] = useState<{ text: string; stale?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);
  /** QA M3: the line whose item picker takes the focus (a row added with Enter). */
  const [focusKey, setFocusKey] = useState<string | null>(null);
  /** One Idempotency-Key per form; kept until success or until the body changes (8.1). */
  const attempt = useRef<{ key: string; body: string } | null>(null);

  // Packs of saved or copied lines (their stored factor and label) and the rates of saved lines.
  const [knownPacks, setKnownPacks] = useState<Map<string, { factor: string; label: string }>>(() => packsOfLines(active?.lines ?? []));
  const savedFactors = useMemo(() => new Map([...knownPacks].map(([id, pack]) => [id, pack.factor])), [knownPacks]);
  const [packs, setPacks] = useState<Map<string, PackOption[]>>(new Map());
  const [rates, setRates] = useState<Map<string, Rate>>(
    () => new Map((active?.lines ?? []).filter(line => line.cost).map(line => [line.item_id, { rate_per_base: line.cost?.rate_per_base ?? null, rate_date: line.cost?.rate_date ?? null }])),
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

  const shownErrors: Record<string, LineErrors> = { ...liveLineErrors(lines, { includeEmpty: false }), ...(errors.lines ?? {}) };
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
        setFormError({ text: 'Nothing changed — the lines are the same as the recipe in force.' });
        return;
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
        else if (field === 'lines' && typeof position === 'number' && sentLines[position]) {
          const key = sentLines[position].key;
          map[key] = {
            ...map[key],
            [lineField === 'item_id' ? 'item' : lineField === 'pack_variant_id' ? 'unit' : lineField === 'order_types' ? 'orderTypes' : 'quantity']: issue.message,
          };
        }
      }
      if (Object.keys(map).length > 0) next.lines = map;
      if (Object.keys(next).length > 0) {
        setErrors(next);
        return;
      }
    }
    setFormError({ text: describeRecipeError(error) });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!editable || saving) return;
    const kept = new Map<string, string>();
    for (const line of lines) {
      const change = line.item ? packChangeOf(line, packs.get(line.item.id)) : null;
      if (change) kept.set(line.key, change.quantityBase);
    }
    const built = buildBody({ lines, usesNoStock, note }, baseVersionId, kept);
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
      const result = await saveRecipe(detail.target.id, built.body, attempt.current.key);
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
    return { line, base, rate, packChange };
  });
  const total = totalCost(costRows.filter(row => row.line.item).map(row => ({ base: row.base, rate: row.rate?.rate_per_base })));

  return (
    <form noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-4" aria-label="Recipe lines">
      {formError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
          <CircleAlertIcon className="h-4 w-4 shrink-0" />
          {formError.text}
          {formError.stale ? (
            <Button size="sm" variant="secondary" onClick={() => onStale(lines)}>
              Reload
            </Button>
          ) : null}
        </div>
      ) : null}
      {!editable && detail.save_mode === null && !waiting ? (
        <p className="text-[13px] text-ink-secondary">You can see this recipe; an Owner or Manager changes it.</p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
      <div className="overflow-x-auto rounded-card border border-line bg-canvas">
        <table className="w-full min-w-[860px] border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-line bg-canvas-sunken text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">
              <th className="w-8 px-3 py-2">#</th>
              <th className="px-2 py-2">Stock item</th>
              <th className="w-56 px-2 py-2">Unit</th>
              <th className="w-28 px-2 py-2">Quantity</th>
              <th className="w-32 px-2 py-2">= Base</th>
              <th className="w-52 px-2 py-2">Kis order type par kam ho</th>
              {showCost ? <th className="w-56 px-2 py-2">Cost</th> : null}
              {editable ? <th className="w-20 px-2 py-2" /> : null}
            </tr>
          </thead>
          <tbody>
            {costRows.map(({ line, base, rate, packChange }, index) => {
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
                      />
                    ) : (
                      <span className="font-medium text-ink">
                        {line.item?.name} <span className="text-ink-muted">{line.item?.code}</span>
                      </span>
                    )}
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
                  {showCost ? (
                    <td className="px-2 py-2 text-[12.5px]" data-testid={`cost-${index}`}>
                      {line.item ? (
                        rate?.rate_per_base ? (
                          <span>
                            {rateText(rate.rate_per_base, line.item.base_uom)}
                            {rate.rate_date ? <span className="text-ink-muted"> ({formatDate(rate.rate_date).slice(0, 6)})</span> : null}
                            {base !== null ? <strong> → {costText(lineCostPaisa(base, rate.rate_per_base))}</strong> : null}
                          </span>
                        ) : rate ? (
                          <span className="text-ink-muted">no price</span>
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
                <td colSpan={8} className="px-3 py-4 text-center text-[13px] text-ink-muted">
                  {active?.uses_no_stock ? 'This item uses no stock.' : 'No lines.'}
                </td>
              </tr>
            ) : null}
          </tbody>
          {showCost && filled.length > 0 ? (
            <tfoot>
              <tr>
                <td colSpan={editable ? 8 : 7} className="px-3 py-2 text-right text-[13px] font-semibold text-ink" data-testid="cost-total">
                  Total {totalText(total)}
                </td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {filled.length > 0 ? (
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
            {filled.length === 0 ? (
              <label className="ml-2 flex items-center gap-2 text-[13px] font-semibold text-ink">
                <input type="checkbox" checked={usesNoStock} onChange={event => setUsesNoStock(event.target.checked)} className="h-4 w-4 accent-action" />
                This item uses no stock
              </label>
            ) : null}
          </div>
          <p className="flex gap-2 text-[12.5px] text-ink-secondary">
            <InfoIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            For dough, gravy, marinated chicken choose the prepared item (WIP) — the Upper Kitchen records those batches.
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
            const copied = linesFromVersion(source.active?.lines ?? [], multiplier);
            setLines(copied.length > 0 ? copied : [newLine()]);
            setUsesNoStock(copied.length === 0 && Boolean(source.active?.uses_no_stock));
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
    </form>
  );
}

function packsOfLines(lines: RecipeLine[]): Map<string, { factor: string; label: string }> {
  return new Map(lines.filter(line => line.pack_variant_id).map(line => [line.pack_variant_id ?? '', { factor: line.conversion_factor, label: line.pack_label ?? 'pack' }]));
}
