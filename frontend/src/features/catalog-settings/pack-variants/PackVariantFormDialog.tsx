import { useState, type FormEvent } from 'react';
import { Button, Input, Modal, Select, type SelectOption } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { INACTIVE_MASTER_MESSAGES } from '../../../lib/inactive-masters';
import { formatQuantity, unitLabel } from '../../../lib/format';
import type { Item } from '../../items/types';
import { ItemPicker, itemLabel } from '../../stock/ledger/ItemPicker';
import { parseQuantity } from '../../stock/quantity';
import type { Brand } from '../brands/types';
import { ActiveSwitch, byName, describeMasterError, DialogFormError, validationFieldErrors } from '../shared';
import type { Uom } from '../uom/types';
import { CONVERSION_FACTOR_PATTERN, type PackVariant, type PackVariantInput, type PackVariantPatch } from './types';

type Field = 'item' | 'brand_id' | 'pack_uom_id' | 'conversion_factor';
type FieldErrors = Partial<Record<Field, string>>;

/** "16.500000" → "16.5" — the stored NUMERIC as a plain decimal the backend accepts back. */
export function plainDecimal(value: string): string {
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}

/** Client check mirroring the backend schema; the server stays the final guard. */
export function conversionFactorError(raw: string): string | undefined {
  const value = raw.trim();
  if (!value) return 'Required';
  if (!CONVERSION_FACTOR_PATTERN.test(value)) return 'Enter a plain number such as 16 or 16.5 (at most 6 decimals).';
  if (!(Number(value) > 0)) return 'Must be greater than 0.';
  return undefined;
}

/** ADR-0016 D-02: a new pack variant may use active brands and units only. */
function activeOptions<T extends { id: string; name: string; active: boolean }>(rows: readonly T[]): SelectOption[] {
  return [...rows].filter(row => row.active).sort(byName).map(row => ({ value: row.id, label: row.name }));
}

interface PackVariantFormDialogProps {
  mode: 'create' | 'edit';
  packVariant?: PackVariant | undefined;
  /** The item of `packVariant` (edit), for the read-only label and base unit. */
  item?: Item | undefined;
  brands: readonly Brand[];
  uoms: readonly Uom[];
  onCreate: (input: PackVariantInput, item: Item) => Promise<void>;
  onUpdate: (patch: PackVariantPatch) => Promise<void>;
  onClose: () => void;
}

/**
 * New / Edit pack variant (S-02). A pack variant is item + brand + pack unit +
 * conversion factor: "1 pack = factor × the item's base unit". Item, brand and
 * pack unit are fixed once created; only the factor and Active can change.
 */
