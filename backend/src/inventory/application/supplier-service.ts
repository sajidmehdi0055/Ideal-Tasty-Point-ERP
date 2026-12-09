import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { supplierIdSchema, supplierInputSchema, supplierPatchSchema } from '../domain/supplier.js';
import type { SupplierRepository } from './supplier-repository.js';

export class SupplierService {
  constructor(private readonly repository: SupplierRepository) {}

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'supplier.manage');
    const input = supplierInputSchema.parse(body);
    const existing = await this.repository.findActiveByName(input.name);
    if (existing) throw new AppError(409, 'DUPLICATE_SUPPLIER_NAME', 'A supplier with this name already exists');
    return this.repository.create(input, auth);
  }

  async update(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'supplier.manage');
    const patch = supplierPatchSchema.parse(body);
    // Changing active status additionally needs supplier.deactivate (Owner only, ADR-0015).
    if (patch.active !== undefined) requirePermission(auth, 'supplier.deactivate');
    if (patch.name !== undefined) {
      const existing = await this.repository.findActiveByName(patch.name);
      if (existing && existing.id !== supplierIdSchema.parse(id)) {
        throw new AppError(409, 'DUPLICATE_SUPPLIER_NAME', 'A supplier with this name already exists');
      }
    }
    const supplier = await this.repository.update(supplierIdSchema.parse(id), patch, auth);
    if (!supplier) throw new AppError(404, 'SUPPLIER_NOT_FOUND', 'Supplier not found');
    return supplier;
  }

  async list(context: unknown) {
    requirePermission(context, 'supplier.view');
    return this.repository.list();
  }
}
