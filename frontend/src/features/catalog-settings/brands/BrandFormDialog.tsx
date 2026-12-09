import { useState, type FormEvent } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { ActiveSwitch, describeMasterError, DialogFormError, validationFieldErrors } from '../shared';
import type { Brand, BrandPatch } from './types';

interface BrandFormDialogProps {
  mode: 'create' | 'edit';
  brand?: Brand | undefined;
  /** create: `{ name }`; edit: only the changed fields. Rejects with the ApiError on failure. */
  onSubmit: (values: BrandPatch & { name?: string }) => Promise<void>;
  onClose: () => void;
}

const NUL = String.fromCharCode(0);

/** ADR-0016 D-01: shown under the read-only name when editing. */
export const BRAND_NAME_LOCKED_HINT =
  'Brand names cannot be changed after creation (they appear in reports). To correct a spelling, create the right brand and deactivate this one.';

/**
 * New brand / Edit brand — same layout as the UOM dialog. Editing changes
 * Active only: a brand's name is fixed once created (ADR-0016 D-01), so the
 * name is read-only and never sent on edit.
 */
export function BrandFormDialog({ mode, brand, onSubmit, onClose }: BrandFormDialogProps) {
  const [name, setName] = useState(brand?.name ?? '');
  const [active, setActive] = useState(brand?.active ?? true);
  const [nameError, setNameError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const dirty = mode === 'edit' ? active !== (brand?.active ?? true) : name !== '';

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const trimmed = name.trim();
    setFormError(undefined);
    if (mode === 'create' && !trimmed) {
      setNameError('Required');
      return;
    }
    if (mode === 'create' && trimmed.includes(NUL)) {
      setNameError('NUL characters are invalid');
      return;
    }
    setNameError(undefined);

    let values: BrandPatch = { name: trimmed };
    if (mode === 'edit' && brand) {
      values = {};
      if (active !== brand.active) values.active = active;
      if (Object.keys(values).length === 0) {
        onClose();
        return;
      }
    }

    setSubmitting(true);
    try {
      await onSubmit(values);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'BRAND_NAME_LOCKED') {
        setFormError(`${BRAND_NAME_LOCKED_HINT} (409 · BRAND_NAME_LOCKED)`);
      } else if (error instanceof ApiError && error.code === 'DUPLICATE_BRAND_NAME') {
        setNameError('A brand with this name already exists.');
        setFormError('Please fix the highlighted fields.');
      } else if (error instanceof ApiError && error.code === 'BRAND_NOT_FOUND') {
        setFormError('This brand no longer exists. Close this dialog and refresh the list.');
      } else {
        const fields = validationFieldErrors(error, ['name'] as const);
        if (fields.name) {
          setNameError(fields.name);
          setFormError('Please fix the highlighted fields.');
        } else setFormError(describeMasterError(error));
      }
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={mode === 'create' ? 'New brand' : 'Edit brand'}
      onClose={onClose}
      dirty={dirty}
      dismissible={!submitting}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="brand-form" loading={submitting}>
            {mode === 'create' ? 'Create brand' : 'Save changes'}
          </Button>
        </>
      )}
    >
      <form id="brand-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? <DialogFormError>{formError}</DialogFormError> : null}
        {mode === 'edit' ? (
          <Input label="Name" value={brand?.name ?? ''} readOnly disabled hint={BRAND_NAME_LOCKED_HINT} />
        ) : (
          <Input
            label="Name"
            required
            placeholder="e.g. Dalda"
            hint="Must be unique. Capital/small letters and spaces at the start or end are ignored (Dalda = dalda). The name cannot be changed later."
            value={name}
            onChange={event => setName(event.target.value)}
            error={nameError}
            autoComplete="off"
            disabled={submitting}
          />
        )}
        {mode === 'edit' ? (
          <ActiveSwitch
            checked={active}
            onChange={setActive}
            disabled={submitting}
            hint="Brands are never deleted; make one inactive instead."
          />
        ) : null}
      </form>
    </Modal>
  );
}