export function PackVariantFormDialog({
  mode,
  packVariant,
  item: editItem,
  brands,
  uoms,
  onCreate,
  onUpdate,
  onClose,
}: PackVariantFormDialogProps) {
  const [item, setItem] = useState<Item | null>(editItem ?? null);
  const [brandId, setBrandId] = useState(packVariant?.brand_id ?? '');
  const [packUomId, setPackUomId] = useState(packVariant?.pack_uom_id ?? '');
  const initialFactor = packVariant ? plainDecimal(packVariant.conversion_factor) : '';
  const [factor, setFactor] = useState(initialFactor);
  const [active, setActive] = useState(packVariant?.active ?? true);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const packUom = uoms.find(uom => uom.id === packUomId);
  const brand = brands.find(candidate => candidate.id === brandId);
  const baseUnit = item ? unitLabel(item.base_uom) : 'base unit';
  const factorOk = !conversionFactorError(factor);

  const dirty =
    mode === 'create'
      ? item !== null || brandId !== '' || packUomId !== '' || factor.trim() !== ''
      : factor.trim() !== initialFactor || active !== (packVariant?.active ?? true);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const next: FieldErrors = {};
    if (mode === 'create') {
      if (!item) next.item = 'Choose an item.';
      if (!brandId) next.brand_id = 'Choose a brand.';
      if (!packUomId) next.pack_uom_id = 'Choose a pack unit.';
    }
    const factorError = conversionFactorError(factor);
    if (factorError) next.conversion_factor = factorError;
    setErrors(next);
    setFormError(undefined);
    if (Object.keys(next).length > 0) return;

    const conversion = factor.trim();
    setSubmitting(true);
    try {
      if (mode === 'create' && item) {
        await onCreate({ item_id: item.id, brand_id: brandId, pack_uom_id: packUomId, conversion_factor: conversion }, item);
      } else if (packVariant) {
        const patch: PackVariantPatch = {};
        // Compared as exact decimals: "16" and "16.000000" are the same factor.
        if (parseQuantity(conversion) !== parseQuantity(packVariant.conversion_factor)) patch.conversion_factor = conversion;
        if (active !== packVariant.active) patch.active = active;
        if (Object.keys(patch).length === 0) {
          onClose();
          return;
        }
        await onUpdate(patch);
      }
    } catch (error) {
      const mapped = mapError(error);
      setErrors(mapped.fields);
      setFormError(mapped.form);
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      size="medium"
      title={mode === 'create' ? 'New pack variant' : 'Edit pack variant'}
      onClose={onClose}
      dirty={dirty}
      dismissible={!submitting}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="pack-variant-form" loading={submitting}>
            {mode === 'create' ? 'Create pack variant' : 'Save changes'}
          </Button>
        </>
      )}
    >
      <form id="pack-variant-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? <DialogFormError>{formError}</DialogFormError> : null}

        {mode === 'create' ? (
          <>
            <ItemPicker value={item} onChange={setItem} error={errors.item} disabled={submitting} />
            <div className="grid gap-4 md:grid-cols-2">
              <Select
                label="Brand"
                required
                placeholder="Select brand"
                options={activeOptions(brands)}
                value={brandId}
                onChange={event => setBrandId(event.target.value)}
                hint="Active brands only."
                error={errors.brand_id}
                disabled={submitting}
              />
              <Select
                label="Pack unit"
                required
                placeholder="Select pack unit"
                options={activeOptions(uoms)}
                value={packUomId}
                onChange={event => setPackUomId(event.target.value)}
                error={errors.pack_uom_id}
                hint="The unit you buy in, e.g. BAG, TIN or CARTON. Active units only."
                disabled={submitting}
              />
            </div>
          </>
        ) : (
          <div className="grid gap-4 md:grid-cols-3">
            <Input label="Item" value={editItem ? itemLabel(editItem) : 'Unknown item'} readOnly disabled />
            <Input label="Brand" value={brand?.name ?? 'Unknown brand'} readOnly disabled />
            <Input label="Pack unit" value={packUom?.name ?? 'Unknown unit'} readOnly disabled />
            <p className="-mt-2 text-[11px] text-ink-muted md:col-span-3">
              Item, brand and pack unit cannot be changed — a different combination is a new pack variant.
            </p>
          </div>
        )}

        <Input
          label={`Conversion factor (${baseUnit} in one pack)`}
          required
          inputMode="decimal"
          placeholder="e.g. 16"
          value={factor}
          onChange={event => setFactor(event.target.value)}
          error={errors.conversion_factor}
          hint={`How many ${baseUnit} are in one ${packUom?.name ?? 'pack'}. Greater than 0, at most 6 decimals. The item's base unit itself never changes.`}
          autoComplete="off"
          disabled={submitting}
        />

        <p className="rounded-control bg-canvas-sunken px-3 py-2 text-[13px] text-ink-secondary" aria-live="polite">
          {factorOk && packUom && item ? (
            <>
              <span className="font-semibold text-ink">
                1 {packUom.name} = {formatQuantity(factor.trim()).full} {baseUnit}
              </span>{' '}
              of {item.item_name}
            </>
          ) : (
            'Choose the item and pack unit and enter the factor to see the conversion.'
          )}
        </p>

        {mode === 'edit' ? (
          <ActiveSwitch
            checked={active}
            onChange={setActive}
            disabled={submitting}
            hint="Pack variants are never deleted; make one inactive instead."
          />
        ) : null}
      </form>
    </Modal>
  );
}

function mapError(error: unknown): { fields: FieldErrors; form?: string } {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'ITEM_INACTIVE':
        return { fields: { item: `${INACTIVE_MASTER_MESSAGES.ITEM_INACTIVE} (409 · ITEM_INACTIVE)` } };
      case 'BRAND_INACTIVE':
        return { fields: { brand_id: `${INACTIVE_MASTER_MESSAGES.BRAND_INACTIVE} (409 · BRAND_INACTIVE)` } };
      case 'UOM_INACTIVE':
        return { fields: { pack_uom_id: `${INACTIVE_MASTER_MESSAGES.UOM_INACTIVE} (409 · UOM_INACTIVE)` } };
      case 'DUPLICATE_PACK_VARIANT':
        return {
          fields: {},
          form: 'This pack variant already exists: same item, brand, pack unit and conversion factor.',
        };
      case 'ITEM_NOT_FOUND':
        return { fields: { item: 'This item was not found in your branch. Choose another item.' } };
      case 'INVALID_REFERENCE':
        return { fields: {}, form: 'The chosen brand or pack unit no longer exists. Close this dialog and refresh the list.' };
      case 'PACK_VARIANT_NOT_FOUND':
        return { fields: {}, form: 'This pack variant no longer exists. Close this dialog and refresh the list.' };
    }
    const raw = validationFieldErrors(error, ['item_id', 'brand_id', 'pack_uom_id', 'conversion_factor'] as const);
    const fields: FieldErrors = {};
    if (raw.item_id) fields.item = raw.item_id;
    if (raw.brand_id) fields.brand_id = raw.brand_id;
    if (raw.pack_uom_id) fields.pack_uom_id = raw.pack_uom_id;
    if (raw.conversion_factor) fields.conversion_factor = raw.conversion_factor;
    if (Object.keys(fields).length > 0) return { fields, form: 'Please fix the highlighted fields.' };
  }
  return { fields: {}, form: describeMasterError(error) };
}
