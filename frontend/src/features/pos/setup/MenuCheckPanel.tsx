import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, ErrorState, LoadingState, Modal, useToast } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { getRecipeSummary, listRecipes } from '../../recipes/api';
import type { RecipeListRow } from '../../recipes/types';
import { getCodeFillPreview, getMenuCheck, saveBulk } from '../api';
import { describePosError, menuFieldText } from '../messages';
import type { CodeFillPreview, MenuCheck, MenuCheckItem } from '../types';
import { summaryText } from './bulk-price';
import { ErrorBanner, URDU_FONT_STACK } from './shared';

/**
 * "Menu check" (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md C-1 – C-5): missing codes, missing Urdu
 * names, sizes without a recipe (read through RCP-1's own recipe list and summary, recipe.view), the same Urdu name
 * twice and names with extra spaces. Two fixes, each a preview then one bulk save: "Tidy spaces" (tool TIDY_SPACES)
 * and "Code bharo" (C-4, owner PKQ-134 "Category + number": the server computes the codes, tool FILL_CODES); merge is
 * not built.
 * `reloadToken` changes when the grid is read again (a save or someone else's menu change).
 */
const RECIPE_PREVIEW = 100;

export function MenuCheckPanel({ reloadToken, onFixed }: { reloadToken: number; onFixed: () => void }) {
  const can = useCan();
  const canRecipes = can('recipe.view');
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; check: MenuCheck }>({ status: 'loading' });
  const [missingRecipes, setMissingRecipes] = useState<number | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [tidying, setTidying] = useState(false);
  const [filling, setFilling] = useState(false);

  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let ignore = false;
    getMenuCheck().then(
      ({ data }) => {
        if (!ignore) setState({ status: 'live', check: data });
      },
      error => {
        if (!ignore) setState({ status: 'error', message: describePosError(error) });
      },
    );
    if (canRecipes) {
      getRecipeSummary().then(
        summary => {
          if (!ignore) setMissingRecipes(summary.sizes.missing);
        },
        () => {
          if (!ignore) setMissingRecipes(null);
        },
      );
    }
    return () => {
      ignore = true;
    };
  }, [canRecipes, reloadToken, refresh]);

  if (state.status === 'loading') return <aside className="w-full 2xl:w-[320px]"><LoadingState label="Checking the menu…" rows={3} /></aside>;
  if (state.status === 'error') {
    return (
      <aside className="w-full 2xl:w-[320px]">
        <ErrorState title="Couldn't check the menu" message={state.message} onRetry={() => setRefresh(token => token + 1)} />
      </aside>
    );
  }
  const { check } = state;
  const toggle = (key: string) => setOpen(current => (current === key ? null : key));
  return (
    <aside aria-label="Menu check" className="w-full shrink-0 rounded-card border border-line bg-canvas p-4 2xl:w-[320px]">
      <h2 className="mb-3 text-[15px] font-bold text-ink">Menu check</h2>
      <ul className="flex flex-col divide-y divide-line text-[13px]">
        <CheckLine
          label="Code nahi"
          count={check.missing_code_total}
          action={check.missing_code_total > 0 ? 'Dikhao' : null}
          onAction={() => toggle('code')}
          fix={check.missing_code_total > 0 && can('menu.manage') ? 'Code bharo' : null}
          onFix={() => setFilling(true)}
        >
          {open === 'code' ? <Names items={check.missing_code} more={check.missing_code_total - check.missing_code.length} /> : null}
        </CheckLine>
        <CheckLine label="Urdu naam nahi" count={check.missing_urdu_total} action={check.missing_urdu_total > 0 ? 'Dikhao' : null} onAction={() => toggle('urdu')}>
          {open === 'urdu' ? <Names items={check.missing_urdu} more={check.missing_urdu_total - check.missing_urdu.length} /> : null}
        </CheckLine>
        {canRecipes ? (
          <CheckLine label="Recipe nahi" count={missingRecipes} action={missingRecipes ? 'Dikhao' : null} onAction={() => toggle('recipe')}>
            {open === 'recipe' ? <MissingRecipes /> : null}
          </CheckLine>
        ) : (
          <li className="py-2 text-ink-muted">Recipe nahi: dekhne ke liye recipe dekhne ki ijazat chahiye.</li>
        )}
        <CheckLine label="Aik naam do dafa" count={check.same_urdu_name.length} action={check.same_urdu_name.length > 0 ? 'Dikhao' : null} onAction={() => toggle('same')}>
          {open === 'same' ? (
            <ul className="mt-1 flex flex-col gap-1">
              {check.same_urdu_name.map(group => (
                <li key={group.name_ur}>
                  <span dir="rtl" lang="ur" style={{ fontFamily: URDU_FONT_STACK }} className="font-semibold">
                    {group.name_ur}
                  </span>
                  : {group.items.map(item => item.name).join(', ')}
                </li>
              ))}
            </ul>
          ) : null}
        </CheckLine>
        <CheckLine
          label="Naam mein faltu space"
          count={check.extra_spaces.length}
          action={check.extra_spaces.length > 0 && can('menu.manage') ? 'Theek karo' : null}
          onAction={() => setTidying(true)}
        />
      </ul>
      {tidying ? (
        <TidyDialog
          check={check}
          onClose={() => setTidying(false)}
          onDone={() => {
            setTidying(false);
            onFixed();
          }}
        />
      ) : null}
      {filling ? (
        <FillCodesDialog
          onClose={() => setFilling(false)}
          onDone={() => {
            setFilling(false);
            onFixed();
          }}
        />
      ) : null}
    </aside>
  );
}

