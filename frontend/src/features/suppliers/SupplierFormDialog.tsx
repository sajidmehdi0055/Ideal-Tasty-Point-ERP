import { useState, type FormEvent } from 'react';
import { Button, Input, Modal, Select, type SelectOption } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { ActiveSwitch, describeMasterError, DialogFormError, validationFieldErrors } from '../catalog-settings/shared';
import {
  CONTACT_MAX_LENGTH,
  SUPPLIER_TYPE_LABELS,
  SUPPLIER_TYPES,
  type Supplier,
  type SupplierPatch,
  type SupplierType,
} from './types';

const TYPE_OPTIONS: SelectOption[] = SUPPLIER_TYPES.map(type => ({ value: type, label: SUPPLIER_TYPE_LABELS[type] }));
const NUL = String.fromCharCode(0);

type Field = 'name' | 'type' | 'contact';
type FieldErrors = Partial<Record<Field, string>>;

interface SupplierFormDialogProps {
  mode: 'create' | 'edit';
  supplier?: Supplier | undefined;
  /** `supplier.deactivate` (Owner only): shows the Active switch when editing. */
  canChangeActive: boolean;
  /** create: name, type and (when typed) contact; edit: only the changed fields. */
  onSubmit: (values: SupplierPatch) => Promise<void>;
  onClose: () => void;
}

/** New supplier / Edit supplier (S-03): name, Cash or Credit, optional contact; Active for Owners. */
export function SupplierFormDialog({ mode, supplier, canChangeActive, onSubmit, onClose }: SupplierFormDialogProps) {
  const [name, setName] = useState(supplier?.name ?? '');
  const [type, setType] = useState<SupplierType | ''>(supplier?.type ?? '');
  const [contact, setContact] = useState(supplier?.contact ?? '');
  const [active, setActive] = useState(supplier?.active ?? true);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const dirty =
    name !== (supplier?.name ?? '') ||
    type !== (supplier?.type ?? '') ||
    contact !== (supplier?.contact ?? '') ||
    active !== (supplier?.active ?? true);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const next: FieldErrors = {};
    const trimmedName = name.trim();
    const trimmedContact = contact.trim();
    if (!trimmedName) next.name = 'Required';
    else if (trimmedName.includes(NUL)) next.name = 'NUL characters are invalid';
    if (!type) next.type = 'Choose Cash or Credit.';
    if (trimmedContact.length > CONTACT_MAX_LENGTH) next.contact = `Use at most ${CONTACT_MAX_LENGTH} characters.`;
    else if (trimmedContact.includes(NUL)) next.contact = 'NUL characters are invalid';
    setErrors(next);
    setFormError(undefined);
    if (Object.keys(next).length > 0 || !type) return;

    let values: SupplierPatch;
    if (mode === 'create' || !supplier) {
      values = { name: trimmedName, type, ...(trimmedContact ? { contact: trimmedContact } : {}) };
    } else {
      values = {};
      if (trimmedName !== supplier.name) values.name = trimmedName;
      if (type !== supplier.type) values.type = type;
      if (trimmedContact !== (supplier.contact ?? '')) values.contact = trimmedContact;
      // `active` only when it really changed and the user may change it (else the server answers 403).
      if (canChangeActive && active !== supplier.active) values.active = active;
      if (Object.keys(values).length === 0) {
        onClose();
        return;
      }
    }

    setSubmitting(true);
    try {
      await onSubmit(values);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'DUPLICATE_SUPPLIER_NAME') {
        setErrors({ name: 'A supplier with this name already exists.' });
        setFormError('Please fix the highlighted fields.');
      } else if (error instanceof ApiError && error.code === 'SUPPLIER_NOT_FOUND') {
        setFormError('This supplier no longer exists. Close this dialog and refresh the list.');
      } else {
        const fields = validationFieldErrors(error, ['name', 'type', 'contact'] as const);
        if (Object.keys(fields).length > 0) {
          setErrors(fields);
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
      title={mode === 'create' ? 'New supplier' : 'Edit supplier'}
      onClose={onClose}
      dirty={dirty}
      dismissible={!submitting}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="supplier-form" loading={submitting}>
            {mode === 'create' ? 'Create supplier' : 'Save changes'}
          </Button>
        </>
      )}
    >
      <form id="supplier-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? <DialogFormError>{formError}</DialogFormError> : null}
        <Input
          label="Name"
          required
          placeholder="e.g. Al-Rehman Traders"
          hint="Must be unique. Capital/small letters and spaces at the start or end are ignored."
          value={name}
          onChange={event => setName(event.target.value)}
          error={errors.name}
          autoComplete="off"
          disabled={submitting}
        />
        <Select
          label="Type"
          required
          placeholder="Select Cash or Credit"
          options={TYPE_OPTIONS}
          value={type}
          onChange={event => setType(event.target.value as SupplierType | '')}
          error={errors.type}
          disabled={submitting}
        />
        <Input
          label="Contact"
          placeholder="e.g. 0300-1234567, Rehman sahib"
          hint={`Optional. Phone number or person to call. At most ${CONTACT_MAX_LENGTH} characters.`}
          value={contact}
          onChange={event => setContact(event.target.value)}
          error={errors.contact}
          autoComplete="off"
          disabled={submitting}
        />
        {mode === 'edit' && canChangeActive ? (
          <ActiveSwitch
            checked={active}
            onChange={setActive}
            disabled={submitting}
            hint="Suppliers are never deleted; make one inactive instead. Only the Owner can change this."
          />
        ) : null}
      </form>
    </Modal>
  );
}
