/** Mirrors backend/src/inventory/domain/supplier.ts and backend/README.md "Supplier Master" (S-03). */
export const SUPPLIER_TYPES = ['CASH', 'CREDIT'] as const;
export type SupplierType = (typeof SUPPLIER_TYPES)[number];

export const SUPPLIER_TYPE_LABELS: Record<SupplierType, string> = {
  CASH: 'Cash',
  CREDIT: 'Credit',
};

/** Backend limit for the optional contact text. */
export const CONTACT_MAX_LENGTH = 500;

export interface Supplier {
  id: string;
  name: string;
  contact: string | null;
  type: SupplierType;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface SupplierInput {
  name: string;
  contact?: string;
  type: SupplierType;
}

/** `active` needs supplier.deactivate (Owner only); never send it otherwise. */
export interface SupplierPatch {
  name?: string;
  contact?: string;
  type?: SupplierType;
  active?: boolean;
}
