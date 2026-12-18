import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  Checkbox,
  ErrorState,
  Input,
  LoadingState,
  NoAccessState,
  PageIntro,
  Select,
  useToast,
  type SelectOption,
} from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { ApiError } from '../../../lib/api-client';
import {
  addSize,
  createMenuItem,
  getMenuItem,
  listAddonGroups,
  listCategories,
  listPlaces,
  savePrices,
  setDealParts,
  setItemAddonGroups,
  updateMenuItem,
  updateSize,
} from '../api';
import { describePosError, existingIdOf, invalidPartIndexes, NOT_SELLABLE_TEXT } from '../messages';
import { formatMoney, moneyInputError, normalizeMoney, sameMoney } from '../money';
import type { AddonGroupRow, CategoryRow, CreateDeal, CreateItem, DepartmentRow, ItemPatch, Kind, MenuItem, MenuSize, PriceChangedTarget } from '../types';
import { ConfirmSwitchOffDialog } from './dialogs';
import { emptyPart, PartsEditor, partsFromDeal, partsSignature, partsToInput, validateParts, type PartDraft } from './PartsEditor';
import { ChangedElsewhereBar } from '../../../lib/changed-elsewhere-bar';
import { plural } from '../../../lib/format';
import { ErrorBanner, MenuStatusBadge, nameError, parseSortOrder, PosSetupScreen, UrduInput, UrduText, urduValue } from './shared';
import { useMenuVersion } from './use-menu-version';
import { AddSizeFromVariants } from './VariantPicker';
import type { VariantRow } from '../types';

/**
 * Item and deal form (docs/engineering/pos-1-contract.md 8.2): one page for
 * `/pos-setup/menu/new|:id` (ITEM) and `/pos-setup/deals/new|:id` (DEAL).
 * Create = one POST, then the edit page shows the answer (no refetch). On
 * edit every section saves on its own and the answer replaces the item.
 */
export const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,19}$/;
const ALL_PAGE = 500;
const MAX_SIZES = 20;

const basePath = (kind: Kind) => (kind === 'ITEM' ? '/pos-setup/menu' : '/pos-setup/deals');

export function PosItemFormPage() {
  const location = useLocation();
  const kind: Kind = location.pathname.startsWith('/pos-setup/deals') ? 'DEAL' : 'ITEM';
  const { id } = useParams();
  return (
    <PosSetupScreen permissions={['menu.view']} title={kind === 'ITEM' ? 'the menu' : 'deals'}>
      {id ? <EditItem key={id} kind={kind} id={id} /> : <CreateItemForm key={kind} kind={kind} />}
    </PosSetupScreen>
  );
}

