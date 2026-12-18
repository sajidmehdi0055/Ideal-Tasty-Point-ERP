import { useState, type FormEvent } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { ActiveSwitch, describeMasterError, DialogFormError, validationFieldErrors } from '../shared';
import { ITEM_CATEGORY_LIST, NAMED_LIST_NAME_MAX, type NamedListPatch, type NamedListRow, type NamedListTexts } from './named-list';

interface CategoryFormDialogProps {
  mode: 'create' | 'edit';
  category?: NamedListRow | undefined;
  /** create: `{ name }`; edit: only the changed fields. Rejects with the ApiError on failure. */
  onSubmit: (values: NamedListPatch) => Promise<void>;
  onClose: () => void;
  /** Which named list (default: item categories). */
  config?: NamedListTexts;
}

const NUL = String.fromCharCode(0);

/**
 * New category / Edit category (Mahir 4.1 F-3) — same layout as the Brands
 * dialog. Unlike a brand, a category may be renamed (contract 5.1). The same
 * dialog serves every branch named list (Mahir 5.2 recipe groups).
 */
export function CategoryFormDialog({ mode, category, onSubmit, onClose, config = ITEM_CATEGORY_LIST }: CategoryFormDialogProps) {
  const list = config;
  const [singular] = list.noun;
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
    if (trimmed.length > NAMED_LIST_NAME_MAX) {
      setNameError(`Use at most ${NAMED_LIST_NAME_MAX} characters.`);
      return;
    }
    setNameError(undefined);

    let values: NamedListPatch = { name: trimmed };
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
      if (error instanceof ApiError && error.code === list.duplicateCode) {
        setNameError(`A ${singular} with this name already exists in this branch.`);
        setFormError('Please fix the highlighted fields.');
      } else if (error instanceof ApiError && error.code === list.notFoundCode) {
        setFormError(`This ${singular} no longer exists. Close this dialog and refresh the list.`);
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
      title={mode === 'create' ? `New ${singular}` : `Edit ${singular}`}
      onClose={onClose}
      dirty={dirty}
      dismissible={!submitting}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="category-form" loading={submitting}>
            {mode === 'create' ? `Create ${singular}` : 'Save changes'}
          </Button>
        </>
      )}
    >
      <form id="category-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? <DialogFormError>{formError}</DialogFormError> : null}
        <Input
          label="Name"
          required
          placeholder={`e.g. ${list.nameExample}`}
          hint={`Must be unique in this branch. Capital/small letters are ignored (${list.nameExample} = ${list.nameExample.toLowerCase()}).`}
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
            hint={list.inactiveHint}
          />
        ) : null}
      </form>
    </Modal>
  );
}
