import { useId, useState, type ChangeEvent, type FormEvent } from 'react';
import { Button, Input, Select, type SelectOption } from '../../../design-system/components';
import {
  PRIMARY_ITEM_TYPES, PRIMARY_ITEM_TYPE_LABELS, GENERIC_BRAND, KITCHEN_APPROVAL_HELP_URDU, KITCHEN_APPROVAL_LABEL, WIP_APPROVAL_WARNING, WIP_APPROVAL_WARNING_URDU, type Item, type ItemInput,
} from '../types';
import {
  PRICES_LEVELS_FIELDS,
  validateItemForm,
  validateLevels,
  validatePricesLevels,
  type ItemFieldErrors,
  type LevelErrors,
  type LevelField,
  type LevelValues,
  type PricesLevelsErrors,
  type PricesLevelsField,
  type PricesLevelsValues,
} from '../validation';
import { checkShelfLife, shelfLifeValues, type ShelfLifeValues } from '../shelf-life';
import { checkUrduName, URDU_FONT_STACK } from '../urdu';
import { PRICES_LEVELS_TAB_LABEL, PricesLevelsTab } from './PricesLevelsTab';

type FormTab = 'details' | 'prices';

/** "10.000000" → "10" for the inputs; null → "" (not set). */
function decimalText(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

function initialPricesLevels(values: ItemInput | undefined): PricesLevelsValues {
  return {
    category_id: values?.category_id ?? '',
    default_price: decimalText(values?.default_price),
    alert_qty: decimalText(values?.alert_qty),
    reorder_qty: decimalText(values?.reorder_qty),
    max_qty: decimalText(values?.max_qty),
  };
}

const LEVEL_FIELDS = ['alert_qty', 'reorder_qty', 'max_qty'] as const;

/** Mahir 6.9: the levels typed per kitchen, by location id. */
function initialKitchens(item: Item | undefined): Record<string, LevelValues> {
  return Object.fromEntries((item?.kitchen_levels ?? []).map(row => [row.location_id, {
    alert_qty: decimalText(row.alert_qty), reorder_qty: decimalText(row.reorder_qty), max_qty: decimalText(row.max_qty),
  }]));
}

const TYPE_OPTIONS: SelectOption[] = PRIMARY_ITEM_TYPES.map(type => ({
  value: type,
  label: PRIMARY_ITEM_TYPE_LABELS[type],
}));

interface ItemFormProps {
  mode: 'create' | 'edit';
  initialValues?: ItemInput | undefined;
  submitting: boolean;
  serverError?: string | undefined;
  serverFieldErrors?: ItemFieldErrors | undefined;
  onSubmit: (values: ItemInput) => void;
  onCancel: () => void;
  /** ADR-0019 D-01: only item.edit may change "Needs approval before sending to a kitchen" (disabled otherwise). */
  canSetKitchenApproval?: boolean;
  /** Mahir 4.1: the saved item (edit), with `levels` when read with levels=true. */
  savedItem?: Item | undefined;
  /** Mahir 4.1 D-9: item.edit may set the category and levels. */
  canEditLevels?: boolean;
  /** Mahir 4.1 D-8: item.cost.view sees the average cost, default price and history. */
  canViewCost?: boolean;
  /** Mahir 4.1 D-9: purchase.view sees last / min / max price. */
  canViewRates?: boolean;
}

export function ItemForm({
  mode,
  initialValues,
  submitting,
  serverError,
  serverFieldErrors,
  onSubmit,
  onCancel,
  canSetKitchenApproval = false,
  savedItem,
  canEditLevels = false,
  canViewCost = false,
  canViewRates = false,
}: ItemFormProps) {
  const approvalId = useId();
  const tabsId = useId();
  const [tab, setTab] = useState<FormTab>('details');
  // The prices tab mounts when first opened (it reads categories and history), then stays mounted.
  const [pricesOpened, setPricesOpened] = useState(false);
  const [initialPrices] = useState(() => initialPricesLevels(initialValues));
  const [prices, setPrices] = useState<PricesLevelsValues>(initialPrices);
  const [pricesErrors, setPricesErrors] = useState<PricesLevelsErrors>({});
  const [needsApproval, setNeedsApproval] = useState(initialValues?.needs_kitchen_approval ?? false);
  const [values, setValues] = useState({
    item_name: initialValues?.item_name ?? '',
    primary_item_type: initialValues?.primary_item_type ?? '',
    base_uom: initialValues?.base_uom ?? '',
    brand: initialValues?.brand ?? (mode === 'create' ? GENERIC_BRAND : ''),
  });
  const [clientErrors, setClientErrors] = useState<ItemFieldErrors>({});
  // PUR-1 9.4: the optional Urdu name (right to left).
  const [nameUr, setNameUr] = useState(initialValues?.name_ur ?? '');
  const [nameUrError, setNameUrError] = useState<string>();
  // Mahir 5.6: shelf life (item.edit), beside the levels.
  const [initialShelfLife] = useState(() => shelfLifeValues(initialValues?.shelf_life_value, initialValues?.shelf_life_unit));
  const [shelfLife, setShelfLife] = useState<ShelfLifeValues>(initialShelfLife);
  const [shelfLifeError, setShelfLifeError] = useState<string>();

  // Mahir 6.9: levels per kitchen (stock.view gives the rows, item.edit changes them).
  const [firstKitchens] = useState(() => initialKitchens(savedItem));
  const [kitchens, setKitchens] = useState(firstKitchens);
  const [kitchenErrors, setKitchenErrors] = useState<Record<string, LevelErrors | undefined>>({});
  const shownKitchenErrors = { ...serverFieldErrors?.kitchens, ...kitchenErrors };

  const fieldErrors: ItemFieldErrors = { ...clientErrors, ...serverFieldErrors };
  const urduError = nameUrError ?? (serverFieldErrors as Record<string, string | undefined> | undefined)?.name_ur;
  const shownPricesErrors: PricesLevelsErrors = { ...pricesErrors };
  for (const name of PRICES_LEVELS_FIELDS) if (serverFieldErrors?.[name]) shownPricesErrors[name] = serverFieldErrors[name];
  const serverShelfLifeError = (serverFieldErrors as Record<string, string | undefined> | undefined)?.shelf_life_value
    ?? (serverFieldErrors as Record<string, string | undefined> | undefined)?.shelf_life_unit;
  const shownShelfLifeError = shelfLifeError ?? serverShelfLifeError;
  const pricesHaveErrors = Object.values(shownPricesErrors).some(Boolean) || Boolean(shownShelfLifeError)
    || Object.values(shownKitchenErrors).some(errors => errors && Object.values(errors).some(Boolean));

  function openTab(next: FormTab) {
    setTab(next);
    if (next === 'prices') setPricesOpened(true);
  }

  // A server error on a Qeemat aur levels field opens that tab, so the message is seen.
  // (State adjusted while rendering when a new error object arrives — no effect needed.)
  const [seenServerErrors, setSeenServerErrors] = useState(serverFieldErrors);
  if (seenServerErrors !== serverFieldErrors) {
    setSeenServerErrors(serverFieldErrors);
    const keyed = serverFieldErrors as Record<string, string | undefined> | undefined;
    if (keyed && ([...PRICES_LEVELS_FIELDS, 'shelf_life_value', 'shelf_life_unit', 'kitchens'] as const).some(name => keyed[name])) {
      setTab('prices');
      setPricesOpened(true);
    }
  }

  function changePrice(field: PricesLevelsField, value: string) {
    setPrices(current => ({ ...current, [field]: value }));
    setPricesErrors(current => ({ ...current, [field]: undefined }));
  }

  function changeKitchen(locationId: string, field: LevelField, value: string) {
    setKitchens(current => ({ ...current, [locationId]: { ...current[locationId]!, [field]: value } }));
    // An empty entry also covers what the server said about this kitchen's last save.
    setKitchenErrors(current => ({ ...current, [locationId]: { ...current[locationId], [field]: undefined } }));
  }

  /** Mahir 6.9: only the kitchens whose levels changed, each with all three keys (the server keeps the others). */
  function kitchensPatch(): Pick<ItemInput, 'kitchen_levels'> {
    if (!canEditLevels) return {};
    const changed = Object.entries(kitchens).filter(([id, values]) => LEVEL_FIELDS.some(field => values[field].trim() !== firstKitchens[id]![field].trim()));
    if (changed.length === 0) return {};
    return { kitchen_levels: changed.map(([id, values]) => ({
      location_id: id, alert_qty: values.alert_qty.trim() || null, reorder_qty: values.reorder_qty.trim() || null, max_qty: values.max_qty.trim() || null,
    })) };
  }

  /**
   * Mahir 4.1 fields for the body: only what this user may set (item.edit;
   * the default price also needs item.cost.view, else the server answers 403),
   * and only what changed — empty text clears to null.
   */
  function pricesPatch(): Partial<ItemInput> {
    if (!canEditLevels) return {};
    const patch: Partial<ItemInput> = {};
    const fields = PRICES_LEVELS_FIELDS.filter(name => name !== 'default_price' || canViewCost);
    for (const name of fields) {
      const text = prices[name].trim();
      if (text === initialPrices[name].trim()) continue;
      patch[name] = text === '' ? null : text;
    }
    // Mahir 5.6: both shelf-life keys, only when the shelf life changed.
    const checked = checkShelfLife(shelfLife);
    const before = checkShelfLife(initialShelfLife);
    if ('body' in checked && 'body' in before
      && (checked.body.shelf_life_value !== before.body.shelf_life_value || checked.body.shelf_life_unit !== before.body.shelf_life_unit)) {
      Object.assign(patch, checked.body);
    }
    return patch;
  }
  function handleChange(field: keyof typeof values) {
    return (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      const { value } = event.target;
      setValues(current => ({ ...current, [field]: value }));
    };
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const { data, errors } = validateItemForm(values);
    setClientErrors(errors);
    const urdu = checkUrduName(nameUr);
    setNameUrError('error' in urdu ? urdu.error : undefined);
    const levelErrors = canEditLevels ? validatePricesLevels(prices) : {};
    setPricesErrors(levelErrors);
    const wrongKitchens = canEditLevels
      ? Object.fromEntries(Object.entries(kitchens).map(([id, levels]) => [id, validateLevels(levels)] as const).filter(([, found]) => Object.keys(found).length > 0))
      : {};
    setKitchenErrors(wrongKitchens);
    const shelf = canEditLevels ? checkShelfLife(shelfLife) : null;
    const shelfError = shelf && 'error' in shelf ? shelf.error : undefined;
    setShelfLifeError(shelfError);
    if (!data || 'error' in urdu) {
      openTab('details');
      return;
    }
    if (Object.keys(levelErrors).length > 0 || Object.keys(wrongKitchens).length > 0 || shelfError) {
      openTab('prices');
      return;
    }
    // Sent only when it changes (create: when given), so a server before PUR-1 never sees the field.
    const urduChanged = urdu.value !== (initialValues?.name_ur ?? null);
    const withUrdu = { ...(urduChanged ? { ...data, name_ur: urdu.value } : data), ...pricesPatch(), ...kitchensPatch() };
    // The setting is sent only by someone allowed to change it (the server refuses true without item.edit).
    onSubmit(canSetKitchenApproval ? { ...withUrdu, needs_kitchen_approval: needsApproval } : withUrdu);
  }

  const tabButton = (key: FormTab, label: string, hasError: boolean) => {
    const selected = tab === key;
    return (
      <button
        id={`${tabsId}-${key}`}
        type="button"
        role="tab"
        aria-selected={selected}
        aria-controls={`${tabsId}-${key}-panel`}
        onClick={() => openTab(key)}
        className={`-mb-px flex items-center gap-1.5 border-b-2 pb-2.5 pt-1 text-[13.5px] leading-[normal] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${
          selected ? 'border-action font-bold text-ink' : 'border-transparent font-medium text-ink-muted hover:text-ink'
        }`}
      >
        {label}
        {hasError ? <span aria-label="has errors" className="h-1.5 w-1.5 rounded-full bg-danger-600" /> : null}
      </button>
    );
  };
  const detailsHaveErrors = Boolean(urduError) || (['item_name', 'primary_item_type', 'base_uom', 'brand'] as const).some(name => fieldErrors[name]);

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
      {serverError ? (
        <p role="alert" className="rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm text-danger-700">
          {serverError}
        </p>
      ) : null}
      <div role="tablist" aria-label="Item form" className="flex gap-6 border-b border-line">
        {tabButton('details', 'Details', detailsHaveErrors)}
        {tabButton('prices', PRICES_LEVELS_TAB_LABEL, pricesHaveErrors)}
      </div>
      <div
        id={`${tabsId}-details-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-details`}
        hidden={tab !== 'details'}
        className="flex flex-col gap-5"
      >
      <Input
        label="Item name"
        required
        value={values.item_name}
        onChange={handleChange('item_name')}
        error={fieldErrors.item_name}
        disabled={submitting}
      />
      <Input
        label="Urdu name (optional)"
        lang="ur"
        dir="rtl"
        autoComplete="off"
        hint="Shown next to the English name."
        value={nameUr}
        onChange={event => {
          setNameUr(event.target.value);
          setNameUrError(undefined);
        }}
        error={urduError}
        disabled={submitting}
        style={{ fontFamily: URDU_FONT_STACK }}
      />
      <Select
        label="Primary item type"
        required
        placeholder="Select a type"
        options={TYPE_OPTIONS}
        value={values.primary_item_type}
        onChange={handleChange('primary_item_type')}
        error={fieldErrors.primary_item_type}
        disabled={submitting}
      />
      <Input
        label="Base UOM"
        required
        hint='Must match an active unit in UOM Master (e.g. "kg", "pcs"; not case-sensitive). A picker is coming later.'
        value={values.base_uom}
        onChange={handleChange('base_uom')}
        error={fieldErrors.base_uom}
        disabled={submitting}
      />
      <Input
        label="Brand"
        required
        hint={`Use "${GENERIC_BRAND}" when the item has no brand.`}
        value={values.brand}
        onChange={handleChange('brand')}
        error={fieldErrors.brand}
        disabled={submitting}
      />
      <div className="flex flex-col gap-1">
        <div className="flex items-start gap-2.5">
          <input
            id={approvalId}
            type="checkbox"
            checked={needsApproval}
            onChange={event => setNeedsApproval(event.target.checked)}
            disabled={submitting || !canSetKitchenApproval}
            aria-describedby={`${approvalId}-help`}
            className="mt-0.5 h-4 w-4 cursor-pointer rounded accent-action focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed"
          />
          <label htmlFor={approvalId} className="cursor-pointer text-[13px] font-semibold text-ink">
            {KITCHEN_APPROVAL_LABEL}
          </label>
        </div>
        <p id={`${approvalId}-help`} className="pl-[26px] text-xs leading-[17px] text-ink-muted">
          {KITCHEN_APPROVAL_HELP_URDU}. A Manager or Owner approves the kitchen&apos;s demand first; then the store sends it from that
          demand. Store-to-store moves are not affected.
          {canSetKitchenApproval ? '' : ' Only someone who may edit items can change this.'}
        </p>
        {needsApproval && values.primary_item_type === 'WIP_SEMI_FINISHED' ? (
          // RCP-1 12.7 (owner PKQ-72): a warning only; the tick is still allowed.
          <p role="note" data-testid="wip-approval-warning" className="ml-[26px] rounded-control bg-warning-50 px-3 py-2 text-xs leading-[17px] text-warning-700">
            <span className="block font-semibold">{WIP_APPROVAL_WARNING_URDU}</span>
            {WIP_APPROVAL_WARNING}
          </p>
        ) : null}
      </div>
      </div>
      {pricesOpened ? (
        <div id={`${tabsId}-prices-panel`} role="tabpanel" aria-labelledby={`${tabsId}-prices`} hidden={tab !== 'prices'}>
          <PricesLevelsTab
            values={prices}
            onChange={changePrice}
            errors={shownPricesErrors}
            item={savedItem}
            baseUom={values.base_uom}
            canEdit={canEditLevels}
            canViewCost={canViewCost}
            canViewRates={canViewRates}
            disabled={submitting}
            shelfLife={shelfLife}
            onShelfLifeChange={next => {
              setShelfLife(next);
              setShelfLifeError(undefined);
            }}
            shelfLifeError={shownShelfLifeError}
            kitchens={{ values: kitchens, errors: shownKitchenErrors, onChange: changeKitchen }}
          />
        </div>
      ) : null}
      <div className="flex justify-end gap-2 pt-2">
        <Button type="button" variant="secondary" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
        <Button type="submit" loading={submitting}>
          {mode === 'create' ? 'Create item' : 'Save changes'}
        </Button>
      </div>
    </form>
  );
}
