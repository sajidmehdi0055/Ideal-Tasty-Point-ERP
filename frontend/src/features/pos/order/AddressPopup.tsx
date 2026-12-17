import { useState } from 'react';
import { Button, Input, Modal, Select } from '../../../design-system/components';
import { addCustomerAddress, updateCustomerAddress } from '../api';
import { describePosError } from '../messages';
import { formatRs, paisaOf } from '../money';
import type { AddressInput, AddressLabel, AddressPatch, CustomerAddress, DeliveryArea } from '../types';

/**
 * The customer's address book (mahir-1.2-customer-address-contract.md 2.2, 4,
 * 6.3): the shared address fields (label, address, landmark, area) used by the
 * Counter's "+ address" popup, the first address of the quick add form and the
 * Customers screen's address edit — one set of fields and checks, not copies.
 */
export const ADDRESS_LABELS: Record<AddressLabel, string> = { GHAR: 'Ghar', DAFTAR: 'Daftar', DOOSRA: 'Doosra' };
const LABEL_ORDER: AddressLabel[] = ['GHAR', 'DAFTAR', 'DOOSRA'];
export const ADDRESS_TEXT_MAX = 200;
export const LANDMARK_MAX = 80;
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface AddressDraft {
  label: AddressLabel;
  text: string;
  landmark: string;
  areaId: string;
}
export type AddressErrors = Partial<Record<'text' | 'landmark', string>>;

export const EMPTY_ADDRESS: AddressDraft = { label: 'GHAR', text: '', landmark: '', areaId: '' };

export function draftOf(address: CustomerAddress): AddressDraft {
  return { label: address.label, text: address.address_text, landmark: address.landmark ?? '', areaId: address.delivery_area_id ?? '' };
}

/** The order's delivery address snapshot: "House 14, Street 3 (Masjid ke saath)" (fits the order's 300 characters, contract 2.2). */
export function addressLine(address: Pick<CustomerAddress, 'address_text' | 'landmark'>): string {
  return address.landmark ? `${address.address_text} (${address.landmark})` : address.address_text;
}

/** "Ghar · House 14, Street 3" for the address select. */
export function addressOption(address: CustomerAddress): string {
  return `${ADDRESS_LABELS[address.label]} · ${addressLine(address)}`;
}

/** `optional`: the quick add's first address may stay empty (then nothing is checked). */
export function validateAddress(draft: AddressDraft, optional = false): AddressErrors {
  const errors: AddressErrors = {};
  const text = draft.text.trim();
  const landmark = draft.landmark.trim();
  if (text === '') {
    if (!optional || landmark !== '' || draft.areaId !== '') errors.text = 'Address likhein.';
  } else if (text.length > ADDRESS_TEXT_MAX) errors.text = `At most ${ADDRESS_TEXT_MAX} characters.`;
  else if (CONTROL.test(text)) errors.text = 'Use plain text only (one line).';
  if (landmark.length > LANDMARK_MAX) errors.landmark = `At most ${LANDMARK_MAX} characters.`;
  else if (CONTROL.test(landmark)) errors.landmark = 'Use plain text only (one line).';
  return errors;
}

export function isEmptyAddress(draft: AddressDraft): boolean {
  return draft.text.trim() === '' && draft.landmark.trim() === '' && draft.areaId === '';
}

export function addressInputOf(draft: AddressDraft): AddressInput {
  const landmark = draft.landmark.trim();
  return { label: draft.label, address_text: draft.text.trim(), ...(landmark ? { landmark } : {}), ...(draft.areaId ? { delivery_area_id: draft.areaId } : {}) };
}

/** Only what changed (A5). */
function addressPatchOf(draft: AddressDraft, address: CustomerAddress): AddressPatch {
  const next = addressInputOf(draft);
  const patch: AddressPatch = {};
  if (next.label !== address.label) patch.label = next.label;
  if (next.address_text !== address.address_text) patch.address_text = next.address_text;
  if ((next.landmark ?? null) !== address.landmark) patch.landmark = next.landmark ?? null;
  if ((next.delivery_area_id ?? null) !== address.delivery_area_id) patch.delivery_area_id = next.delivery_area_id ?? null;
  return patch;
}

