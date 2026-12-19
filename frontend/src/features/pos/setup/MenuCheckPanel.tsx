import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, ErrorState, LoadingState, Modal, useToast } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { getRecipeSummary, listRecipes } from '../../recipes/api';
import type { RecipeListRow } from '../../recipes/types';
import { getMenuCheck, saveBulk } from '../api';
import { describePosError, menuFieldText } from '../messages';
import type { MenuCheck, MenuCheckItem } from '../types';
import { summaryText } from './bulk-price';
import { ErrorBanner, URDU_FONT_STACK } from './shared';

/**
 * "Menu check" (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md C-1 – C-5): missing codes, missing Urdu
 * names, sizes without a recipe (read through RCP-1's own recipe list and summary, recipe.view), the same Urdu name
 * twice and names with extra spaces. One fix is built: "Tidy spaces" (a preview, then one bulk save with tool
 * TIDY_SPACES). "Fill missing codes" waits for the owner (no code format is decided, Q-1); merge is not built.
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

  if (state.status === 'loading') return <aside className="w-full xl:w-[320px]"><LoadingState label="Checking the menu…" rows={3} /></aside>;
  if (state.status === 'error') {
    return (
      <aside className="w-full xl:w-[320px]">
        <ErrorState title="Couldn't check the menu" message={state.message} onRetry={() => setRefresh(token => token + 1)} />
      </aside>
    );
  }
  const { check } = state;
  const toggle = (key: string) => setOpen(current => (current === key ? null : key));
  return (
    <aside aria-label="Menu check" className="w-full shrink-0 rounded-card border border-line bg-canvas p-4 xl:w-[320px]">
      <h2 className="mb-3 text-[15px] font-bold text-ink">Menu check</h2>
      <ul className="flex flex-col divide-y divide-line text-[13px]">
        <CheckLine label="Code nahi" count={check.missing_code_total} action={check.missing_code_total > 0 ? 'Dikhao' : null} onAction={() => toggle('code')}>
          {open === 'code' ? (
            <>
              <Names items={check.missing_code} more={check.missing_code_total - check.missing_code.length} />
              <p className="mt-1 text-[12px] text-ink-muted">“Code bharo” abhi nahi: code ka format Owner se poocha gaya hai. Code grid mein khud likhein.</p>
            </>
          ) : null}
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
    </aside>
  );
}

function CheckLine({ label, count, action, onAction, children }: { label: string; count: number | null; action: string | null; onAction: () => void; children?: ReactNode }) {
  return (
    <li className="py-2">
      <div className="flex items-center justify-between gap-2">
        <span>
          {label}: <b className={count ? 'text-warning-700' : 'text-ink'}>{count ?? '—'}</b>
        </span>
        {action ? (
          <Button variant="ghost" size="sm" onClick={onAction}>
            {action}
          </Button>
        ) : null}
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
