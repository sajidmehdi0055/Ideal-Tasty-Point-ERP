import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  PageIntro,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { createPriceGroup, getPriceGroupGrid, listCategories, listPlaces, savePriceGroupPrices, updatePriceGroup } from '../api';
import { describePosError } from '../messages';
import { formatMoney, moneyInputError, normalizeMoney, sameMoney } from '../money';
import { ORDER_TYPE_LABELS, ORDER_TYPES, type OrderType } from '../order-types';
import type { Kind, PriceGroup, PriceGroupGrid, PriceGroupPriceChange, PriceGroupTarget } from '../types';
import { ALL_PAGE, useReference } from './item-form-shared';
import { ErrorBanner, nameError, PosSetupScreen, UrduInput, UrduText, urduValue } from './shared';
import { useMenuVersion } from './use-menu-version';

/**
 * Price groups (`/pos-setup/price-groups`, docs/engineering/mahir-3.6b-price-groups-contract.md 6): the groups
 * (name, order types, on / off) and a grid item × size with the normal price (read only) and one column per group.
 * An empty group cell means "the normal price". Changed cells are yellow; one "Save sab" sends ONE
 * `PUT /api/pos/menu/price-groups/prices` with each cell's shown value as `expected_price`. A 409 PRICE_CHANGED saves
 * nothing: the grid is read again, those cells show the value stored now (marked) and the other edits stay — as the
 * 3.6a bulk grid. Seen with menu.view; groups and prices are changed by an Owner only (PKQ-109 design: "Price group
 * sirf Owner banayega"; the server refuses anyone else). Nothing is shown as saved
 * before the server answers (ADR-0021 D-01.5). Mahir 3.6c (PKQ-135): below the items, an "Add-ons" grid add-on ×
 * group the same way (same cells, same one save); deal choice extras have no group price.
 */
export const PRICE_GROUP_NAME_MAX = 40;

/** A group price cell is a size's (3.6b) or an add-on's (3.6c). */
type CellTarget = 'size' | 'addon';

interface Draft {
  groupId: string;
  target: CellTarget;
  /** The size or add-on id. */
  targetId: string;
  /** The group price the screen showed when the edit started (null = empty). */
  expected: string | null;
  input: string;
}

type GridState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; grid: PriceGroupGrid };

const keyOf = (groupId: string, target: CellTarget, targetId: string) => `${groupId}:${target}:${targetId}`;
const keyOfTarget = (target: PriceGroupTarget) =>
  target.size_id !== undefined ? keyOf(target.group_id, 'size', target.size_id) : keyOf(target.group_id, 'addon', target.addon_id);
const KIND_OPTIONS = [
  { value: '', label: 'Items and deals' },
  { value: 'ITEM', label: 'Items only' },
  { value: 'DEAL', label: 'Deals only' },
];

/** The wire value of a cell: empty -> null (the normal price), otherwise two decimals. */
export function groupCellValue(input: string): string | null {
  return input.trim() === '' ? null : normalizeMoney(input);
}

export function groupCellProblem(input: string): string | null {
  return input.trim() === '' ? null : moneyInputError(input);
}

/** The cell shows what it started from (empty stays empty). */
export function sameGroupCell(input: string, expected: string | null): boolean {
  if (input.trim() === '') return expected === null;
  return expected !== null && sameMoney(input, expected);
}

export function orderTypesText(types: readonly OrderType[]): string {
  return types.length === 0 ? 'No order type' : types.map(type => ORDER_TYPE_LABELS[type]).join(', ');
}

export function PosPriceGroupsPage() {
  return (
    <PosSetupScreen permissions={['menu.view']} title="price groups">
      <PriceGroupsScreen />
    </PosSetupScreen>
  );
}

