import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { upsertRow } from '../../../lib/paging';
import {
  ActiveStatusBadge,
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  LoadingState,
  PageIntro,
  SearchField,
  useToast,
} from '../../../design-system/components';
import {
  ColumnsMenu,
  DataCell,
  DataRow,
  DataTable,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  useSlashFocus,
  useTableSettings,
  type ColumnDef,
} from '../../../design-system/data-table';
import { formatDate } from '../../../lib/format';
import { byName, describeMasterError } from '../shared';
import { CategoryFormDialog } from './CategoryFormDialog';
import { capitalise, ITEM_CATEGORY_LIST, type NamedListConfig, type NamedListPatch, type NamedListRow } from './named-list';
import type { ItemCategory } from './types';

type Status = 'loading' | 'live' | 'error';

/**
 * The list's columns (item categories: screenId 'item-categories'). The name
 * and Actions can never be hidden; without the manage permission there are
 * no row actions, so no Actions column.
 */
export function namedListColumns(config: Pick<NamedListConfig<NamedListRow>, 'noun' | 'countLabel'>, canManage: boolean): ColumnDef[] {
  return [
    { id: 'category', label: capitalise(config.noun[0]), required: true, minWidth: 180 },
    { id: 'items', label: config.countLabel, minWidth: 80, defaultWidth: 110, align: 'right' },
    { id: 'status', label: 'Status', minWidth: 100, defaultWidth: 160 },
    { id: 'updated', label: 'Last changed', minWidth: 120, defaultWidth: 160 },
    ...(canManage ? [{ id: 'actions', label: 'Actions', required: true, minWidth: 180, defaultWidth: 220, align: 'right' as const, resizable: false }] : []),
  ];
}

interface CategoriesPanelProps<T extends NamedListRow> {
  /** Catalog Settings tab strip, shown at the top of the table card. */
  tabs?: ReactNode;
  /** The manage permission (item categories: `item.edit`, contract 5.1): New, Edit (rename), Activate / Deactivate. */
  canManage: boolean;
  /** Which branch named list (default: item categories; Mahir 5.2: recipe groups). */
  config?: NamedListConfig<T>;
  /** Inside a dialog: no page heading; "New …" sits in the toolbar. */
  embedded?: boolean;
}

/**
 * Catalog Settings → Categories (Mahir 4.1 F-3, contract 5.1, D-12): the
 * branch's item categories; never deleted, made inactive instead. Built from
 * the Categories tab. Mahir 5.2 (mahir-5.2-recipe-tools-contract.md 4): the
 * same panel lists the recipe groups (`config`), embedded in their dialog.
 */
