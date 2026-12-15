import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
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
import { createAddon, createAddonGroup, listAddonGroups, updateAddon, updateAddonGroup } from '../api';
import { describePosError, isDuplicateError } from '../messages';
import { formatMoney, moneyInputError, normalizeMoney } from '../money';
import type { AddonGroupRow, AddonRow } from '../types';
import { ConfirmSwitchOffDialog, NameFormDialog, type NameFormValues } from './dialogs';
import { activeQuery, SEARCH_DEBOUNCE_MS } from './PlacesPages';
import { plural } from '../../../lib/format';
import { ErrorBanner, nameError, OnOffBadge, parseSortOrder, PosSetupScreen, UrduInput, UrduText, urduValue } from './shared';
import { useMenuVersion } from './use-menu-version';

/**
 * Add-ons (`/pos-setup/addons`, docs/engineering/pos-1-contract.md 8.2): add-on
 * groups, each expandable to its add-ons; dialogs for create / edit; switching
 * off a group that items offer asks first. Prices change on the Prices tab.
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
    <PosSetupScreen permissions={['menu.view']} title="add-ons">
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
      const { data, menuVersion } = await createAddonGroup(values);
      applySaved(data, menuVersion);
      setExpanded(current => new Set(current).add(data.id));
      toast.success({ title: `${data.name} added` });
    } else if (dialog?.kind === 'edit-group') {
      const group = dialog.group;
      const patch = {
        ...(values.name !== group.name ? { name: values.name } : {}),
        ...(values.name_ur !== group.name_ur ? { name_ur: values.name_ur } : {}),
        ...(values.sort_order !== group.sort_order ? { sort_order: values.sort_order } : {}),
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
        action={canManage ? <Button onClick={() => setDialog({ kind: 'new-group' })}>Add group</Button> : undefined}
      />
    );
  } else if (groups.length === 0) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Nothing matches your search or filter.</p>;
  else {
    body = (
      <ul className="flex flex-col gap-3">
        {groups.map(group => {
          const open = expanded.has(group.id);
          return (
            <li key={group.id} data-testid={`addon-group-${group.id}`} className="rounded-card border border-line bg-canvas shadow-card">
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
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-ink">{group.name}</p>
                  <UrduText>{group.name_ur}</UrduText>
                  <p className="text-[12.5px] text-ink-muted">
                    {plural(group.addons.length, 'add-on', 'add-ons')} · offered on {plural(group.item_count, 'item', 'items')}
                  </p>
                </div>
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
                    <Button size="xs" variant="secondary" aria-label={`Edit ${group.name}`} onClick={() => setDialog({ kind: 'edit-group', group })}>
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
        title="Add-ons"
        description="Paid extras (Extra cheese …) in groups; an item offers the groups chosen on its form."
        actions={canManage && state.status === 'live' && (groups.length > 0 || filtered) ? <Button onClick={() => setDialog({ kind: 'new-group' })}>Add group</Button> : undefined}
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
      {body}
      {more && groups.length > 0 ? <LoadMore noun="add-on groups" state={more} onLoadMore={list.loadMore} /> : null}

      {dialog?.kind === 'new-group' || dialog?.kind === 'edit-group' ? (
        <NameFormDialog
          title={dialog.kind === 'new-group' ? 'New add-on group' : `Edit ${dialog.group.name}`}
          maxName={80}
          withUrdu
          initial={dialog.kind === 'edit-group' ? dialog.group : undefined}
          submitLabel={dialog.kind === 'new-group' ? 'Add group' : 'Save'}
          onSubmit={saveGroup}
          onOpenExisting={(_id, name) => {
            setDialog(null);
            setActive('all');
            setSearch(name);
          }}
          onClose={() => setDialog(null)}
        />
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
