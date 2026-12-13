import { useId, useState, type ChangeEvent, type FormEvent } from 'react';
import { Button, Input, Select, type SelectOption } from '../../../design-system/components';
import {
  PRIMARY_ITEM_TYPES, PRIMARY_ITEM_TYPE_LABELS, GENERIC_BRAND, KITCHEN_APPROVAL_HELP_URDU, KITCHEN_APPROVAL_LABEL, WIP_APPROVAL_WARNING, WIP_APPROVAL_WARNING_URDU, type ItemInput,
} from '../types';
import { validateItemForm, type ItemFieldErrors } from '../validation';
import { checkUrduName } from '../../purchaser/text';
import { URDU_FONT_STACK } from '../../purchaser/urdu';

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
}: ItemFormProps) {
  const approvalId = useId();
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

  const fieldErrors: ItemFieldErrors = { ...clientErrors, ...serverFieldErrors };
  const urduError = nameUrError ?? (serverFieldErrors as Record<string, string | undefined> | undefined)?.name_ur;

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
    if (!data || 'error' in urdu) return;
    // Sent only when it changes (create: when given), so a server before PUR-1 never sees the field.
    const urduChanged = urdu.value !== (initialValues?.name_ur ?? null);
    const withUrdu = urduChanged ? { ...data, name_ur: urdu.value } : data;
    // The setting is sent only by someone allowed to change it (the server refuses true without item.edit).
    onSubmit(canSetKitchenApproval ? { ...withUrdu, needs_kitchen_approval: needsApproval } : withUrdu);
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
      {serverError ? (
        <p role="alert" className="rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm text-danger-700">
          {serverError}
        </p>
      ) : null}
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
        hint="Shown to the purchaser next to the English name."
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
