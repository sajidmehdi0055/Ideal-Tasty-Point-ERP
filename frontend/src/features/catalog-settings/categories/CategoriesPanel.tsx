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
import { createItemCategory, listItemCategories, updateItemCategory } from './api';
import { CategoryFormDialog } from './CategoryFormDialog';
import type { ItemCategory, ItemCategoryPatch } from './types';

type Status = 'loading' | 'live' | 'error';

/** Categories columns (screenId 'item-categories'). Category and Actions can never be hidden. */
export const CATEGORY_COLUMNS: readonly ColumnDef[] = [
  { id: 'category', label: 'Category', required: true, minWidth: 180 },
  { id: 'items', label: 'Items', minWidth: 80, defaultWidth: 110, align: 'right' },
  { id: 'status', label: 'Status', minWidth: 100, defaultWidth: 160 },
  { id: 'updated', label: 'Last changed', minWidth: 120, defaultWidth: 160 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 180, defaultWidth: 220, align: 'right', resizable: false },
];
/** Without `item.edit` there are no row actions, so no Actions column. */
export const CATEGORY_COLUMNS_READ_ONLY: readonly ColumnDef[] = CATEGORY_COLUMNS.filter(column => column.id !== 'actions');

interface CategoriesPanelProps {
  /** Catalog Settings tab strip, shown at the top of the table card. */
  tabs?: ReactNode;
  /** `item.edit` (contract 5.1): New category, Edit (rename), Activate / Deactivate. */
  canManage: boolean;
}

/**
 * Catalog Settings → Categories (Mahir 4.1 F-3, contract 5.1, D-12): the
 * branch's item categories; never deleted, made inactive instead. Built from
 * the Categories tab.
 */
export function CategoriesPanel({ tabs, canManage }: CategoriesPanelProps) {
  const toast = useToast();
  const settings = useTableSettings('item-categories', canManage ? CATEGORY_COLUMNS : CATEGORY_COLUMNS_READ_ONLY);
  const searchRef = useRef<HTMLInputElement>(null);
  const [categories, setCategories] = useState<ItemCategory[]>([]);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  // Same default as the UOM tab: inactive entries stay hidden until ticked.
  const [showInactive, setShowInactive] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'create' } | { mode: 'edit'; category: ItemCategory } | null>(null);
  const [togglingId, setTogglingId] = useState<string>();
  const [toggleError, setToggleError] = useState<string>();

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus(current => (current === 'live' ? 'live' : 'loading'));
      try {
        const result = await listItemCategories();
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
  }, [reloadToken]);

  const reload = () => setReloadToken(token => token + 1);
  /** ADR-0021 D-01.1: a save puts its own row (the server answer) in place; the list is not read again. */
  const putCategory = (saved: ItemCategory) => setCategories(current => upsertRow(current, saved).sort(byName));
  const listed = useMemo(() => (showInactive ? categories : categories.filter(category => category.active)), [categories, showInactive]);
  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? listed.filter(category => category.name.toLowerCase().includes(query)) : listed;
  }, [listed, search]);

  async function handleSubmit(values: ItemCategoryPatch) {
    if (dialog?.mode === 'edit') {
      const updated = await updateItemCategory(dialog.category.id, values);
      const changes: string[] = [];
      if (values.name !== undefined) changes.push(`${dialog.category.name} → ${updated.name}`);
      if (values.active !== undefined) changes.push(updated.active ? 'Inactive → Active' : 'Active → Inactive');
      toast.success({ title: 'Category updated', detail: changes.join(' · ') });
      putCategory(updated);
    } else {
      const created = await createItemCategory({ name: values.name ?? '' });
      toast.success({ title: 'Category created', detail: `${created.name} was added.` });
      putCategory(created);
    }
    setDialog(null);
  }

  async function toggleActive(category: ItemCategory) {
    setTogglingId(category.id);
    setToggleError(undefined);
    try {
      const updated = await updateItemCategory(category.id, { active: !category.active });
      toast.success(
        category.active
          ? { title: 'Category deactivated', detail: `${category.name} is now inactive.` }
          : { title: 'Category activated', detail: `${category.name} is now active.` },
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
  const categoriesText = (count: number) => `${count} ${count === 1 ? 'category' : 'categories'}`;
  const countText = searching ? `${shown.length} of ${categoriesText(listed.length)}` : categoriesText(listed.length);
  const inactiveCount = categories.filter(category => !category.active).length;
  const footerText = `${categoriesText(categories.length)} · ${
    inactiveCount === 0 ? 'all active' : `${inactiveCount} inactive${showInactive ? '' : ' hidden'}`
  } · this branch only`;
  const show = settings.isVisible;

  let body: ReactNode = null;
  if (status === 'loading') body = <LoadingState label="Loading categories…" />;
  else if (status === 'error') body = <ErrorState message={error} onRetry={reload} />;
  else if (shown.length === 0) {
    body = (
      <EmptyState
        title={categories.length === 0 ? 'No categories yet' : searching ? 'No categories match your search' : 'No active categories'}
        message={
          categories.length === 0
            ? 'Add categories to group your items, for example Dairy or Spices.'
            : searching
              ? 'Check the spelling or clear the search.'
              : 'Tick “Show inactive” to see the inactive categories.'
        }
        action={
          categories.length === 0 && canManage ? (
            <Button size="sm" onClick={openCreate}>
              New category
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Categories" maxHeight="calc(100vh - 340px)">
        {shown.map(category => (
          <DataRow key={category.id} className={category.active ? '' : 'opacity-60'}>
            {show('category') ? <DataCell className="text-[13.5px]! font-semibold">{category.name}</DataCell> : null}
            {show('items') ? (
              <DataCell align="right" className="tabular-nums text-ink-secondary">
                {category.item_count}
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

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Categories"
        description="Groups for the items of this branch. Names are unique; a category is never deleted, only made inactive."
        actions={canManage ? <Button onClick={openCreate}>New category</Button> : undefined}
      />

      <div className="rounded-card border border-line bg-canvas shadow-card">
        {tabs}
        <DataTableToolbar
          start={
            <>
              <SearchField
                ref={searchRef}
                shortcutHint="/"
                label="Search categories by name"
                placeholder="Search categories"
                value={search}
                onChange={event => setSearch(event.target.value)}
                onClear={() => setSearch('')}
                className="w-full max-w-[280px] [&_input]:h-9"
              />
              <Checkbox label="Show inactive" checked={showInactive} onChange={setShowInactive} />
            </>
          }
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
          mode={dialog.mode}
          category={dialog.mode === 'edit' ? dialog.category : undefined}
          onSubmit={handleSubmit}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
