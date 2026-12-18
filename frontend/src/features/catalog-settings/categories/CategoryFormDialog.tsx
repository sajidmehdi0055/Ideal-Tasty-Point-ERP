import { useState, type FormEvent } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { ActiveSwitch, describeMasterError, DialogFormError, validationFieldErrors } from '../shared';
import type { ItemCategory, ItemCategoryPatch } from './types';

interface CategoryFormDialogProps {
  mode: 'create' | 'edit';
  category?: ItemCategory | undefined;
  /** create: `{ name }`; edit: only the changed fields. Rejects with the ApiError on failure. */
  onSubmit: (values: ItemCategoryPatch) => Promise<void>;
  onClose: () => void;
}

const NUL = String.fromCharCode(0);
/** Server rule (contract 4.1): 1–60 characters after trimming. */
export const CATEGORY_NAME_MAX = 60;

/**
 * New category / Edit category (Mahir 4.1 F-3) — same layout as the Brands
 * dialog. Unlike a brand, a category may be renamed (contract 5.1).
 */
export function CategoryFormDialog({ mode, category, onSubmit, onClose }: CategoryFormDialogProps) {
  const [name, setName] = useState(category?.name ?? '');
  const [active, setActive] = useState(category?.active ?? true);
  const [nameError, setNameError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const dirty = mode === 'edit' ? name !== category?.name || active !== category?.active : name !== '';

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const trimmed = name.trim();
    setFormError(undefined);
    if (!trimmed) {
      setNameError('Required');
      return;
    }
    if (trimmed.includes(NUL)) {
      setNameError('NUL characters are invalid');
      return;
    }
    if (trimmed.length > CATEGORY_NAME_MAX) {
      setNameError(`Use at most ${CATEGORY_NAME_MAX} characters.`);
      return;
    }
    setNameError(undefined);

    let values: ItemCategoryPatch = { name: trimmed };
    if (mode === 'edit' && category) {
      values = {};
      if (trimmed !== category.name) values.name = trimmed;
      if (active !== category.active) values.active = active;
      if (Object.keys(values).length === 0) {
        onClose();
        return;
      }
    }

    setSubmitting(true);
    try {
      await onSubmit(values);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'DUPLICATE_ITEM_CATEGORY_NAME') {
        setNameError('A category with this name already exists in this branch.');
        setFormError('Please fix the highlighted fields.');
      } else if (error instanceof ApiError && error.code === 'ITEM_CATEGORY_NOT_FOUND') {
        setFormError('This category no longer exists. Close this dialog and refresh the list.');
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
      title={mode === 'create' ? 'New category' : 'Edit category'}
      onClose={onClose}
      dirty={dirty}
      dismissible={!submitting}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="category-form" loading={submitting}>
            {mode === 'create' ? 'Create category' : 'Save changes'}
          </Button>
        </>
      )}
    >
      <form id="category-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? <DialogFormError>{formError}</DialogFormError> : null}
        <Input
          label="Name"
          required
          placeholder="e.g. Dairy"
          hint="Must be unique in this branch. Capital/small letters are ignored (Dairy = dairy)."
          value={name}
          onChange={event => setName(event.target.value)}
          error={nameError}
          autoComplete="off"
          disabled={submitting}
        />
        {mode === 'edit' ? (
          <ActiveSwitch
            checked={active}
            onChange={setActive}
            disabled={submitting}
            hint="Categories are never deleted. An inactive category keeps its items but cannot be chosen for another item."
          />
        ) : null}
      </form>
    </Modal>
  );
}
