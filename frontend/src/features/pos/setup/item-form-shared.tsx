import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Input, NoAccessState, Select, type SelectOption } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { describePosError } from '../messages';
import type { CategoryRow, DepartmentRow, Kind } from '../types';
import { nameError, parseSortOrder, UrduInput, urduValue } from './shared';

/**
 * Parts shared by the item / deal form (ItemFormPage) and the new-deal wizard
 * (DealWizard, Mahir 3.2 D-1): the header fields and their checks, the section
 * frame, the back link and the reference-list loader. Moved here unchanged so
 * both screens use the same code.
 */
export const CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,19}$/;
export const ALL_PAGE = 500;

export const basePath = (kind: Kind) => (kind === 'ITEM' ? '/pos-setup/menu' : '/pos-setup/deals');

// --- Reference lists ---------------------------------------------------------
export function useReference<T>(load: () => Promise<{ rows: T[] }>, enabled = true): T[] {
  const [rows, setRows] = useState<T[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let ignore = false;
    load()
      .then(result => {
        if (!ignore) setRows(result.rows);
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
    // The loaders are module functions with fixed arguments: load once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return rows;
}

/** Active records, plus the current one (even if switched off) so the form shows it (8.2). */
export function choiceOptions(rows: { id: string; name: string; active: boolean }[], current: string | null, placeholder: string): SelectOption[] {
  return [
    { value: '', label: placeholder, disabled: true },
    ...rows.filter(row => row.active || row.id === current).map(row => ({ value: row.id, label: row.active ? row.name : `${row.name} (off)` })),
  ];
}

export function BackLink({ kind }: { kind: Kind }) {
  return (
    <Link to={basePath(kind)} className="text-[13px] font-semibold text-ink-secondary hover:text-ink">
      ← {kind === 'ITEM' ? 'Back to the menu' : 'Back to deals'}
    </Link>
  );
}

// --- Header fields ------------------------------------------------------------
export interface HeaderValues {
  name: string;
  nameUr: string;
  code: string;
  categoryId: string;
  departmentId: string;
  sort: string;
}
export type HeaderErrors = Partial<Record<keyof HeaderValues, string>>;

export function validateHeader(values: HeaderValues, kind: Kind): HeaderErrors {
  const errors: HeaderErrors = {};
  const name = nameError(values.name, 120);
  if (name) errors.name = name;
  if (values.nameUr.trim().length > 120) errors.nameUr = 'Use at most 120 characters.';
  if (values.code.trim() !== '' && !CODE_PATTERN.test(values.code.trim())) {
    errors.code = 'Up to 20 letters, digits or . _ / - (starting with a letter or digit).';
  }
  if (!values.categoryId) errors.categoryId = 'Choose a category.';
  if (kind === 'ITEM' && !values.departmentId) errors.departmentId = 'Choose a department — it decides which kitchen gets the slip.';
  const sort = parseSortOrder(values.sort);
  if ('error' in sort) errors.sort = sort.error;
  return errors;
}

/** Server refusals that belong to one header field. */
export function headerFieldError(error: unknown): HeaderErrors | null {
  if (!(error instanceof ApiError)) return null;
  const message = describePosError(error);
  switch (error.code) {
    case 'DUPLICATE_MENU_ITEM_NAME':
      return { name: message };
    case 'DUPLICATE_MENU_ITEM_CODE':
      return { code: message };
    case 'DEPARTMENT_REQUIRED':
    case 'DEPARTMENT_INACTIVE':
    case 'POS_DEPARTMENT_NOT_FOUND':
      return { departmentId: message };
    case 'MENU_CATEGORY_INACTIVE':
    case 'MENU_CATEGORY_NOT_FOUND':
      return { categoryId: message };
    default:
      return null;
  }
}

export function HeaderFields({
  kind,
  values,
  errors,
  onChange,
  categories,
  departments,
  current,
  readOnly,
}: {
  kind: Kind;
  values: HeaderValues;
  errors: HeaderErrors;
  onChange: (change: Partial<HeaderValues>) => void;
  categories: CategoryRow[];
  departments: DepartmentRow[];
  current?: { categoryId: string; departmentId: string | null };
  readOnly: boolean;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Input label="Name" required value={values.name} disabled={readOnly} onChange={event => onChange({ name: event.target.value })} error={errors.name} />
      <UrduInput label="Name (Urdu)" value={values.nameUr} disabled={readOnly} onChange={event => onChange({ nameUr: event.target.value })} error={errors.nameUr} />
      <Input label="Code" hint="Optional, e.g. PZ-01" value={values.code} disabled={readOnly} onChange={event => onChange({ code: event.target.value })} error={errors.code} />
      <Select
        label="Category"
        required
        options={choiceOptions(categories, current?.categoryId ?? null, 'Choose a category')}
        value={values.categoryId}
        disabled={readOnly}
        onChange={event => onChange({ categoryId: event.target.value })}
        error={errors.categoryId}
      />
      {kind === 'ITEM' ? (
        <Select
          label="Department"
          required
          options={choiceOptions(departments, current?.departmentId ?? null, 'Choose a department')}
          value={values.departmentId}
          disabled={readOnly}
          onChange={event => onChange({ departmentId: event.target.value })}
          error={errors.departmentId}
        />
      ) : null}
      <Input
        label="Order"
        hint="Lower numbers come first (0 – 9999)."
        inputMode="numeric"
        value={values.sort}
        disabled={readOnly}
        onChange={event => onChange({ sort: event.target.value })}
        error={errors.sort}
      />
    </div>
  );
}

export function Section({
  title,
  description,
  children,
  actions,
}: {
  title: string;
  description?: string | undefined;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-4 rounded-card border border-line bg-canvas p-4 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-bold text-ink">{title}</h3>
          {description ? <p className="text-[13px] text-ink-secondary">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}


/** The header part of a create body (POST /api/pos/menu/items), for an item or a deal. */
export function headerBody(values: HeaderValues) {
  const sort = parseSortOrder(values.sort);
  return {
    code: values.code.trim() === '' ? null : values.code.trim(),
    name: values.name.trim(),
    name_ur: urduValue(values.nameUr),
    category_id: values.categoryId,
    sort_order: 'value' in sort ? sort.value : 0,
  };
}

/** Creating sets a price: it needs menu.manage and menu.price. */
export function NoAddAccess({ kind }: { kind: Kind }) {
  return (
    <NoAccessState
      title={kind === 'ITEM' ? "You can't add menu items" : "You can't add deals"}
      who=""
      message="Adding an item or a deal sets its price: it needs both the menu permission and the price permission. An Owner can give them in Administration → Roles & permissions."
      action={<BackLink kind={kind} />}
    />
  );
}