function CheckLine({ label, count, action, onAction, fix = null, onFix, children }: {
  label: string; count: number | null; action: string | null; onAction: () => void; fix?: string | null; onFix?: () => void; children?: ReactNode;
}) {
  return (
    <li className="py-2">
      <div className="flex items-center justify-between gap-2">
        <span>
          {label}: <b className={count ? 'text-warning-700' : 'text-ink'}>{count ?? '—'}</b>
        </span>
        <span className="flex gap-1">
          {action ? (
            <Button variant="ghost" size="sm" onClick={onAction}>
              {action}
            </Button>
          ) : null}
          {fix && onFix ? (
            <Button variant="ghost" size="sm" onClick={onFix}>
              {fix}
            </Button>
          ) : null}
        </span>
      </div>
      {children}
    </li>
  );
}

function Names({ items, more }: { items: MenuCheckItem[]; more: number }) {
  return (
    <p className="mt-1 text-[12.5px] text-ink-secondary">
      {items.map(item => item.name).join(', ')}
      {more > 0 ? ` … and ${more} more` : ''}
    </p>
  );
}

/** C-2: the first sizes without a recipe, from RCP-1's list (no menu SQL); the full list is on the Recipes page. */
function MissingRecipes() {
  const [rows, setRows] = useState<RecipeListRow[] | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let ignore = false;
    listRecipes({ kind: 'SIZE', state: 'MISSING', limit: RECIPE_PREVIEW }).then(
      page => {
        if (!ignore) setRows(page.rows);
      },
      failure => {
        if (!ignore) setError(describePosError(failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, []);
  if (error) return <p className="mt-1 text-[12.5px] text-danger-600">{error}</p>;
  if (!rows) return <p className="mt-1 text-[12.5px] text-ink-muted">Loading…</p>;
  return (
    <p className="mt-1 text-[12.5px] text-ink-secondary">
      {rows.map(row => `${row.target.item_name} · ${row.target.name}`).join(', ')}{' '}
      <Link to="/stock/recipes" className="font-semibold text-action">
        Recipes kholo
      </Link>
    </p>
  );
}

/** C-3: the preview (old → new) of every name with extra spaces, then one save through the bulk writer. */
function TidyDialog({ check, onClose, onDone }: { check: MenuCheck; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  async function apply() {
    setSaving(true);
    setError(undefined);
    try {
      const { data } = await saveBulk(
        check.extra_spaces.map(row => ({ target: row.target, id: row.id, field: row.field, expected: row.value, value: row.tidy })),
        'TIDY_SPACES',
      );
      toast.success({ title: data.changed === 0 ? 'Nothing needed tidying' : `Tidied: ${summaryText(data.summary)}` });
      onDone();
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      open
      size="medium"
      title="Naam mein faltu space theek karo"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Wapis
          </Button>
          <Button onClick={() => void apply()} loading={saving}>
            Theek karo ({check.extra_spaces.length})
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <ErrorBanner>{error}</ErrorBanner>
        <p className="text-[13px] text-ink-secondary">Spaces at the ends are removed and double spaces become one. Nothing else changes.</p>
        <ul aria-label="Tidy preview" className="max-h-[320px] divide-y divide-line overflow-y-auto rounded-control border border-line">
          {check.extra_spaces.map(row => (
            <li key={`${row.target}:${row.id}:${row.field}`} className="flex flex-col px-3 py-1.5 text-[13px]">
              <span className="text-[12px] text-ink-muted">
                {row.item_name} · {row.target === 'SIZE' ? 'size ' : ''}
                {menuFieldText(row.field)}
              </span>
              <span dir="auto" className="whitespace-pre">
                “{row.value}” → <b>“{row.tidy}”</b>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

/**
 * C-4 (PKQ-134 "Category + number"): the server's preview (item → new code), then one save through the bulk writer
 * with tool FILL_CODES; every cell expects an empty code, so a code typed meanwhile answers 409 and nothing is saved.
 */
function FillCodesDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [preview, setPreview] = useState<CodeFillPreview | null>(null);
  const [loadError, setLoadError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let ignore = false;
    getCodeFillPreview().then(
      ({ data }) => {
        if (!ignore) setPreview(data);
      },
      failure => {
        if (!ignore) setLoadError(describePosError(failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, []);
  async function apply() {
    if (!preview || preview.rows.length === 0) return;
    setSaving(true);
    setError(undefined);
    try {
      const { data } = await saveBulk(
        preview.rows.map(row => ({ target: 'ITEM', id: row.id, field: 'code', expected: null, value: row.code })),
        'FILL_CODES',
      );
      toast.success({ title: data.changed === 0 ? 'No code was needed' : `Codes filled: ${summaryText(data.summary)}` });
      onDone();
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }
  const count = preview?.rows.length ?? 0;
  return (
    <Modal
      open
      size="medium"
      title="Code bharo"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Wapis
          </Button>
          <Button onClick={() => void apply()} loading={saving} disabled={count === 0}>
            Code bharo ({count})
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <ErrorBanner>{error ?? loadError}</ErrorBanner>
        <p className="text-[13px] text-ink-secondary">
          Sirf bina code wale items ko code milega: category ke 2 huroof aur agla number (Pizza = PZ-01, Drinks = DR-01). Purane code nahi badlenge.
        </p>
        {preview === null && !loadError ? <LoadingState label="Codes bana rahe hain…" rows={2} /> : null}
        {preview && preview.rows.length === 0 ? <p className="text-[13px] text-ink-muted">Har item ka code maujood hai.</p> : null}
        {preview && preview.rows.length > 0 ? (
          <ul aria-label="Code preview" className="max-h-[320px] divide-y divide-line overflow-y-auto rounded-control border border-line">
            {preview.rows.map(row => (
              <li key={row.id} data-testid={`code-fill-${row.id}`} className="flex items-center justify-between gap-2 px-3 py-1.5 text-[13px]">
                <span>
                  {row.name} <span className="text-[12px] text-ink-muted">· {row.category_name}</span>
                </span>
                <b className="font-mono">{row.code}</b>
              </li>
            ))}
          </ul>
        ) : null}
        {preview?.truncated ? (
          <p className="text-[12px] text-ink-muted">
            Pehle {preview.rows.length} items (kul {preview.total}). Save ke baad “Code bharo” dobara chalayein.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