function PriceGroupsScreen() {
  const can = useCan();
  const user = useCurrentUser();
  const toast = useToast();
  // PKQ-109: only an Owner makes, switches and prices groups (the server checks the same).
  const canPrice = can('menu.price') && user.role === 'OWNER';
  const [categoryId, setCategoryId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [kind, setKind] = useState<'' | Kind>('');
  const [loaded, setLoaded] = useState<{ key: string; state: GridState } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [conflicts, setConflicts] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [editing, setEditing] = useState<PriceGroup | 'new' | null>(null);
  const categories = useReference(() => listCategories({ active: true, limit: ALL_PAGE }));
  const departments = useReference(() => listPlaces('departments', { active: true, limit: ALL_PAGE }));
  const reload = useRef<() => void>(() => undefined);
  const version = useMenuVersion(() => reload.current());
  const note = version.note;
  const key = JSON.stringify({ categoryId, departmentId, kind });

  useEffect(() => {
    let ignore = false;
    getPriceGroupGrid({ category_id: categoryId || undefined, department_id: departmentId || undefined, kind: kind || undefined }).then(
      ({ data, menuVersion }) => {
        if (ignore) return;
        note(menuVersion);
        setLoaded({ key, state: { status: 'live', grid: data } });
      },
      error => {
        if (!ignore) setLoaded({ key, state: { status: 'error', message: describePosError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [categoryId, departmentId, kind, key, note, refresh]);
  useLayoutEffect(() => {
    reload.current = () => setRefresh(token => token + 1);
  });

  // A new filter shows "loading" until its rows arrive; a reload of the same filter keeps the rows meanwhile.
  const state: GridState = loaded && loaded.key === key ? loaded.state : { status: 'loading' };
  const grid = state.status === 'live' ? state.grid : null;
  const groups = grid?.groups ?? [];
  const pending = Object.values(drafts);
  const invalid = pending.some(draft => groupCellProblem(draft.input) !== null);
  const hasAddons = (grid?.addon_groups ?? []).some(addonGroup => addonGroup.addons.length > 0);

  function edit(groupId: string, target: CellTarget, targetId: string, stored: string | null, input: string) {
    const cell = keyOf(groupId, target, targetId);
    setDrafts(current => {
      const next = { ...current };
      const expected = current[cell] ? current[cell].expected : stored;
      if (sameGroupCell(input, expected)) delete next[cell];
      else next[cell] = { groupId, target, targetId, expected, input };
      return next;
    });
  }

  async function save() {
    if (pending.length === 0 || invalid) return;
    setSaving(true);
    setSaveError(undefined);
    const changes: PriceGroupPriceChange[] = pending.map(draft => ({
      ...(draft.target === 'size' ? { group_id: draft.groupId, size_id: draft.targetId } : { group_id: draft.groupId, addon_id: draft.targetId }),
      price: groupCellValue(draft.input),
      expected_price: draft.expected,
    }));
    try {
      const { data, menuVersion } = await savePriceGroupPrices(changes);
      version.note(data.menu_version || menuVersion);
      setDrafts({});
      setConflicts(new Set());
      const count = data.changed.length;
      toast.success({ title: count === 0 ? 'Nothing was different — nothing saved' : `Saved ${count} group ${count === 1 ? 'price' : 'prices'}` });
      reload.current();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PRICE_CHANGED' && Array.isArray(error.details?.targets)) {
        const targets = error.details.targets as PriceGroupTarget[];
        const keys = new Set(targets.map(keyOfTarget));
        // Nothing was saved. Those cells show the value stored now (the grid is read again); the other edits stay.
        setDrafts(current => Object.fromEntries(Object.entries(current).filter(([cell]) => !keys.has(cell))));
        setConflicts(keys);
        setSaveError(
          `Someone else changed ${targets.length === 1 ? 'a group price' : `${targets.length} group prices`} while you were editing. Nothing was saved. The marked cells show the price now — check, then save again. (409 · PRICE_CHANGED)`,
        );
        reload.current();
      } else {
        setSaveError(describePosError(error));
      }
    } finally {
      setSaving(false);
    }
  }

  const categoryOptions = [{ value: '', label: 'All categories' }, ...categories.map(category => ({ value: category.id, label: category.name }))];
  const departmentOptions = [{ value: '', label: 'All departments' }, ...departments.map(department => ({ value: department.id, label: department.name }))];

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading price groups…" />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load price groups" message={state.message} onRetry={() => reload.current()} />;
  else if (groups.length === 0) {
    body = (
      <EmptyState
        title="No price groups yet"
        message="Every order type sells at the normal price. Add a group (e.g. Delivery) to give its order types their own prices."
      />
    );
  } else if (grid && grid.rows.length === 0 && hasAddons && !(categoryId || departmentId || kind)) {
    body = null;
  } else if (grid && grid.rows.length === 0) {
    body = categoryId || departmentId || kind
      ? <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Nothing matches the filter.</p>
      : <EmptyState title="No items or deals yet" message="Add items on the Menu tab; they appear here to price per group." />;
  } else if (grid) {
    body = <GroupGrid grid={grid} canPrice={canPrice} drafts={drafts} conflicts={conflicts} onEdit={edit} />;
  }

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Price groups"
        description="Give order types their own prices. An empty group price sells at the normal price. Every change is recorded on the Menu changes tab."
        actions={canPrice ? <Button onClick={() => setEditing('new')}>Add price group</Button> : undefined}
      />
      {groups.length > 0 ? <GroupList groups={groups} canPrice={canPrice} onEdit={group => setEditing(group)} /> : null}
      {groups.length > 0 ? (
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-[220px]">
            <Select label="Category" options={categoryOptions} value={categoryId} onChange={event => setCategoryId(event.target.value)} />
          </div>
          <div className="w-[220px]">
            <Select label="Department" options={departmentOptions} value={departmentId} onChange={event => setDepartmentId(event.target.value)} />
          </div>
          <div className="w-[180px]">
            <Select label="Kind" options={KIND_OPTIONS} value={kind} onChange={event => setKind(event.target.value as '' | Kind)} />
          </div>
        </div>
      ) : null}
      <ErrorBanner>{saveError}</ErrorBanner>
      {grid?.truncated ? (
        <p role="status" className="text-[13px] text-warning-700">
          Only the first 1,000 items are shown. Pick a category or department to see the rest.
        </p>
      ) : null}
      <div className="min-w-0 overflow-x-auto">{body}</div>
      {grid && groups.length > 0 && hasAddons ? (
        <section aria-label="Add-on prices" className="flex flex-col gap-2">
          <h2 className="text-[15px] font-semibold text-ink">Add-ons</h2>
          <p className="text-[13px] text-ink-muted">An empty group price sells the add-on at its normal price. Deal choice extras keep their normal price.</p>
          <div className="min-w-0 overflow-x-auto">
            <AddonGrid grid={grid} canPrice={canPrice} drafts={drafts} conflicts={conflicts} onEdit={edit} />
          </div>
        </section>
      ) : null}
      {pending.length > 0 ? (
        <div
          data-testid="price-groups-footer"
          className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 rounded-card border border-warning-600 bg-warning-50 px-4 py-3"
        >
          <span className="text-[13px] font-semibold text-ink">
            {pending.length} {pending.length === 1 ? 'tabdeeli' : 'tabdeeliyan'} (peeli cells)
          </span>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => { setDrafts({}); setSaveError(undefined); }} disabled={saving}>
              Chhoro
            </Button>
            <Button onClick={() => void save()} disabled={invalid} loading={saving}>
              Save sab
            </Button>
          </div>
        </div>
      ) : null}
      {editing ? (
        <GroupDialog
          group={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved, menuVersion) => {
            version.note(menuVersion);
            setEditing(null);
            toast.success({ title: `Saved ${saved.name}` });
            reload.current();
          }}
        />
      ) : null}
    </div>
  );
}

function GroupList({ groups, canPrice, onEdit }: { groups: PriceGroup[]; canPrice: boolean; onEdit: (group: PriceGroup) => void }) {
  return (
    <Table>
      <TableHead>
        <TableRow>
          <TableHeaderCell>Group</TableHeaderCell>
          <TableHeaderCell>Order types</TableHeaderCell>
          <TableHeaderCell className="w-24 text-right">Prices</TableHeaderCell>
          <TableHeaderCell className="w-20">Status</TableHeaderCell>
          {canPrice ? <TableHeaderCell className="w-20" /> : null}
        </TableRow>
      </TableHead>
      <TableBody>
        {groups.map(group => (
          <tr key={group.id} data-testid={`price-group-${group.id}`} className="border-t border-line">
            <TableCell>
              <span className="font-semibold">{group.name}</span>
              <UrduText>{group.name_ur}</UrduText>
            </TableCell>
            <TableCell>{orderTypesText(group.order_types)}</TableCell>
            <TableCell className="text-right tabular-nums">{group.price_count}</TableCell>
            <TableCell>{group.active ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}</TableCell>
            {canPrice ? (
              <TableCell>
                <Button variant="secondary" size="sm" onClick={() => onEdit(group)}>
                  Edit
                </Button>
              </TableCell>
            ) : null}
          </tr>
        ))}
      </TableBody>
    </Table>
  );
}

const cellClass = (changed: boolean, problem: boolean, conflict: boolean) =>
  `h-8 w-28 min-w-0 rounded-control border px-2 text-right text-[13px] tabular-nums outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
    problem ? 'border-danger-600' : changed ? 'border-warning-600 bg-warning-50 font-semibold' : conflict ? 'border-warning-600' : 'border-line-strong'
  }`;

interface GridProps {
  grid: PriceGroupGrid;
  canPrice: boolean;
  drafts: Record<string, Draft>;
  conflicts: Set<string>;
  onEdit: (groupId: string, target: CellTarget, targetId: string, stored: string | null, input: string) => void;
}

/** One group price cell (a size's or an add-on's): an input for an Owner, else the stored price or "—". */
function GroupPriceCell({ group, target, targetId, normal, stored, label, canPrice, drafts, conflicts, onEdit }: Omit<GridProps, 'grid'> & {
  group: PriceGroup; target: CellTarget; targetId: string; normal: string; stored: string | null; label: string;
}) {
  const cell = keyOf(group.id, target, targetId);
  const draft = drafts[cell];
  const problem = draft ? groupCellProblem(draft.input) : null;
  return (
    <TableCell className="text-right">
      {canPrice ? (
        <div className="flex flex-col items-end gap-0.5">
          <input
            aria-label={label}
            inputMode="decimal"
            placeholder={formatMoney(normal)}
            value={draft ? draft.input : stored ?? ''}
            onChange={event => onEdit(group.id, target, targetId, stored, event.target.value)}
            aria-invalid={problem ? true : undefined}
            className={cellClass(Boolean(draft), Boolean(problem), conflicts.has(cell))}
          />
          {problem ? (
            <span role="alert" className="text-[11px] font-medium text-danger-600">
              {problem}
            </span>
          ) : null}
          {draft && !problem ? (
            <span className="text-[11px] text-ink-muted">was {draft.expected === null ? 'empty (normal)' : formatMoney(draft.expected)}</span>
          ) : null}
          {conflicts.has(cell) && !draft ? <span className="text-[11px] font-semibold text-warning-700">Changed by someone else</span> : null}
        </div>
      ) : (
        <span aria-label={label} className={`tabular-nums ${stored === null ? 'text-ink-muted' : ''}`}>
          {stored === null ? '—' : formatMoney(stored)}
        </span>
      )}
    </TableCell>
  );
}

function GroupHeaders({ groups }: { groups: PriceGroup[] }) {
  return groups.map(group => (
    <TableHeaderCell key={group.id} className="w-32 text-right">
      {group.name}
      {group.active ? null : <span className="ml-1 text-[11px] font-normal text-ink-muted">(off)</span>}
    </TableHeaderCell>
  ));
}

function GroupGrid({ grid, ...cells }: GridProps) {
  return (
    <Table>
      <TableHead>
        <TableRow>
          <TableHeaderCell className="min-w-[180px]">Item</TableHeaderCell>
          <TableHeaderCell className="min-w-[110px]">Size</TableHeaderCell>
          <TableHeaderCell className="w-28 text-right">Normal Rs</TableHeaderCell>
          <GroupHeaders groups={grid.groups} />
        </TableRow>
      </TableHead>
      <TableBody>
        {grid.rows.flatMap(row =>
          row.sizes.map((size, index) => (
            <tr key={size.id} data-testid={`group-row-${size.id}`} className="border-t border-line align-top">
              {index === 0 ? (
                <TableCell rowSpan={row.sizes.length}>
                  <span className="font-semibold">{row.name}</span>
                  {row.kind === 'DEAL' ? <Badge className="ml-1">Deal</Badge> : null}
                </TableCell>
              ) : null}
              <TableCell>{size.name}</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(size.price)}</TableCell>
              {grid.groups.map(group => (
                <GroupPriceCell key={group.id} {...cells} group={group} target="size" targetId={size.id} normal={size.price}
                  stored={size.group_prices[group.id] ?? null} label={`${row.name} ${size.name} ${group.name} price`} />
              ))}
            </tr>
          )),
        )}
      </TableBody>
    </Table>
  );
}

/** Mahir 3.6c: add-on group × add-on with the normal price (read only) and one column per price group. */
function AddonGrid({ grid, ...cells }: GridProps) {
  const groups = grid.addon_groups.filter(addonGroup => addonGroup.addons.length > 0);
  return (
    <Table>
      <TableHead>
        <TableRow>
          <TableHeaderCell className="min-w-[180px]">Add-on group</TableHeaderCell>
          <TableHeaderCell className="min-w-[110px]">Add-on</TableHeaderCell>
          <TableHeaderCell className="w-28 text-right">Normal Rs</TableHeaderCell>
          <GroupHeaders groups={grid.groups} />
        </TableRow>
      </TableHead>
      <TableBody>
        {groups.flatMap(addonGroup =>
          addonGroup.addons.map((addon, index) => (
            <tr key={addon.id} data-testid={`group-addon-row-${addon.id}`} className="border-t border-line align-top">
              {index === 0 ? (
                <TableCell rowSpan={addonGroup.addons.length}>
                  <span className="font-semibold">{addonGroup.name}</span>
                  {addonGroup.active ? null : <Badge className="ml-1">Off</Badge>}
                </TableCell>
              ) : null}
              <TableCell>
                {addon.name}
                {addon.active ? null : <span className="ml-1 text-[11px] text-ink-muted">(off)</span>}
              </TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(addon.price)}</TableCell>
              {grid.groups.map(price => (
                <GroupPriceCell key={price.id} {...cells} group={price} target="addon" targetId={addon.id} normal={addon.price}
                  stored={addon.group_prices[price.id] ?? null} label={`${addonGroup.name} ${addon.name} ${price.name} price`} />
              ))}
            </tr>
          )),
        )}
      </TableBody>
    </Table>
  );
}

/** Add / edit a group: name, Urdu name, order-type ticks, on / off. */
function GroupDialog({ group, onClose, onSaved }: { group: PriceGroup | null; onClose: () => void; onSaved: (group: PriceGroup, menuVersion: string | null) => void }) {
  const [name, setName] = useState(group?.name ?? '');
  const [nameUr, setNameUr] = useState(group?.name_ur ?? '');
  const [types, setTypes] = useState<OrderType[]>(group ? [...group.order_types] : []);
  const [active, setActive] = useState(group?.active ?? true);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const problem = nameError(name, PRICE_GROUP_NAME_MAX);
  const urduProblem = nameUr.trim().length > PRICE_GROUP_NAME_MAX ? `Use at most ${PRICE_GROUP_NAME_MAX} characters.` : undefined;
  const dirty = group
    ? name !== group.name || nameUr !== (group.name_ur ?? '') || active !== group.active || [...types].sort().join() !== [...group.order_types].sort().join()
    : name !== '' || nameUr !== '' || types.length > 0 || !active;

  async function submit() {
    setTouched(true);
    if (problem || urduProblem) return;
    setSaving(true);
    setError(undefined);
    const body = { name: name.trim(), name_ur: urduValue(nameUr), order_types: ORDER_TYPES.filter(type => types.includes(type)), active };
    try {
      const { data, menuVersion } = group ? await updatePriceGroup(group.id, body) : await createPriceGroup(body);
      onSaved(data, menuVersion);
    } catch (caught) {
      setError(describePosError(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      title={group ? `Edit ${group.name}` : 'Add price group'}
      onClose={onClose}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} loading={saving}>
            Save
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <ErrorBanner>{error}</ErrorBanner>
        <Input label="Name" required value={name} maxLength={PRICE_GROUP_NAME_MAX + 20} onChange={event => setName(event.target.value)} error={touched ? problem : undefined} />
        <UrduInput label="Urdu name" value={nameUr} onChange={event => setNameUr(event.target.value)} error={urduProblem} />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-[13px] font-medium text-ink">Order types (each in one group that is on)</legend>
          {ORDER_TYPES.map(type => (
            <Checkbox
              key={type}
              label={ORDER_TYPE_LABELS[type]}
              checked={types.includes(type)}
              onChange={checked => setTypes(current => (checked ? [...current, type] : current.filter(other => other !== type)))}
            />
          ))}
        </fieldset>
        <Checkbox label="On (its prices are used at the Counter)" checked={active} onChange={setActive} />
      </div>
    </Modal>
  );
}