/** "Gulberg · Rs 150" (the area select of the Counter shows the same). */
export function areaOption(area: DeliveryArea): string {
  return `${area.name} · ${paisaOf(area.delivery_charge) === 0n ? 'Free' : formatRs(area.delivery_charge)}`;
}

export function AddressFields({
  draft,
  onChange,
  errors,
  areas,
  currentAreaName = null,
}: {
  draft: AddressDraft;
  onChange: (change: Partial<AddressDraft>) => void;
  errors: AddressErrors;
  areas: DeliveryArea[];
  /** The saved area's name when it is not in `areas` (switched off, or the list could not be read). */
  currentAreaName?: string | null;
}) {
  const active = areas.filter(area => area.active);
  const options = active.map(area => ({ value: area.id, label: areaOption(area) }));
  if (draft.areaId && !active.some(area => area.id === draft.areaId)) options.unshift({ value: draft.areaId, label: currentAreaName ?? 'Saved area' });
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-3">
        <Select
          label="Naam"
          options={LABEL_ORDER.map(label => ({ value: label, label: ADDRESS_LABELS[label] }))}
          value={draft.label}
          onChange={event => onChange({ label: event.target.value as AddressLabel })}
        />
        <Input
          label="Address"
          value={draft.text}
          maxLength={ADDRESS_TEXT_MAX + 10}
          placeholder="Ghar no., gali, block"
          onChange={event => onChange({ text: event.target.value })}
          error={errors.text}
          autoComplete="off"
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Input
          label="Nishani (landmark)"
          value={draft.landmark}
          maxLength={LANDMARK_MAX + 10}
          placeholder="Masjid ke saath"
          onChange={event => onChange({ landmark: event.target.value })}
          error={errors.landmark}
          autoComplete="off"
        />
        <Select label="Area" placeholder="Area chunein" options={options} value={draft.areaId} onChange={event => onChange({ areaId: event.target.value })} />
      </div>
    </div>
  );
}

/**
 * "+ address" at the Counter (A4: add; the new address is selected by the caller) and
 * the Customers screen's address edit (A5, `customer.credit.manage`).
 */
export function AddressPopup({
  customer,
  address = null,
  areas,
  onSaved,
  onClose,
}: {
  customer: { id: string; name: string };
  /** Edit this address (Customers screen); absent = add a new one. */
  address?: CustomerAddress | null;
  areas: DeliveryArea[];
  onSaved: (address: CustomerAddress) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<AddressDraft>(address ? draftOf(address) : EMPTY_ADDRESS);
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errors = validateAddress(draft);
  const valid = Object.keys(errors).length === 0;

  async function save() {
    setShown(true);
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      if (address) {
        const patch = addressPatchOf(draft, address);
        onSaved(Object.keys(patch).length === 0 ? address : await updateCustomerAddress(customer.id, address.id, patch));
      } else {
        onSaved(await addCustomerAddress(customer.id, addressInputOf(draft)));
      }
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="medium"
      title={`${address ? 'Address badlein' : 'Naya address'} · ${customer.name}`}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving}>
            Address save karein
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
      >
        <AddressFields
          draft={draft}
          onChange={change => setDraft(current => ({ ...current, ...change }))}
          errors={shown ? errors : {}}
          areas={areas}
          currentAreaName={address?.delivery_area_name ?? null}
        />
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** The cart fields a chosen address fills (contract 6.1, 6.3): its id, the order's address text and its area when that area is on. */
export function addressCartFields(address: CustomerAddress | undefined, areas: DeliveryArea[]): { addressId: string; address: string; areaId: string } {
  if (!address) return { addressId: '', address: '', areaId: '' };
  const area = address.delivery_area_id ? areas.find(entry => entry.id === address.delivery_area_id && entry.active) : undefined;
  return { addressId: address.id, address: addressLine(address), areaId: area?.id ?? '' };
}
