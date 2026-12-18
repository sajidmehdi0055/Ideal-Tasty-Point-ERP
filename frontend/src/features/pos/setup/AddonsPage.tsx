import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  LoadMore,
  LoadingState,
  Modal,
  PageIntro,
  SearchField,
  Select,
  Tooltip,
  useToast,
} from '../../../design-system/components';
import { ChevronDownIcon, ChevronRightIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { upsertRow, useDebouncedValue, usePagedList } from '../../../lib/paging';
import { ApiError } from '../../../lib/api-client';
import { addonRule, isLazmi, MAX_SELECT_FLOOR, MAX_SELECT_LIMIT, MIN_SELECT_LIMIT, ruleText, type AddonRule } from '../addon-rules';
import { createAddon, createAddonGroup, listAddonGroups, listItems, saveAddonGroupStudio, updateAddon, updateAddonGroup } from '../api';
import { describePosError, isDuplicateError } from '../messages';
import { formatMoney, moneyInputError, normalizeMoney } from '../money';
import type { AddonGroupRow, AddonRow, MenuItemRow } from '../types';
import { ALL_PAGE } from './item-form-shared';
import { ConfirmSwitchOffDialog, NameFormDialog, type NameFormValues } from './dialogs';
import { activeQuery, SEARCH_DEBOUNCE_MS } from './PlacesPages';
import { plural } from '../../../lib/format';
import { ErrorBanner, nameError, OnOffBadge, parseSortOrder, PosSetupScreen, UrduInput, UrduText, urduValue } from './shared';
import { useMenuVersion } from './use-menu-version';

/**
 * Add-ons studio (`/pos-setup/addons`, docs/engineering/pos-1-contract.md 8.2;
 * Mahir 3.3 mahir-3.3-addons-studio-contract.md D-1, D-2): left the add-on
 * groups, each with its rule text and expandable to its add-ons (dialogs for
 * create / edit, rule included; switching off a group that items offer asks
 * first); right the chosen group's rule and the items that offer it, saved in
 * one request. Prices change on the Prices tab. menu.view sees, menu.manage changes.
 */
export const ADDON_GROUPS_PAGE_SIZE = 100;

type ActiveFilter = 'all' | 'active' | 'off';
const ACTIVE_OPTIONS = [
  { value: 'all', label: 'On and off' },
  { value: 'active', label: 'Active only' },
  { value: 'off', label: 'Switched off only' },
];

type Dialog =
  | { kind: 'new-group' }
  | { kind: 'edit-group'; group: AddonGroupRow }
  | { kind: 'group-off'; group: AddonGroupRow }
  | { kind: 'new-addon'; group: AddonGroupRow }
  | { kind: 'edit-addon'; group: AddonGroupRow; addon: AddonRow };

export function PosAddonsPage() {
  return (
    <PosSetupScreen permissions={['menu.view']} title="the add-ons studio">
      <AddonsScreen />
    </PosSetupScreen>
  );
}

function AddonsScreen() {
  const can = useCan();
  const toast = useToast();
  const canManage = can('menu.manage');
  const canPrice = can('menu.price');
  const [search, setSearch] = useState('');
  const [active, setActive] = useState<ActiveFilter>('all');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /** The rule fields of the group dialog. */
  const [dialogRule, setDialogRule] = useState<AddonRule>(NO_RULE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const items = useActiveItems();
  const [busyId, setBusyId] = useState<string>();
  const [rowError, setRowError] = useState<string>();
  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const reload = useRef<() => void>(() => undefined);
  const version = useMenuVersion(() => reload.current());
  const query = { search: applied, active: activeQuery(active) };
  const list = usePagedList<AddonGroupRow>(
    JSON.stringify(query),
    async cursor => {
      const result = await listAddonGroups({ ...query, limit: ADDON_GROUPS_PAGE_SIZE, cursor });
      version.note(result.menuVersion);
      return result;
    },
    describePosError,
  );
  useLayoutEffect(() => {
    reload.current = list.retry;
  });
  const state = list.state;
  const groups = state.status === 'live' ? state.rows : [];
  const filtered = applied !== '' || active !== 'all';
  const selected = groups.find(group => group.id === selectedId) ?? groups[0];

  function openGroupDialog(next: Dialog & { kind: 'new-group' | 'edit-group' }) {
    setDialogRule(next.kind === 'edit-group' ? addonRule(next.group) : NO_RULE);
    setDialog(next);
  }

  function applySaved(group: AddonGroupRow, menuVersion: string | null) {
    version.note(menuVersion);
    list.patch(rows => upsertRow(rows, group));
  }

  async function run(id: string, action: () => Promise<{ data: AddonGroupRow; menuVersion: string | null }>, done: string) {
    setBusyId(id);
    setRowError(undefined);
    try {
      const { data, menuVersion } = await action();
      applySaved(data, menuVersion);
      toast.success({ title: done });
    } catch (error) {
      setRowError(describePosError(error));
    } finally {
      setBusyId(undefined);
    }
  }

  async function saveGroup(values: NameFormValues) {
    if (dialog?.kind === 'new-group') {
      const rule = sameRule(dialogRule, NO_RULE) ? {} : { min_select: dialogRule.min, max_select: dialogRule.max };
      const { data, menuVersion } = await createAddonGroup({ ...values, ...rule });
      applySaved(data, menuVersion);
      setExpanded(current => new Set(current).add(data.id));
      setSelectedId(data.id);
      toast.success({ title: `${data.name} added` });
    } else if (dialog?.kind === 'edit-group') {
      const group = dialog.group;
      const patch = {
        ...(values.name !== group.name ? { name: values.name } : {}),
        ...(values.name_ur !== group.name_ur ? { name_ur: values.name_ur } : {}),
        ...(values.sort_order !== group.sort_order ? { sort_order: values.sort_order } : {}),
        ...(sameRule(dialogRule, addonRule(group)) ? {} : { min_select: dialogRule.min, max_select: dialogRule.max }),
      };
      if (Object.keys(patch).length > 0) {
        const { data, menuVersion } = await updateAddonGroup(group.id, patch);
        applySaved(data, menuVersion);
        toast.success({ title: `${data.name} saved` });
      }
    }
    setDialog(null);
  }

  const toggle = (id: string) =>
    setExpanded(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading add-ons…" rows={4} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the add-ons" message={state.message} onRetry={list.retry} />;
  else if (groups.length === 0 && !filtered) {
    body = (
      <EmptyState
        title="No add-on groups yet"
        message="Group paid extras, e.g. “Extras” with Extra cheese and Extra sauce, then offer the group on items."
        action={canManage ? <Button onClick={() => openGroupDialog({ kind: 'new-group' })}>Add group</Button> : undefined}
      />
    );
  } else if (groups.length === 0) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Nothing matches your search or filter.</p>;
  else {
    body = (
      <ul className="flex flex-col gap-3">
        {groups.map(group => {
          const open = expanded.has(group.id);
          const isSelected = group.id === selected?.id;
          return (
            <li
              key={group.id}
              data-testid={`addon-group-${group.id}`}
              className={`rounded-card border bg-canvas shadow-card ${isSelected ? 'border-action' : 'border-line'}`}
            >
              <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label={`${open ? 'Hide' : 'Show'} add-ons of ${group.name}`}
                  onClick={() => toggle(group.id)}
                  className="rounded-control p-1 text-ink-muted hover:bg-canvas-hover hover:text-ink"
                >
                  {open ? <ChevronDownIcon className="h-4 w-4" /> : <ChevronRightIcon className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  aria-pressed={isSelected}
                  aria-label={`Open ${group.name} in the studio`}
                  onClick={() => setSelectedId(group.id)}
                  className="min-w-0 flex-1 rounded-control text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  <span className="block font-semibold text-ink">{group.name}</span>
                  <UrduText>{group.name_ur}</UrduText>
                  <span className="block text-[12.5px] font-medium text-ink-secondary" data-testid="addon-rule-text">
                    {ruleText(addonRule(group))}
                  </span>
                  <span className="block text-[12.5px] text-ink-muted">
                    {plural(group.addons.length, 'add-on', 'add-ons')} · offered on {plural(group.item_count, 'item', 'items')}
                  </span>
                </button>
                <OnOffBadge active={group.active} />
                {canManage ? (
                  <div className="flex gap-2">
                    {canPrice ? (
                      <Button size="xs" variant="secondary" onClick={() => setDialog({ kind: 'new-addon', group })} disabled={!group.active}>
                        Add add-on
                      </Button>
                    ) : (
                      <Tooltip content="Needs the price permission">
                        <span tabIndex={0} className="inline-flex">
                          <Button size="xs" variant="secondary" disabled>
                            Add add-on
                          </Button>
                        </span>
                      </Tooltip>
                    )}
                    <Button size="xs" variant="secondary" aria-label={`Edit ${group.name}`} onClick={() => openGroupDialog({ kind: 'edit-group', group })}>
                      Edit
                    </Button>
                    {group.active ? (
                      <Button
                        size="xs"
                        variant="danger-text"
                        loading={busyId === group.id}
                        aria-label={`Switch off ${group.name}`}
                        onClick={() =>
                          group.item_count > 0
                            ? setDialog({ kind: 'group-off', group })
                            : void run(group.id, () => updateAddonGroup(group.id, { active: false }), `${group.name} switched off`)
                        }
                      >
                        Switch off
                      </Button>
                    ) : (
                      <Button
                        size="xs"
                        variant="secondary"
                        loading={busyId === group.id}
                        aria-label={`Switch on ${group.name}`}
                        onClick={() => void run(group.id, () => updateAddonGroup(group.id, { active: true }), `${group.name} switched on`)}
                      >
                        Switch on
                      </Button>
                    )}
                  </div>
                ) : null}
              </div>
              {open ? (
                <ul aria-label={`Add-ons of ${group.name}`} className="divide-y divide-line border-t border-line">
                  {group.addons.length === 0 ? <li className="px-4 py-3 text-[13px] text-ink-muted">No add-ons in this group yet.</li> : null}
                  {group.addons.map(addon => (
                    <li key={addon.id} data-testid={`addon-${addon.id}`} className="flex flex-wrap items-center gap-3 px-4 py-2.5 pl-12">
                      <div className="min-w-0 flex-1">
                        <span className="text-[13px] text-ink">{addon.name}</span>
                        <UrduText>{addon.name_ur}</UrduText>
                      </div>
                      <span className="w-24 text-right text-[13px] tabular-nums text-ink">{formatMoney(addon.price)}</span>
                      <OnOffBadge active={addon.active} />
                      {canManage ? (
                        <div className="flex gap-2">
                          <Button size="xs" variant="secondary" aria-label={`Edit ${addon.name}`} onClick={() => setDialog({ kind: 'edit-addon', group, addon })}>
                            Edit
                          </Button>
                          <Button
                            size="xs"
                            variant={addon.active ? 'danger-text' : 'secondary'}
                            loading={busyId === addon.id}
                            aria-label={`Switch ${addon.active ? 'off' : 'on'} ${addon.name}`}
                            onClick={() =>
                              void run(
                                addon.id,
                                () => updateAddon(group.id, addon.id, { active: !addon.active }),
                                `${addon.name} switched ${addon.active ? 'off' : 'on'}`,
                              )
                            }
                          >
                            {addon.active ? 'Switch off' : 'Switch on'}
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Add-ons studio"
        description="Paid extras (Extra cheese …) in groups. Choose a group to set its rule (kam se kam / zyada se zyada) and the items that offer it."
        actions={canManage && state.status === 'live' && (groups.length > 0 || filtered) ? <Button onClick={() => openGroupDialog({ kind: 'new-group' })}>Add group</Button> : undefined}
      />
      <div className="flex flex-wrap items-end gap-3">
        <SearchField
          label="Search add-ons"
          placeholder="Search group or add-on name"
          value={search}
          onChange={event => setSearch(event.target.value)}
          onClear={() => setSearch('')}
          className="w-[280px]"
        />
        <div className="w-[190px]">
          <Select label="Show" options={ACTIVE_OPTIONS} value={active} onChange={event => setActive(event.target.value as ActiveFilter)} />
        </div>
      </div>
      <ErrorBanner>{rowError}</ErrorBanner>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="flex flex-col gap-3">
          {body}
          {more && groups.length > 0 ? <LoadMore noun="add-on groups" state={more} onLoadMore={list.loadMore} /> : null}
        </div>
        {selected ? (
          <StudioPanel
            key={`${selected.id}:${selected.min_select}:${selected.max_select ?? ''}:${selected.item_ids.join(',')}`}
            group={selected}
            items={items}
            canManage={canManage}
            onSaved={(group, menuVersion) => {
              applySaved(group, menuVersion);
              toast.success({ title: `${group.name} saved` });
            }}
          />
        ) : null}
      </div>

      {dialog?.kind === 'new-group' || dialog?.kind === 'edit-group' ? (
        <NameFormDialog
          title={dialog.kind === 'new-group' ? 'New add-on group' : `Edit ${dialog.group.name}`}
          maxName={80}
          withUrdu
          initial={dialog.kind === 'edit-group' ? dialog.group : undefined}
          submitLabel={dialog.kind === 'new-group' ? 'Add group' : 'Save'}
          extraDirty={!sameRule(dialogRule, dialog.kind === 'edit-group' ? addonRule(dialog.group) : NO_RULE)}
          onSubmit={saveGroup}
          onOpenExisting={(_id, name) => {
            setDialog(null);
            setActive('all');
            setSearch(name);
          }}
          onClose={() => setDialog(null)}
        >
          <RuleFields rule={dialogRule} onChange={setDialogRule} />
        </NameFormDialog>
      ) : null}
      {dialog?.kind === 'group-off' ? (
        <ConfirmSwitchOffDialog
          title={`Switch off ${dialog.group.name}?`}
          message={
            <p>
              {plural(dialog.group.item_count, 'item offers', 'items offer')} this group. Its add-ons will not be offered on the POS until you switch it
              on again.
            </p>
          }
          confirmLabel="Switch off"
          onConfirm={async () => {
            const { data, menuVersion } = await updateAddonGroup(dialog.group.id, { active: false });
            applySaved(data, menuVersion);
            setDialog(null);
            toast.success({ title: `${data.name} switched off` });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'new-addon' || dialog?.kind === 'edit-addon' ? (
        <AddonFormDialog
          group={dialog.group}
          addon={dialog.kind === 'edit-addon' ? dialog.addon : undefined}
          onSaved={(group, menuVersion) => {
            applySaved(group, menuVersion);
            setExpanded(current => new Set(current).add(group.id));
            setDialog(null);
            toast.success({ title: dialog.kind === 'new-addon' ? 'Add-on added' : 'Add-on saved' });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}

function AddonFormDialog({
  group,
  addon,
  onSaved,
  onClose,
}: {
  group: AddonGroupRow;
  addon?: AddonRow | undefined;
  onSaved: (group: AddonGroupRow, menuVersion: string | null) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(addon?.name ?? '');
  const [nameUr, setNameUr] = useState(addon?.name_ur ?? '');
  const [price, setPrice] = useState('');
  const [sort, setSort] = useState(String(addon?.sort_order ?? group.addons.length));
  const [errors, setErrors] = useState<{ name?: string; price?: string; sort?: string }>({});
  const [formError, setFormError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const dirty = name !== (addon?.name ?? '') || nameUr !== (addon?.name_ur ?? '') || price !== '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    const next: typeof errors = {};
    const nameProblem = nameError(name, 80);
    if (nameProblem) next.name = nameProblem;
    if (!addon) {
      const priceProblem = moneyInputError(price);
      if (priceProblem) next.price = priceProblem;
    }
    const order = parseSortOrder(sort);
    if ('error' in order) next.sort = order.error;
    setErrors(next);
    setFormError(undefined);
    if (Object.keys(next).length > 0 || 'error' in order) return;
    setSaving(true);
    try {
      if (!addon) {
        const { data, menuVersion } = await createAddon(group.id, {
          name: name.trim(),
          name_ur: urduValue(nameUr),
          price: normalizeMoney(price)!,
          sort_order: order.value,
        });
        onSaved(data, menuVersion);
      } else {
        const patch = {
          ...(name.trim() !== addon.name ? { name: name.trim() } : {}),
          ...(urduValue(nameUr) !== addon.name_ur ? { name_ur: urduValue(nameUr) } : {}),
          ...(order.value !== addon.sort_order ? { sort_order: order.value } : {}),
        };
        if (Object.keys(patch).length === 0) {
          onClose();
          return;
        }
        const { data, menuVersion } = await updateAddon(group.id, addon.id, patch);
        onSaved(data, menuVersion);
      }
    } catch (error) {
      setSaving(false);
      if (isDuplicateError(error)) setErrors({ name: describePosError(error) });
      else setFormError(describePosError(error));
    }
  }

  return (
    <Modal
      open
      title={addon ? `Edit ${addon.name}` : `New add-on in ${group.name}`}
      onClose={onClose}
      dirty={dirty}
      dismissible={!saving}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="addon-form" loading={saving}>
            {addon ? 'Save' : 'Add add-on'}
          </Button>
        </>
      )}
    >
      <form id="addon-form" noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-4">
        <Input label="Name" required value={name} onChange={event => setName(event.target.value)} error={errors.name} />
        <UrduInput label="Name (Urdu)" value={nameUr} onChange={event => setNameUr(event.target.value)} />
        {addon ? (
          <p className="text-[13px] text-ink-secondary">
            Price: <span className="font-semibold tabular-nums text-ink">{formatMoney(addon.price)}</span> — change prices on the Prices tab.
          </p>
        ) : (
          <Input label="Price" required inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} error={errors.price} />
        )}
        <Input label="Order" inputMode="numeric" value={sort} onChange={event => setSort(event.target.value)} error={errors.sort} />
        <ErrorBanner>{formError}</ErrorBanner>
      </form>
    </Modal>
  );
}

// --- Mahir 3.3: rules and the studio panel ---------------------------------
const NO_RULE: AddonRule = { min: 0, max: null };
const sameRule = (a: AddonRule, b: AddonRule) => a.min === b.min && a.max === b.max;
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, at) => from + at);
const NO_LIMIT = '';

/**
 * "Kam se kam", "Zyada se zyada" (empty = no limit) and "Lazmi chunna" (min ≥ 1; Haan sets 1, Nahi sets 0).
 * Each list offers only values that keep max ≥ min, so a rule shown here is always one the server takes.
 */
function RuleFields({ rule, onChange, disabled = false }: { rule: AddonRule; onChange: (rule: AddonRule) => void; disabled?: boolean }) {
  const minOptions = range(0, Math.min(MIN_SELECT_LIMIT, rule.max ?? MIN_SELECT_LIMIT)).map(value => ({ value: String(value), label: String(value) }));
  const maxOptions = [
    { value: NO_LIMIT, label: 'Koi had nahi' },
    ...range(Math.max(MAX_SELECT_FLOOR, rule.min), MAX_SELECT_LIMIT).map(value => ({ value: String(value), label: String(value) })),
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Select
        label="Kam se kam"
        options={minOptions}
        value={String(rule.min)}
        disabled={disabled}
        onChange={event => onChange({ ...rule, min: Number(event.target.value) })}
      />
      <Select
        label="Zyada se zyada"
        hint="Khaali = koi had nahi"
        options={maxOptions}
        value={rule.max === null ? NO_LIMIT : String(rule.max)}
        disabled={disabled}
        onChange={event => onChange({ ...rule, max: event.target.value === NO_LIMIT ? null : Number(event.target.value) })}
      />
      <Select
        label="Lazmi chunna"
        options={[
          { value: 'yes', label: 'Haan' },
          { value: 'no', label: 'Nahi' },
        ]}
        value={isLazmi(rule) ? 'yes' : 'no'}
        disabled={disabled}
        onChange={event => onChange({ ...rule, min: event.target.value === 'yes' ? 1 : 0 })}
      />
    </div>
  );
}

type ItemsState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: MenuItemRow[] };

/** Every active ITEM of the branch (all pages), for the studio's tick list; deals offer no add-on groups. */
function useActiveItems(): { state: ItemsState; retry: () => void } {
  const [state, setState] = useState<ItemsState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    (async () => {
      const rows: MenuItemRow[] = [];
      let cursor: string | null = null;
      do {
        const result = await listItems({ kind: 'ITEM', active: true, limit: ALL_PAGE, cursor });
        rows.push(...result.rows);
        cursor = result.nextCursor;
      } while (cursor);
      return rows;
    })().then(
      rows => live && setState({ status: 'live', rows }),
      (error: unknown) => live && setState({ status: 'error', message: describePosError(error) }),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt(value => value + 1);
  }, []);
  return { state, retry };
}

/** The studio's right side: the chosen group's rule and "Kin items par", one Save (PUT …/studio). */
function StudioPanel({
  group,
  items,
  canManage,
  onSaved,
}: {
  group: AddonGroupRow;
  items: { state: ItemsState; retry: () => void };
  canManage: boolean;
  onSaved: (group: AddonGroupRow, menuVersion: string | null) => void;
}) {
  const [rule, setRule] = useState<AddonRule>(() => addonRule(group));
  // Insertion order is kept: the group's items first, then the newly ticked ones.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(group.item_ids));
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = !sameRule(rule, addonRule(group)) || ticked.size !== group.item_ids.length || group.item_ids.some(id => !ticked.has(id));
  const rows = useMemo(() => (items.state.status === 'live' ? items.state.rows : []), [items.state]);
  const shownIds = useMemo(() => new Set(rows.map(row => row.id)), [rows]);
  const hiddenTicked = [...ticked].filter(id => !shownIds.has(id)).length;
  const needle = search.trim().toLocaleLowerCase();
  const categories = useMemo(() => {
    const byCategory = new Map<string, { id: string; name: string; items: MenuItemRow[] }>();
    for (const row of rows) {
      const entry = byCategory.get(row.category_id) ?? { id: row.category_id, name: row.category_name, items: [] };
      entry.items.push(row);
      byCategory.set(row.category_id, entry);
    }
    return [...byCategory.values()];
  }, [rows]);
  const matches = (row: MenuItemRow) =>
    needle === '' || row.name.toLocaleLowerCase().includes(needle) || (row.code ?? '').toLocaleLowerCase().includes(needle);

  function toggle(ids: readonly string[], on: boolean) {
    setTicked(current => {
      const next = new Set(current);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  async function save() {
    setSaving(true);
    setError(undefined);
    try {
      const { data, menuVersion } = await saveAddonGroupStudio(group.id, { min_select: rule.min, max_select: rule.max, item_ids: [...ticked] });
      onSaved(data, menuVersion);
    } catch (problem) {
      setSaving(false);
      setError(describePosError(problem));
      // An item gone or switched off meanwhile: the tick list is read again.
      if (problem instanceof ApiError && (problem.code === 'MENU_ITEM_NOT_FOUND' || problem.code === 'MENU_ITEM_INACTIVE')) items.retry();
    }
  }

  let list;
  if (items.state.status === 'loading') list = <LoadingState label="Loading items…" rows={4} />;
  else if (items.state.status === 'error') list = <ErrorState title="Couldn't load the items" message={items.state.message} onRetry={items.retry} />;
  else if (rows.length === 0) list = <p className="px-1 py-4 text-[13px] text-ink-muted">No active items yet.</p>;
  else {
    const shown = categories.map(category => ({ ...category, items: category.items.filter(matches) })).filter(category => category.items.length > 0);
    list =
      shown.length === 0 ? (
        <p className="px-1 py-4 text-[13px] text-ink-muted">No item matches your search.</p>
      ) : (
        <div className="flex max-h-[480px] flex-col gap-3 overflow-y-auto pr-1">
          {shown.map(category => {
            const all = categories.find(entry => entry.id === category.id)!.items.map(row => row.id);
            const allOn = all.every(id => ticked.has(id));
            return (
              <section key={category.id} aria-label={category.name} data-testid={`studio-category-${category.id}`} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-1">
                  <h3 className="text-[12.5px] font-bold uppercase tracking-wide text-ink-secondary">{category.name}</h3>
                  {canManage ? (
                    <Button size="xs" variant="secondary" aria-pressed={allOn} onClick={() => toggle(all, !allOn)}>
                      Poori category: {category.name}
                    </Button>
                  ) : null}
                </div>
                <ul className="grid gap-x-4 sm:grid-cols-2">
                  {category.items.map(row => (
                    <li key={row.id}>
                      <label className="flex cursor-pointer items-center gap-2 py-1 text-[13px] text-ink has-[:disabled]:cursor-default">
                        <input
                          type="checkbox"
                          checked={ticked.has(row.id)}
                          disabled={!canManage}
                          onChange={event => toggle([row.id], event.target.checked)}
                          className="h-4 w-4 accent-action focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                        />
                        <span className="min-w-0 truncate">{row.name}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      );
  }

  return (
    <section aria-label={`Studio: ${group.name}`} data-testid="addon-studio" className="flex flex-col gap-4 rounded-card border border-line bg-canvas p-4 shadow-card">
      <div>
        <h2 className="text-[15px] font-bold text-ink">{group.name}</h2>
        <UrduText>{group.name_ur}</UrduText>
        <p className="text-[12.5px] text-ink-muted">{ruleText(rule)}</p>
      </div>
      <RuleFields rule={rule} onChange={setRule} disabled={!canManage} />
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h3 className="text-[13px] font-semibold text-ink" data-testid="studio-item-count">
            Kin items par ({ticked.size} chune)
          </h3>
          <SearchField
            label="Search items"
            placeholder="Item name or code"
            value={search}
            onChange={event => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            className="w-[240px]"
          />
        </div>
        {hiddenTicked > 0 ? (
          <p className="text-[12px] text-ink-muted">{plural(hiddenTicked, 'switched-off item', 'switched-off items')} also offer this group (kept).</p>
        ) : null}
        {list}
      </div>
      <p className="text-[12.5px] text-ink-secondary">Note: Counter par &ldquo;lazmi&rdquo; group ka add-on chune baghair item cart mein nahi jata.</p>
      <ErrorBanner>{error}</ErrorBanner>
      {canManage ? (
        <div className="flex justify-end">
          <Button onClick={() => void save()} loading={saving} disabled={!dirty}>
            Save
          </Button>
        </div>
      ) : null}
    </section>
  );
}
