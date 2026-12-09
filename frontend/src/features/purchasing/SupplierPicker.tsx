import { FormField } from '../../design-system/components';
import { ChevronDownIcon } from '../../design-system/icons';
import { useSuppliers, type LoadState } from './lookups';
import type { Supplier } from './types';

interface SupplierPickerProps {
  /** Chosen supplier id, '' for none. */
  value: string;
  onChange: (supplierId: string, supplier: Supplier | null) => void;
  /**
   * `true` offers active suppliers only — every picker for a new record
   * (ADR-0010 A-02, ADR-0016 D-02). `false` lists every supplier, for filters
   * over existing records.
   */
  activeOnly: boolean;
  label?: string;
  hint?: string | undefined;
  error?: string | undefined;
  disabled?: boolean;
  required?: boolean;
}

/**
 * Small reusable supplier select over `GET /api/inventory/suppliers`
 * (supplier.view). Reads the list itself; the server orders it by name and
 * this picker keeps that order — it never ranks or suggests a supplier.
 */
export function SupplierPicker(props: SupplierPickerProps) {
  const { state, retry } = useSuppliers();
  return <SupplierSelect {...props} state={state} onRetry={retry} />;
}

interface SupplierSelectProps extends SupplierPickerProps {
  state: LoadState<Supplier[]>;
  onRetry: () => void;
}

/** The picker's view, for a screen that already holds the supplier list. */
export function SupplierSelect({
  value,
  onChange,
  activeOnly,
  label = 'Supplier',
  hint,
  error,
  disabled = false,
  required = true,
  state,
  onRetry,
}: SupplierSelectProps) {
  const suppliers = state.status === 'live' ? state.data : [];
  const offered = suppliers.filter(supplier => !activeOnly || supplier.active);
  // Editing an existing order whose supplier has since become inactive: its name stays visible as the
  // current value, but as a disabled option — it cannot be chosen again (ADR-0016 D-02).
  const current = activeOnly ? suppliers.find(supplier => supplier.id === value && !supplier.active) : undefined;
  const byId = new Map(suppliers.map(supplier => [supplier.id, supplier]));

  let placeholder = 'Choose a supplier';
  if (state.status === 'loading') placeholder = 'Loading suppliers…';
  else if (state.status === 'error') placeholder = 'Suppliers could not be loaded';
  else if (offered.length === 0) placeholder = activeOnly ? 'No active suppliers' : 'No suppliers yet';

  let fieldHint = hint;
  if (state.status === 'live' && offered.length === 0) fieldHint = 'Add a supplier in Suppliers first.';

  return (
    <div className="flex flex-col gap-1">
      <FormField label={label} required={required} hint={fieldHint} error={error}>
        {({ id, describedBy }) => (
          <div className="relative flex">
            <select
              id={id}
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy}
              value={value}
              disabled={disabled || state.status !== 'live'}
              onChange={event => onChange(event.target.value, byId.get(event.target.value) ?? null)}
              className={`h-10 w-full appearance-none rounded-control border bg-canvas pl-3 pr-9 text-[13px] text-ink outline-none transition-colors focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted disabled:text-ink-muted ${
                error ? 'border-danger-600' : 'border-line-strong'
              }`}
            >
              <option value="" disabled>
                {placeholder}
              </option>
              {current ? (
                <option value={current.id} disabled>
                  {current.name} — inactive, choose an active supplier to change it
                </option>
              ) : null}
              {offered.map(supplier => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.name}
                  {supplier.type === 'CREDIT' ? ' · Credit' : ' · Cash'}
                  {supplier.active ? '' : ' (inactive)'}
                </option>
              ))}
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-ink-secondary" />
          </div>
        )}
      </FormField>
      {state.status === 'error' ? (
        <p role="alert" className="flex items-center gap-2 text-xs font-medium text-danger-600">
          Could not load suppliers: {state.message}
          <button type="button" onClick={onRetry} className="font-semibold text-action hover:underline">
            Retry
          </button>
        </p>
      ) : null}
    </div>
  );
}