export function CategoriesPanel<T extends NamedListRow = ItemCategory>({
  tabs,
  canManage,
  config = ITEM_CATEGORY_LIST as unknown as NamedListConfig<T>,
  embedded = false,
}: CategoriesPanelProps<T>) {
  const toast = useToast();
  const [singular, plural] = config.noun;
  const columns = useMemo(() => namedListColumns(config, canManage), [config, canManage]);
  const settings = useTableSettings(config.screenId, columns);
  const searchRef = useRef<HTMLInputElement>(null);
  const [categories, setCategories] = useState<T[]>([]);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  // Same default as the UOM tab: inactive entries stay hidden until ticked.
  const [showInactive, setShowInactive] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'create' } | { mode: 'edit'; category: T } | null>(null);
  const [togglingId, setTogglingId] = useState<string>();
  const [toggleError, setToggleError] = useState<string>();

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus(current => (current === 'live' ? 'live' : 'loading'));
      try {
        const result = await config.list();
        if (ignore) return;
        setCategories([...result].sort(byName));
        setStatus('live');
      } catch (err) {
        if (ignore) return;
        setError(describeMasterError(err));
        setStatus('error');
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken, config]);

  const reload = () => setReloadToken(token => token + 1);
  /** ADR-0021 D-01.1: a save puts its own row (the server answer) in place; the list is not read again. */
  const putCategory = (saved: T) => setCategories(current => upsertRow(current, saved).sort(byName));
  const listed = useMemo(() => (showInactive ? categories : categories.filter(category => category.active)), [categories, showInactive]);
  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? listed.filter(category => category.name.toLowerCase().includes(query)) : listed;
  }, [listed, search]);

  async function handleSubmit(values: NamedListPatch) {
    if (dialog?.mode === 'edit') {
      const updated = await config.update(dialog.category.id, values);
      const changes: string[] = [];
      if (values.name !== undefined) changes.push(`${dialog.category.name} → ${updated.name}`);
      if (values.active !== undefined) changes.push(updated.active ? 'Inactive → Active' : 'Active → Inactive');
      toast.success({ title: `${capitalise(singular)} updated`, detail: changes.join(' · ') });
      putCategory(updated);
    } else {
      const created = await config.create({ name: values.name ?? '' });
      toast.success({ title: `${capitalise(singular)} created`, detail: `${created.name} was added.` });
      putCategory(created);
    }
    setDialog(null);
  }

  async function toggleActive(category: T) {
    setTogglingId(category.id);
    setToggleError(undefined);
    try {
      const updated = await config.update(category.id, { active: !category.active });
      toast.success(
        category.active
          ? { title: `${capitalise(singular)} deactivated`, detail: `${category.name} is now inactive.` }
          : { title: `${capitalise(singular)} activated`, detail: `${category.name} is now active.` },
      );
      putCategory(updated);
    } catch (err) {
      setToggleError(`Couldn't ${category.active ? 'deactivate' : 'activate'} ${category.name}: ${describeMasterError(err)}`);
    } finally {
      setTogglingId(undefined);
    }
  }

  const openCreate = () => setDialog({ mode: 'create' });
  const searching = search.trim() !== '';
  const categoriesText = (count: number) => `${count} ${count === 1 ? singular : plural}`;
  const countText = searching ? `${shown.length} of ${categoriesText(listed.length)}` : categoriesText(listed.length);
  const inactiveCount = categories.filter(category => !category.active).length;
  const footerText = `${categoriesText(categories.length)} · ${
    inactiveCount === 0 ? 'all active' : `${inactiveCount} inactive${showInactive ? '' : ' hidden'}`
  } · this branch only`;
  const show = settings.isVisible;

  let body: ReactNode = null;
  if (status === 'loading') body = <LoadingState label={`Loading ${plural}…`} />;
  else if (status === 'error') body = <ErrorState message={error} onRetry={reload} />;
  else if (shown.length === 0) {
    body = (
      <EmptyState
        title={categories.length === 0 ? `No ${plural} yet` : searching ? `No ${plural} match your search` : `No active ${plural}`}
        message={
          categories.length === 0
            ? config.emptyMessage
            : searching
              ? 'Check the spelling or clear the search.'
              : `Tick “Show inactive” to see the inactive ${plural}.`
        }
        action={
          categories.length === 0 && canManage ? (
            <Button size="sm" onClick={openCreate}>
              New {singular}
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel={capitalise(plural)} maxHeight={embedded ? 'calc(100vh - 380px)' : 'calc(100vh - 340px)'}>
        {shown.map(category => (
          <DataRow key={category.id} className={category.active ? '' : 'opacity-60'}>
            {show('category') ? <DataCell className="text-[13.5px]! font-semibold">{category.name}</DataCell> : null}
            {show('items') ? (
              <DataCell align="right" className="tabular-nums text-ink-secondary">
                {config.countOf(category)}
              </DataCell>
            ) : null}
            {show('status') ? (
              <DataCell>
                <ActiveStatusBadge active={category.active} />
              </DataCell>
            ) : null}
            {show('updated') ? <DataCell className="text-ink-secondary">{formatDate(category.updated_at)}</DataCell> : null}
            {show('actions') && canManage ? (
              <DataCell align="right">
                <div className="flex justify-end gap-1.5">
                  <Button
                    size="xs"
                    variant="secondary"
                    aria-label={`Edit ${category.name}`}
                    onClick={() => setDialog({ mode: 'edit', category })}
                  >
                    Edit
                  </Button>
                  <Button
                    size="xs"
                    variant={category.active ? 'danger-text' : 'ghost'}
                    aria-label={`${category.active ? 'Deactivate' : 'Activate'} ${category.name}`}
                    onClick={() => void toggleActive(category)}
                    disabled={togglingId === category.id}
                  >
                    {category.active ? 'Deactivate' : 'Activate'}
                  </Button>
                </div>
              </DataCell>
            ) : null}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  const filters = (
    <>
      <SearchField
        ref={searchRef}
        shortcutHint="/"
        label={`Search ${plural} by name`}
        placeholder={`Search ${plural}`}
        value={search}
        onChange={event => setSearch(event.target.value)}
        onClear={() => setSearch('')}
        className="w-full max-w-[280px] [&_input]:h-9"
      />
      <Checkbox label="Show inactive" checked={showInactive} onChange={setShowInactive} />
    </>
  );

  return (
    <div className="flex flex-col gap-5">
      {embedded ? (
        // In a dialog the toolbar is narrow: the "New …" button sits beside the description, so search and count keep their own line.
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 basis-64 text-[13.5px] text-ink-secondary">{config.description}</p>
          {canManage ? (
            <Button size="sm" onClick={openCreate}>
              New {singular}
            </Button>
          ) : null}
        </div>
      ) : (
        <PageIntro
          title={capitalise(plural)}
          description={config.description}
          actions={canManage ? <Button onClick={openCreate}>New {singular}</Button> : undefined}
        />
      )}

      <div className="rounded-card border border-line bg-canvas shadow-card">
        {tabs}
        {/* In a dialog the toolbar is too narrow for both halves: search and "Show inactive" get a line of their own above the count. */}
        {embedded ? <div className="flex flex-wrap items-center gap-3 px-4 pt-3">{filters}</div> : null}
        <DataTableToolbar
          {...(embedded ? {} : { start: filters })}
          end={
            <>
              {status === 'live' ? <ResultCount>{countText}</ResultCount> : null}
              <ColumnsMenu settings={settings} />
              <DensityToggle settings={settings} />
            </>
          }
        />
        {toggleError ? (
          <p role="alert" className="mx-4 mb-3 rounded-control bg-danger-50 px-3.5 py-2.5 text-[13px] font-medium text-danger-700">
            {toggleError}
          </p>
        ) : null}
        {body}
        {status === 'live' && categories.length > 0 ? (
          <p className="border-t border-line px-4 py-3 text-xs text-ink-muted">{footerText}</p>
        ) : null}
      </div>

      {dialog ? (
        <CategoryFormDialog
          config={config}
          mode={dialog.mode}
          category={dialog.mode === 'edit' ? dialog.category : undefined}
          onSubmit={handleSubmit}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
