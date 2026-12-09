import { Select } from '../../../design-system/components';
import type { Supplier } from './types';

interface SupplierSelectProps {
  suppliers: Supplier[];
  state: 'loading' | 'error' | 'live';
  value: string;
  onChange: (id: string) => void;
  /** Receipt against a PO: the supplier is the PO supplier and cannot be changed (ADR-0010 A-04). */
  locked?: boolean;
  hint?: string | undefined;
  error?: string | undefined;
  disabled?: boolean;
}

/**
 * Supplier choice for a receipt, over `GET /api/inventory/suppliers`. Only
 * active suppliers are offered (ADR-0009 A-02, ADR-0016 D-02; the server
 * answers 409 SUPPLIER_INACTIVE). In PO mode the field is locked to the PO's
 * supplier; if that supplier has become inactive its name is still shown
 * there (it cannot be chosen anywhere) so the refusal can be explained.
 */
export function SupplierSelect({ suppliers, state, value, onChange, locked = false, hint, error, disabled = false }: SupplierSelectProps) {
  const options = suppliers
    .filter(supplier => supplier.active)
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
    .map(supplier => ({ value: supplier.id, label: supplier.name }));
  const lockedInactive = locked ? suppliers.find(supplier => supplier.id === value && !supplier.active) : undefined;
  if (lockedInactive) options.unshift({ value: lockedInactive.id, label: `${lockedInactive.name} — inactive` });

  let placeholder = 'Choose a supplier';
  if (state === 'loading') placeholder = 'Loading suppliers…';
  else if (state === 'error') placeholder = 'Suppliers unavailable';
  else if (locked && !value) placeholder = 'From the purchase order';
  else if (options.length === 0) placeholder = 'No active suppliers';

  return (
    <Select
      label="Supplier"
      placeholder={placeholder}
      options={options}
      value={value}
      onChange={event => onChange(event.target.value)}
      hint={hint}
      error={error}
      disabled={disabled || locked || state !== 'live'}
    />
  );
}