// --- Reference lists ---------------------------------------------------------
function useReference<T>(load: () => Promise<{ rows: T[] }>, enabled = true): T[] {
  const [rows, setRows] = useState<T[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let ignore = false;
    load()
      .then(result => {
        if (!ignore) setRows(result.rows);
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
    // The loaders are module functions with fixed arguments: load once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return rows;
}

/** Active records, plus the current one (even if switched off) so the form shows it (8.2). */
function choiceOptions(rows: { id: string; name: string; active: boolean }[], current: string | null, placeholder: string): SelectOption[] {
  return [
    { value: '', label: placeholder, disabled: true },
    ...rows.filter(row => row.active || row.id === current).map(row => ({ value: row.id, label: row.active ? row.name : `${row.name} (off)` })),
  ];
}

function BackLink({ kind }: { kind: Kind }) {
  return (
    <Link to={basePath(kind)} className="text-[13px] font-semibold text-ink-secondary hover:text-ink">
      ← {kind === 'ITEM' ? 'Back to the menu' : 'Back to deals'}
    </Link>
  );
}

// --- Header fields ------------------------------------------------------------
interface HeaderValues {
  name: string;
  nameUr: string;
  code: string;
  categoryId: string;
  departmentId: string;
  sort: string;
}
type HeaderErrors = Partial<Record<keyof HeaderValues, string>>;

function validateHeader(values: HeaderValues, kind: Kind): HeaderErrors {
  const errors: HeaderErrors = {};
  const name = nameError(values.name, 120);
  if (name) errors.name = name;
  if (values.nameUr.trim().length > 120) errors.nameUr = 'Use at most 120 characters.';
  if (values.code.trim() !== '' && !CODE_PATTERN.test(values.code.trim())) {
    errors.code = 'Up to 20 letters, digits or . _ / - (starting with a letter or digit).';
  }
  if (!values.categoryId) errors.categoryId = 'Choose a category.';
  if (kind === 'ITEM' && !values.departmentId) errors.departmentId = 'Choose a department — it decides which kitchen gets the slip.';
  const sort = parseSortOrder(values.sort);
  if ('error' in sort) errors.sort = sort.error;
  return errors;
}

/** Server refusals that belong to one header field. */
function headerFieldError(error: unknown): HeaderErrors | null {
  if (!(error instanceof ApiError)) return null;
  const message = describePosError(error);
  switch (error.code) {
    case 'DUPLICATE_MENU_ITEM_NAME':
      return { name: message };
    case 'DUPLICATE_MENU_ITEM_CODE':
      return { code: message };
    case 'DEPARTMENT_REQUIRED':
    case 'DEPARTMENT_INACTIVE':
    case 'POS_DEPARTMENT_NOT_FOUND':
      return { departmentId: message };
    case 'MENU_CATEGORY_INACTIVE':
    case 'MENU_CATEGORY_NOT_FOUND':
      return { categoryId: message };
    default:
      return null;
  }
}

function HeaderFields({
  kind,
  values,
  errors,
  onChange,
  categories,
  departments,
  current,
  readOnly,
}: {
  kind: Kind;
  values: HeaderValues;
  errors: HeaderErrors;
  onChange: (change: Partial<HeaderValues>) => void;
  categories: CategoryRow[];
  departments: DepartmentRow[];
  current?: { categoryId: string; departmentId: string | null };
  readOnly: boolean;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Input label="Name" required value={values.name} disabled={readOnly} onChange={event => onChange({ name: event.target.value })} error={errors.name} />
      <UrduInput label="Name (Urdu)" value={values.nameUr} disabled={readOnly} onChange={event => onChange({ nameUr: event.target.value })} error={errors.nameUr} />
      <Input label="Code" hint="Optional, e.g. PZ-01" value={values.code} disabled={readOnly} onChange={event => onChange({ code: event.target.value })} error={errors.code} />
      <Select
        label="Category"
        required
        options={choiceOptions(categories, current?.categoryId ?? null, 'Choose a category')}
        value={values.categoryId}
        disabled={readOnly}
        onChange={event => onChange({ categoryId: event.target.value })}
        error={errors.categoryId}
      />
      {kind === 'ITEM' ? (
        <Select
          label="Department"
          required
          options={choiceOptions(departments, current?.departmentId ?? null, 'Choose a department')}
          value={values.departmentId}
          disabled={readOnly}
          onChange={event => onChange({ departmentId: event.target.value })}
          error={errors.departmentId}
        />
      ) : null}
      <Input
        label="Order"
        hint="Lower numbers come first (0 – 9999)."
        inputMode="numeric"
        value={values.sort}
        disabled={readOnly}
        onChange={event => onChange({ sort: event.target.value })}
        error={errors.sort}
      />
    </div>
  );
}

function Section({
  title,
  description,
  children,
  actions,
}: {
  title: string;
  description?: string | undefined;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-4 rounded-card border border-line bg-canvas p-4 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-bold text-ink">{title}</h3>
          {description ? <p className="text-[13px] text-ink-secondary">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

// --- Add-on group chips -------------------------------------------------------
function AddonChips({
  groups,
  selected,
  onToggle,
  readOnly,
  busy,
}: {
  groups: AddonGroupRow[];
  selected: { id: string; name: string; active: boolean }[];
  onToggle: (groupId: string) => void;
  readOnly: boolean;
  busy?: boolean;
}) {
  const selectedIds = new Set(selected.map(entry => entry.id));
  const shown = [
    ...selected,
    ...groups.filter(group => group.active && !selectedIds.has(group.id)).map(group => ({ id: group.id, name: group.name, active: true })),
  ];
  if (shown.length === 0) return <p className="text-[13px] text-ink-muted">No add-on groups yet — add them on the Add-ons tab.</p>;
  return (
    <div role="group" aria-label="Add-on groups" aria-busy={busy || undefined} className="flex flex-wrap gap-2">
      {shown.map(group => {
        const on = selectedIds.has(group.id);
        return (
          <button
            key={group.id}
            type="button"
            aria-pressed={on}
            disabled={readOnly || busy || (!on && !group.active)}
            onClick={() => onToggle(group.id)}
            className={`rounded-full border px-3 py-1 text-[12.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              on ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink-secondary hover:bg-canvas-hover'
            }`}
          >
            {group.name}
            {!group.active ? ' (off)' : ''}
          </button>
        );
      })}
    </div>
  );
}

// --- Create ---------------------------------------------------------------------
interface SizeDraft {
  key: string;
  name: string;
  nameUr: string;
  price: string;
  /** Mahir 3.1 (D-3): the variant the name was copied from (sent as `variant_id`), or null for a typed name. */
  variantId: string | null;
}
let sizeKey = 0;
const newSize = (name = '', nameUr = '', variantId: string | null = null): SizeDraft => {
  sizeKey += 1;
  return { key: `size-${sizeKey}`, name, nameUr, price: '', variantId };
};
const sizeFromVariant = (variant: VariantRow): SizeDraft => newSize(variant.name, variant.name_ur ?? '', variant.id);

function CreateItemForm({ kind }: { kind: Kind }) {
  const can = useCan();
  const navigate = useNavigate();
  const toast = useToast();
  const allowed = can('menu.manage') && can('menu.price');
  const categories = useReference(() => listCategories({ active: true, limit: ALL_PAGE }), allowed);
  const departments = useReference(() => listPlaces('departments', { active: true, limit: ALL_PAGE }), allowed && kind === 'ITEM');
  const groups = useReference(() => listAddonGroups({ active: true, limit: ALL_PAGE }), allowed && kind === 'ITEM');
  const [values, setValues] = useState<HeaderValues>({ name: '', nameUr: '', code: '', categoryId: '', departmentId: '', sort: '0' });
  const [singlePrice, setSinglePrice] = useState(true);
  const [price, setPrice] = useState('');
  const [sizes, setSizes] = useState<SizeDraft[]>(() => [newSize('Medium'), newSize('Large')]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [parts, setParts] = useState<PartDraft[]>(() => [emptyPart('FIXED')]);
  const [errors, setErrors] = useState<HeaderErrors>({});
  const [priceError, setPriceError] = useState<string>();
  const [sizeErrors, setSizeErrors] = useState<Record<string, string>>({});
  const [partErrors, setPartErrors] = useState<Record<number, string>>({});
  const [formError, setFormError] = useState<string>();
  const [existingId, setExistingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!allowed) {
    return (
      <NoAccessState
        title={kind === 'ITEM' ? "You can't add menu items" : "You can't add deals"}
        who=""
        message="Adding an item or a deal sets its price: it needs both the menu permission and the price permission. An Owner can give them in Administration → Roles & permissions."
        action={<BackLink kind={kind} />}
      />
    );
  }

  function check(): boolean {
    const header = validateHeader(values, kind);
    let priceProblem: string | undefined;
    const sizeProblems: Record<string, string> = {};
    let partsCheck: ReturnType<typeof validateParts> = { parts: {} };
    if (kind === 'DEAL' || singlePrice) priceProblem = moneyInputError(price) ?? undefined;
    if (kind === 'ITEM' && !singlePrice) {
      const seen = new Set<string>();
      if (sizes.length === 0) priceProblem = 'Add at least one size.';
      for (const size of sizes) {
        const problem = nameError(size.name, 40, 'a size name') ?? moneyInputError(size.price) ?? undefined;
        const lower = size.name.trim().toLowerCase();
        if (problem) sizeProblems[size.key] = problem;
        else if (seen.has(lower)) sizeProblems[size.key] = 'Two sizes have this name.';
        else if (size.nameUr.trim().length > 40) sizeProblems[size.key] = 'Urdu name: at most 40 characters.';
        seen.add(lower);
      }
    }
    if (kind === 'DEAL') partsCheck = validateParts(parts);
    setErrors(header);
    setPriceError(priceProblem ?? partsCheck.list);
    setSizeErrors(sizeProblems);
    setPartErrors(partsCheck.parts);
    return (
      Object.keys(header).length === 0 &&
      !priceProblem &&
      !partsCheck.list &&
      Object.keys(sizeProblems).length === 0 &&
      Object.keys(partsCheck.parts).length === 0
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    setExistingId(null);
    if (!check()) return;
    const sort = parseSortOrder(values.sort);
    const common = {
      code: values.code.trim() === '' ? null : values.code.trim(),
      name: values.name.trim(),
      name_ur: urduValue(values.nameUr),
      category_id: values.categoryId,
      sort_order: 'value' in sort ? sort.value : 0,
    };
    const body: CreateItem | CreateDeal =
      kind === 'DEAL'
        ? { kind: 'DEAL', ...common, price: normalizeMoney(price)!, parts: partsToInput(parts) }
        : {
            kind: 'ITEM',
            ...common,
            department_id: values.departmentId,
            ...(singlePrice
              ? { price: normalizeMoney(price)! }
              : {
                  sizes: sizes.map((size, index) => ({
                    name: size.name.trim(),
                    name_ur: urduValue(size.nameUr),
                    price: normalizeMoney(size.price)!,
                    sort_order: index,
                    ...(size.variantId ? { variant_id: size.variantId } : {}),
                  })),
                }),
            addon_group_ids: groupIds,
          };
    setSaving(true);
    try {
      const { data, menuVersion } = await createMenuItem(body);
      toast.success({ title: `${data.name} added`, detail: kind === 'ITEM' ? 'It is on the menu now.' : 'The deal is on the menu now.' });
      navigate(`${basePath(kind)}/${data.id}`, { replace: true, state: { item: data, menuVersion } });
    } catch (error) {
      setSaving(false);
      const field = headerFieldError(error);
      if (field) {
        setErrors(field);
        setExistingId(existingIdOf(error));
        return;
      }
      const marked = invalidPartIndexes(error);
      if (marked.length > 0) setPartErrors(Object.fromEntries(marked.map(index => [index, 'Check the options of this part.'])));
      setFormError(describePosError(error));
    }
  }

  const change = (next: Partial<HeaderValues>) => setValues(current => ({ ...current, ...next }));
  return (
    <form noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-4">
      <BackLink kind={kind} />
      <PageIntro
        title={kind === 'ITEM' ? 'New menu item' : 'New deal'}
        description={kind === 'ITEM' ? 'A dish or drink with its sizes and prices.' : 'One fixed price; parts are fixed items or a choice between items.'}
      />
      <Section title="Details">
        <HeaderFields kind={kind} values={values} errors={errors} onChange={change} categories={categories} departments={departments} readOnly={false} />
        {existingId ? (
          <Link to={`/pos-setup/menu/${existingId}`} className="text-[13px] font-semibold text-ink underline">
            Open the existing one
          </Link>
        ) : null}
      </Section>
      {kind === 'ITEM' ? (
        <Section title="Sizes and prices" description="Every size has its own price. One price only? Keep “Single price” on.">
          <Checkbox label="Single price (one size “Regular”)" checked={singlePrice} onChange={setSinglePrice} />
          {singlePrice ? (
            <div className="max-w-[220px]">
              <Input label="Price" required inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} error={priceError} />
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {sizes.map((size, index) => (
                <div key={size.key} data-testid={`new-size-${index}`} className="grid items-start gap-3 md:grid-cols-[1fr_1fr_160px_auto]">
                  <Input
                    label={`Size ${index + 1}`}
                    required
                    value={size.name}
                    onChange={event => setSizes(rows => rows.map(row => (row.key === size.key ? { ...row, name: event.target.value } : row)))}
                    error={sizeErrors[size.key]}
                    hint={size.variantId ? 'From variants' : undefined}
                  />
                  <UrduInput
                    label={`Size ${index + 1} (Urdu)`}
                    value={size.nameUr}
                    onChange={event => setSizes(rows => rows.map(row => (row.key === size.key ? { ...row, nameUr: event.target.value } : row)))}
                  />
                  <Input
                    label={`Size ${index + 1} price`}
                    required
                    inputMode="decimal"
                    value={size.price}
                    onChange={event => setSizes(rows => rows.map(row => (row.key === size.key ? { ...row, price: event.target.value } : row)))}
                  />
                  <div className="pt-6">
                    <Button size="sm" variant="danger-text" disabled={sizes.length === 1} onClick={() => setSizes(rows => rows.filter(row => row.key !== size.key))}>
                      Remove
                    </Button>
                  </div>
                </div>
              ))}
              {priceError ? <ErrorBanner>{priceError}</ErrorBanner> : null}
              <div className="flex flex-wrap items-start gap-2">
                <Button size="sm" variant="secondary" disabled={sizes.length >= MAX_SIZES} onClick={() => setSizes(rows => [...rows, newSize()])}>
                  Add size
                </Button>
                <AddSizeFromVariants
                  usedNames={sizes.map(size => size.name)}
                  disabled={sizes.length >= MAX_SIZES}
                  onPick={variant => setSizes(rows => [...rows, sizeFromVariant(variant)])}
                />
              </div>
            </div>
          )}
        </Section>
      ) : (
        <Section title="Deal price">
          <div className="max-w-[220px]">
            <Input label="Deal price" required inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} error={priceError} />
          </div>
        </Section>
      )}
      {kind === 'ITEM' ? (
        <Section title="Add-on groups" description="Paid extras the cashier can add to this item.">
          <AddonChips
            groups={groups}
            selected={groupIds.map(groupId => ({ id: groupId, name: groups.find(group => group.id === groupId)?.name ?? groupId, active: true }))}
            onToggle={groupId => setGroupIds(ids => (ids.includes(groupId) ? ids.filter(entry => entry !== groupId) : [...ids, groupId]))}
            readOnly={false}
          />
        </Section>
      ) : (
        <Section title="Parts" description="Fixed: always the same item. Choice: the customer picks one of two or more items.">
          <PartsEditor parts={parts} onChange={setParts} errors={partErrors} readOnly={false} />
        </Section>
      )}
      <ErrorBanner>{formError}</ErrorBanner>
      <div className="flex justify-end gap-2">
        <Link to={basePath(kind)} className="inline-flex h-10 items-center px-4 text-[13px] font-semibold text-ink-secondary hover:text-ink">
          Cancel
        </Link>
        <Button type="submit" loading={saving}>
          {kind === 'ITEM' ? 'Add item' : 'Add deal'}
        </Button>
      </div>
    </form>
  );
}

// --- Edit -----------------------------------------------------------------------
type Loaded = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'live'; item: MenuItem };

function EditItem({ kind, id }: { kind: Kind; id: string }) {
  const location = useLocation();
  const passed = (location.state as { item?: MenuItem; menuVersion?: string | null } | null) ?? null;
  const [loaded, setLoaded] = useState<Loaded>(() => (passed?.item?.id === id ? { status: 'live', item: passed.item } : { status: 'loading' }));
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const [reloading, setReloading] = useState(false);
  /** Bumped when the item is read again: the section drafts start over from it. */
  const [generation, setGeneration] = useState(0);
  const version = useMenuVersion(() => setChangedElsewhere(true));

  // The page is opened from a scrolled page (the create form after Save, a long list): start at its top.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [id]);

  useEffect(() => {
    if (passed?.item?.id === id) {
      version.note(passed.menuVersion);
      return;
    }
    let ignore = false;
    getMenuItem(id)
      .then(({ data, menuVersion }) => {
        version.note(menuVersion);
        if (!ignore) setLoaded({ status: 'live', item: data });
      })
      .catch((error: unknown) => {
        if (!ignore) setLoaded({ status: 'error', error });
      });
    return () => {
      ignore = true;
    };
    // Read once per item id; a reload is explicit (the live bar or Retry).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function reload() {
    setReloading(true);
    try {
      const { data, menuVersion } = await getMenuItem(id);
      version.note(menuVersion);
      setLoaded({ status: 'live', item: data });
      setGeneration(value => value + 1);
      setChangedElsewhere(false);
    } catch (error) {
      setLoaded(current => (current.status === 'live' ? current : { status: 'error', error }));
    } finally {
      setReloading(false);
    }
  }

  if (loaded.status === 'loading') return <LoadingState label="Loading…" rows={5} />;
  if (loaded.status === 'error') {
    return <ErrorState title={kind === 'ITEM' ? "Couldn't open this item" : "Couldn't open this deal"} message={describePosError(loaded.error)} onRetry={() => void reload()} />;
  }
  const item = loaded.item;
  // An item opened under the deals path (or the other way round): show it where it belongs.
  if (item.kind !== kind) return <Navigate to={`${basePath(item.kind)}/${item.id}`} replace state={{ item }} />;

  const saved = (next: MenuItem, menuVersion: string | null) => {
    version.note(menuVersion);
    setLoaded({ status: 'live', item: next });
  };

  return (
    <EditItemContent
      key={generation}
      item={item}
      onSaved={saved}
      notice={changedElsewhere ? <ChangedElsewhereBar reloading={reloading} onReload={() => void reload()} /> : null}
    />
  );
}

function EditItemContent({ item, onSaved, notice }: { item: MenuItem; onSaved: (item: MenuItem, menuVersion: string | null) => void; notice: ReactNode }) {
  const can = useCan();
  const toast = useToast();
  const canManage = can('menu.manage');
  const canPrice = can('menu.price');
  const kind = item.kind;
  const categories = useReference(() => listCategories({ limit: ALL_PAGE }));
  const departments = useReference(() => listPlaces('departments', { limit: ALL_PAGE }), kind === 'ITEM');
  const groups = useReference(() => listAddonGroups({ limit: ALL_PAGE }), kind === 'ITEM');
  const [activeBusy, setActiveBusy] = useState(false);
  const [activeError, setActiveError] = useState<string>();

  async function setActive(next: boolean) {
    setActiveBusy(true);
    setActiveError(undefined);
    try {
      const { data, menuVersion } = await updateMenuItem(item.id, { active: next });
      onSaved(data, menuVersion);
      toast.success({ title: `${data.name} switched ${next ? 'on' : 'off'}` });
    } catch (error) {
      setActiveError(describePosError(error));
    } finally {
      setActiveBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <BackLink kind={kind} />
      {notice}
      <PageIntro
        title={item.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span>{kind === 'ITEM' ? 'Menu item' : 'Deal'}</span>
            <MenuStatusBadge active={item.active} sellable={item.sellable} reason={item.not_sellable_reason} />
          </span>
        }
        actions={
          canManage ? (
            item.active ? (
              <Button variant="secondary" loading={activeBusy} onClick={() => void setActive(false)}>
                Switch off
              </Button>
            ) : (
              <Button loading={activeBusy} onClick={() => void setActive(true)}>
                Switch on
              </Button>
            )
          ) : undefined
        }
      />
      <UrduText>{item.name_ur}</UrduText>
      <ErrorBanner>{activeError}</ErrorBanner>
      {item.active && !item.sellable ? (
        <div role="status" className="rounded-control border border-warning-50 bg-warning-50 px-3 py-2 text-[13px] font-medium text-warning-700">
          Not offered on the POS now: {(item.not_sellable_reason && NOT_SELLABLE_TEXT[item.not_sellable_reason]) ?? 'see the details below'}.
        </div>
      ) : null}
      <DetailsSection item={item} categories={categories} departments={departments} readOnly={!canManage} onSaved={onSaved} />
      {kind === 'ITEM' ? (
        <SizesSection item={item} canManage={canManage} canPrice={canPrice} onSaved={onSaved} />
      ) : (
        <DealPriceSection item={item} canPrice={canPrice} onSaved={onSaved} />
      )}
      {kind === 'ITEM' ? (
        <AddonGroupsSection item={item} groups={groups} readOnly={!canManage} onSaved={onSaved} />
      ) : (
        <DealPartsSection item={item} readOnly={!canManage} onSaved={onSaved} />
      )}
    </div>
  );
}

type OnSaved = (item: MenuItem, menuVersion: string | null) => void;

function headerOf(item: MenuItem): HeaderValues {
  return {
    name: item.name,
    nameUr: item.name_ur ?? '',
    code: item.code ?? '',
    categoryId: item.category_id,
    departmentId: item.department_id ?? '',
    sort: String(item.sort_order),
  };
}

function DetailsSection({
  item,
  categories,
  departments,
  readOnly,
  onSaved,
}: {
  item: MenuItem;
  categories: CategoryRow[];
  departments: DepartmentRow[];
  readOnly: boolean;
  onSaved: OnSaved;
}) {
  const toast = useToast();
  const [values, setValues] = useState<HeaderValues>(() => headerOf(item));
  const [errors, setErrors] = useState<HeaderErrors>({});
  const [formError, setFormError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const original = headerOf(item);

  const patch: ItemPatch = {};
  if (values.name.trim() !== item.name) patch.name = values.name.trim();
  if (urduValue(values.nameUr) !== item.name_ur) patch.name_ur = urduValue(values.nameUr);
  const code = values.code.trim() === '' ? null : values.code.trim();
  if (code !== item.code) patch.code = code;
  if (values.categoryId !== item.category_id) patch.category_id = values.categoryId;
  if (item.kind === 'ITEM' && values.departmentId !== (item.department_id ?? '')) patch.department_id = values.departmentId;
  const sort = parseSortOrder(values.sort);
  if ('value' in sort && sort.value !== item.sort_order) patch.sort_order = sort.value;
  const dirty = Object.keys(patch).length > 0 || values.sort !== original.sort;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problems = validateHeader(values, item.kind);
    setErrors(problems);
    setFormError(undefined);
    if (Object.keys(problems).length > 0 || Object.keys(patch).length === 0) return;
    setSaving(true);
    try {
      const { data, menuVersion } = await updateMenuItem(item.id, patch);
      onSaved(data, menuVersion);
      setValues(headerOf(data));
      toast.success({ title: `${data.name} saved` });
    } catch (error) {
      const field = headerFieldError(error);
      if (field) setErrors(field);
      else setFormError(describePosError(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form noValidate onSubmit={event => void submit(event)}>
      <Section
        title="Details"
        actions={
          !readOnly ? (
            <Button type="submit" size="sm" loading={saving} disabled={!dirty}>
              Save details
            </Button>
          ) : undefined
        }
      >
        <HeaderFields
          kind={item.kind}
          values={values}
          errors={errors}
          onChange={change => setValues(current => ({ ...current, ...change }))}
          categories={categories}
          departments={departments}
          current={{ categoryId: item.category_id, departmentId: item.department_id }}
          readOnly={readOnly}
        />
        <ErrorBanner>{formError}</ErrorBanner>
      </Section>
    </form>
  );
}

/** PUT /prices for one target; a 409 PRICE_CHANGED answers the price now stored. */
async function saveOnePrice(target: 'SIZE', id: string, price: string, expected: string) {
  const { data, menuVersion } = await savePrices([{ target, id, price, expected_price: expected }]);
  const changed = data.changed.find(entry => entry.id === id);
  return { newPrice: changed?.new_price ?? normalizeMoney(price)!, menuVersion: data.menu_version ?? menuVersion };
}

function currentPriceOf(error: unknown, id: string): string | null {
  if (!(error instanceof ApiError) || error.code !== 'PRICE_CHANGED') return null;
  const targets = error.details?.targets;
  if (!Array.isArray(targets)) return null;
  const match = (targets as PriceChangedTarget[]).find(entry => entry.id === id);
  return match?.current_price ?? null;
}

const withSizePrice = (item: MenuItem, sizeId: string, price: string): MenuItem => ({
  ...item,
  sizes: item.sizes.map(size => (size.id === sizeId ? { ...size, price } : size)),
});

function SizesSection({ item, canManage, canPrice, onSaved }: { item: MenuItem; canManage: boolean; canPrice: boolean; onSaved: OnSaved }) {
  const activeCount = item.sizes.filter(size => size.active).length;
  const [adding, setAdding] = useState<VariantRow | 'free' | null>(null);
  return (
    <Section
      title="Sizes and prices"
      description={canPrice ? 'Each size saves on its own.' : 'Prices are read-only: changing them needs the price permission.'}
      actions={
        canManage && canPrice && !adding ? (
          <div className="flex flex-wrap items-start justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setAdding('free')}>
              Add size
            </Button>
            {/* Mahir 3.1 (D-3): a size whose names are copied from a variant. */}
            <AddSizeFromVariants usedNames={item.sizes.map(size => size.name)} onPick={setAdding} />
          </div>
        ) : undefined
      }
    >
      <div className="flex flex-col divide-y divide-line">
        {item.sizes.map(size => (
          <SizeRow
            key={size.id}
            item={item}
            size={size}
            last={size.active && activeCount === 1 && item.active}
            canManage={canManage}
            canPrice={canPrice}
            onSaved={onSaved}
          />
        ))}
      </div>
      {adding ? (
        <AddSizeRow key={adding === 'free' ? 'free' : adding.id} item={item} variant={adding === 'free' ? null : adding} onSaved={onSaved} onDone={() => setAdding(null)} />
      ) : null}
    </Section>
  );
}

function SizeRow({
  item,
  size,
  last,
  canManage,
  canPrice,
  onSaved,
}: {
  item: MenuItem;
  size: MenuSize;
  last: boolean;
  canManage: boolean;
  canPrice: boolean;
  onSaved: OnSaved;
}) {
  const toast = useToast();
  const [name, setName] = useState(size.name);
  const [nameUr, setNameUr] = useState(size.name_ur ?? '');
  const [sort, setSort] = useState(String(size.sort_order));
  const [price, setPrice] = useState(size.price);
  /** The price shown when editing started: the expected_price of the save (5.6). */
  const [shownPrice, setShownPrice] = useState(size.price);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [switching, setSwitching] = useState(false);

  const sortValue = parseSortOrder(sort);
  const detailsChanged =
    name.trim() !== size.name || urduValue(nameUr) !== size.name_ur || ('value' in sortValue && sortValue.value !== size.sort_order);
  const priceChanged = canPrice && !sameMoney(price, shownPrice);
  const label = `${size.name} size`;

  async function save() {
    setError(undefined);
    const problem =
      nameError(name, 40, 'a size name') ??
      ('error' in sortValue ? sortValue.error : undefined) ??
      (priceChanged ? (moneyInputError(price) ?? undefined) : undefined);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    let current = item;
    try {
      if (detailsChanged) {
        const { data, menuVersion } = await updateSize(item.id, size.id, {
          ...(name.trim() !== size.name ? { name: name.trim() } : {}),
          ...(urduValue(nameUr) !== size.name_ur ? { name_ur: urduValue(nameUr) } : {}),
          ...('value' in sortValue && sortValue.value !== size.sort_order ? { sort_order: sortValue.value } : {}),
        });
        current = data;
        onSaved(data, menuVersion);
      }
      if (priceChanged) {
        try {
          const { newPrice, menuVersion } = await saveOnePrice('SIZE', size.id, normalizeMoney(price)!, shownPrice);
          onSaved(withSizePrice(current, size.id, newPrice), menuVersion);
          setShownPrice(newPrice);
          setPrice(newPrice);
        } catch (failure) {
          const now = currentPriceOf(failure, size.id);
          if (now !== null) {
            // Someone else saved a price first: show theirs; the user checks it and saves again.
            onSaved(withSizePrice(current, size.id, now), null);
            setShownPrice(now);
            setPrice(now);
          }
          throw failure;
        }
      }
      toast.success({ title: `${name.trim()} saved` });
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  async function setActive(next: boolean) {
    setSwitching(true);
    setError(undefined);
    try {
      const { data, menuVersion } = await updateSize(item.id, size.id, { active: next });
      onSaved(data, menuVersion);
      setConfirmOff(false);
    } catch (failure) {
      setError(describePosError(failure));
      setConfirmOff(false);
    } finally {
      setSwitching(false);
    }
  }

  function switchOff() {
    if (last) return;
    if (size.used_in_deals > 0) setConfirmOff(true);
    else void setActive(false);
  }

  return (
    <div data-testid={`size-row-${size.id}`} className="flex flex-col gap-2 py-3">
      {/* Fixed status column: each row is its own grid, so an "auto" column made a row with the "In n deals" badge narrower than the others. */}
      <div className="grid items-start gap-3 md:grid-cols-[1fr_1fr_90px_150px_180px]" data-testid={`size-grid-${size.id}`}>
        <Input label="Size" value={name} disabled={!canManage} onChange={event => setName(event.target.value)} aria-label={`${label} name`} />
        <UrduInput label="Size (Urdu)" value={nameUr} disabled={!canManage} onChange={event => setNameUr(event.target.value)} />
        <Input label="Order" inputMode="numeric" value={sort} disabled={!canManage} onChange={event => setSort(event.target.value)} />
        {canPrice ? (
          <Input
            label="Price"
            inputMode="decimal"
            value={price}
            onChange={event => setPrice(event.target.value)}
            aria-label={`${label} price`}
            className={priceChanged ? 'border-warning-600 bg-warning-50' : ''}
          />
        ) : (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-ink">Price</span>
            <span className="flex h-10 items-center text-[13px] tabular-nums text-ink" data-testid={`size-price-${size.id}`}>
              {formatMoney(size.price)}
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-6">
          {size.active ? <Badge tone="success">Active</Badge> : <Badge>Off</Badge>}
          {size.used_in_deals > 0 ? <Badge tone="info">In {plural(size.used_in_deals, 'deal', 'deals')}</Badge> : null}
          {size.variant_id ? <Badge tone="neutral">From variants</Badge> : null}
        </div>
      </div>
      {canManage || canPrice ? (
        <div className="flex flex-wrap items-center gap-2">
          {canManage || priceChanged ? (
            <Button size="xs" loading={saving} disabled={!detailsChanged && !priceChanged} onClick={() => void save()} aria-label={`Save ${label}`}>
              Save
            </Button>
          ) : null}
          {canManage ? (
            size.active ? (
              <Button
                size="xs"
                variant="danger-text"
                loading={switching}
                disabled={last}
                title={last ? 'An item needs at least one active size. Switch off the item instead.' : undefined}
                onClick={switchOff}
                aria-label={`Switch off ${label}`}
              >
                Switch off
              </Button>
            ) : (
              <Button size="xs" variant="secondary" loading={switching} onClick={() => void setActive(true)} aria-label={`Switch on ${label}`}>
                Switch on
              </Button>
            )
          ) : null}
          {last && canManage ? <span className="text-[12px] text-ink-muted">The last active size cannot be switched off — switch off the item instead.</span> : null}
        </div>
      ) : null}
      <ErrorBanner>{error}</ErrorBanner>
      {confirmOff ? (
        <ConfirmSwitchOffDialog
          title={`Switch off ${size.name}?`}
          message={
            <p>
              This size is an option in {plural(size.used_in_deals, 'deal', 'deals')}. Those deal options will not be offered on the POS while it is
              off (a deal whose part is left without an option is not offered at all).
            </p>
          }
          confirmLabel="Switch off"
          onConfirm={() => setActive(false)}
          onClose={() => setConfirmOff(false)}
        />
      ) : null}
    </div>
  );
}

function AddSizeRow({ item, variant, onSaved, onDone }: { item: MenuItem; variant: VariantRow | null; onSaved: OnSaved; onDone: () => void }) {
  // Mahir 3.1 (D-3): from a variant the names are copied (and can still be changed); the size is linked to it.
  const [name, setName] = useState(variant?.name ?? '');
  const [nameUr, setNameUr] = useState(variant?.name_ur ?? '');
  const [price, setPrice] = useState('');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  async function save() {
    const problem = nameError(name, 40, 'a size name') ?? moneyInputError(price);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const { data, menuVersion } = await addSize(item.id, {
        name: name.trim(),
        name_ur: urduValue(nameUr),
        price: normalizeMoney(price)!,
        sort_order: item.sizes.length,
        ...(variant ? { variant_id: variant.id } : {}),
      });
      onSaved(data, menuVersion);
      onDone();
    } catch (failure) {
      setError(describePosError(failure));
      setSaving(false);
    }
  }
  return (
    <div aria-label="New size" role="group" className="flex flex-col gap-2 rounded-control border border-line p-3">
      {variant ? <p className="text-[12.5px] text-ink-muted">From the variant “{variant.name}” — enter its price.</p> : null}
      <div className="grid items-start gap-3 md:grid-cols-[1fr_1fr_150px]">
        <Input label="New size" required value={name} onChange={event => setName(event.target.value)} />
        <UrduInput label="New size (Urdu)" value={nameUr} onChange={event => setNameUr(event.target.value)} />
        <Input label="New size price" required inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} />
      </div>
      <ErrorBanner>{error}</ErrorBanner>
      <div className="flex gap-2">
        <Button size="sm" loading={saving} onClick={() => void save()}>
          Add size
        </Button>
        <Button size="sm" variant="secondary" disabled={saving} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function DealPriceSection({ item, canPrice, onSaved }: { item: MenuItem; canPrice: boolean; onSaved: OnSaved }) {
  const toast = useToast();
  const size = item.sizes[0];
  const [price, setPrice] = useState(size?.price ?? '');
  const [shownPrice, setShownPrice] = useState(size?.price ?? '');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  if (!size) return null;
  const changed = !sameMoney(price, shownPrice);

  async function save() {
    if (!size) return;
    const problem = moneyInputError(price);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const { newPrice, menuVersion } = await saveOnePrice('SIZE', size.id, normalizeMoney(price)!, shownPrice);
      onSaved(withSizePrice(item, size.id, newPrice), menuVersion);
      setShownPrice(newPrice);
      setPrice(newPrice);
      toast.success({ title: 'Deal price saved', detail: formatMoney(newPrice) });
    } catch (failure) {
      const now = currentPriceOf(failure, size.id);
      if (now !== null) {
        onSaved(withSizePrice(item, size.id, now), null);
        setShownPrice(now);
        setPrice(now);
      }
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title="Deal price" description="A deal has one price, whatever is chosen in its parts.">
      {canPrice ? (
        <div className="flex items-end gap-3">
          <div className="w-[200px]">
            <Input label="Deal price" inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} />
          </div>
          <Button size="md" loading={saving} disabled={!changed} onClick={() => void save()}>
            Save price
          </Button>
        </div>
      ) : (
        <p className="text-[15px] font-bold tabular-nums text-ink" data-testid="deal-price">
          {formatMoney(size.price)}
        </p>
      )}
      <ErrorBanner>{error}</ErrorBanner>
    </Section>
  );
}

function AddonGroupsSection({ item, groups, readOnly, onSaved }: { item: MenuItem; groups: AddonGroupRow[]; readOnly: boolean; onSaved: OnSaved }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const selected = item.addon_groups.map(link => ({ id: link.addon_group_id, name: link.name, active: link.group_active }));

  async function toggle(groupId: string) {
    const ids = selected.map(entry => entry.id);
    const next = ids.includes(groupId) ? ids.filter(entry => entry !== groupId) : [...ids, groupId];
    setBusy(true);
    setError(undefined);
    try {
      const { data, menuVersion } = await setItemAddonGroups(item.id, next);
      onSaved(data, menuVersion);
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Add-on groups" description={readOnly ? undefined : 'Tap a group to offer it on this item; it is saved at once.'}>
      <AddonChips groups={groups} selected={selected} onToggle={groupId => void toggle(groupId)} readOnly={readOnly} busy={busy} />
      <ErrorBanner>{error}</ErrorBanner>
    </Section>
  );
}

function DealPartsSection({ item, readOnly, onSaved }: { item: MenuItem; readOnly: boolean; onSaved: OnSaved }) {
  const toast = useToast();
  const [parts, setParts] = useState<PartDraft[]>(() => partsFromDeal(item.deal_parts));
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [listError, setListError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const changed = partsSignature(parts) !== partsSignature(partsFromDeal(item.deal_parts));

  async function save() {
    const check = validateParts(parts);
    setErrors(check.parts);
    setListError(check.list);
    if (check.list || Object.keys(check.parts).length > 0) return;
    setSaving(true);
    try {
      const { data, menuVersion } = await setDealParts(item.id, partsToInput(parts));
      onSaved(data, menuVersion);
      setParts(partsFromDeal(data.deal_parts));
      toast.success({ title: 'Deal parts saved' });
    } catch (failure) {
      const marked = invalidPartIndexes(failure);
      if (marked.length > 0) setErrors(Object.fromEntries(marked.map(index => [index, 'Check the options of this part.'])));
      setListError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section
      title="Parts"
      description="Fixed: always the same item. Choice: the customer picks one of two or more items."
      actions={
        !readOnly ? (
          <Button size="sm" loading={saving} disabled={!changed} onClick={() => void save()}>
            Save parts
          </Button>
        ) : undefined
      }
    >
      <PartsEditor parts={parts} onChange={setParts} errors={errors} readOnly={readOnly} />
      <ErrorBanner>{listError}</ErrorBanner>
    </Section>
  );
}
